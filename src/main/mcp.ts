/**
 * The MCP server Claude talks to. Runs inside the app, only on this computer (127.0.0.1) and only for
 * callers that know the token, and uses exactly the same operations as the user interface.
 */
import http from 'node:http';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import type { AssetLite, LibKind } from '../shared/types';
import { readJson, UserError, friendly, writeAtomic } from './fsutil';
import type { LibraryService } from './library';

export interface McpDeps {
  library: LibraryService;
  thumb: (id: string) => Promise<Buffer>;
  image: (lib: string, rel: string, size: number) => Promise<Buffer>;
  version: string;
}

const iso = (t: number) => new Date(t).toISOString();
const json = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v, null, 1) }] });
const guard = <A>(fn: (a: A) => Promise<{ content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[] }>) => async (a: A) => {
  try { return await fn(a); } catch (e) { return { isError: true, content: [{ type: 'text' as const, text: friendly(e) }] }; }
};

export function matches(a: AssetLite, query: string) {
  const hay = `${a.name} ${a.folder} ${a.tags.join(' ')} ${a.type} ${a.exts.join(' ')}`.toLowerCase().replace(/[_-]+/g, ' ');
  return query.toLowerCase().replace(/[_-]+/g, ' ').split(/\s+/).every((w) => hay.includes(w));
}

export function buildServer(d: McpDeps) {
  const { library: L } = d;
  const s = new McpServer({ name: 'texture-library', version: d.version }, {
    instructions: 'Texture Library manages a shared library of textures, HDRIs and 3D models on a network drive. Folders are categories; moving an asset physically moves its files for everyone. ' +
      'To sort: list_folders, search_assets with a folder, view_asset when the name is not enough, then create_folder / move_assets. ' +
      'To use an asset in a project: search_assets, then get_asset for full file paths or export_asset to copy the files. ' +
      'Asset ids change when an asset is moved or renamed; use the ids returned by those tools. Paths of folders are relative with forward slashes, "" is the library root.',
  });
  const libFor = (kind: LibKind, library?: string) => {
    const libs = L.snapshot().libraries.filter((l) => l.kind === kind);
    const hit = library ? libs.find((l) => l.id === library || l.name.toLowerCase() === library.toLowerCase()) : libs[0];
    if (!hit) throw new UserError(`No ${kind} library ${library ? `named "${library}"` : 'is set up'}.`);
    return hit;
  };
  const brief = (a: AssetLite) => ({ id: a.id, name: a.name, kind: a.kind, type: a.type, folder: a.folder, formats: a.exts, resolutions: a.res, ...(a.tags.length && { tags: a.tags }), ...(a.noteCount && { notes: a.noteCount }) });
  const full = async (id: string) => {
    const a = await L.detail(id);
    if (!a) throw new UserError('No asset has that id. It may have been moved or renamed; search again.');
    return {
      ...brief(a), library: a.lib, path: a.absPath, modified: iso(a.modified), sizeBytes: a.size,
      files: a.files.map((f) => ({ role: f.role, resolution: f.res, path: L.abs(a.lib, f.rel), rel: f.rel, sizeBytes: f.size })),
      notes: a.notes.map((n) => ({ id: n.id, author: n.author, text: n.text, created: iso(n.createdAt) })),
    };
  };
  const kind = z.enum(['textures', 'models']).default('textures').describe('Which library: textures (also HDRIs) or models');
  const library = z.string().optional().describe('Library name or id, only needed when several libraries of this kind are set up');
  const id = z.string().describe('Asset id from search_assets');
  const ro = { readOnlyHint: true, openWorldHint: false };
  const rw = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
  const del = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

  s.registerTool('library_status', { description: 'Overview of the connected libraries: location, whether they are online, number of assets, last scan.', annotations: ro, inputSchema: {} }, guard(async () => {
    const snap = L.snapshot();
    return json(snap.libraries.map((l) => ({ id: l.id, name: l.name, kind: l.kind, path: l.path, online: l.online, scanning: l.scanning, lastScan: l.lastScan ? iso(l.lastScan) : null, assets: snap.assets.filter((a) => a.lib === l.id).length, folders: l.folders.length })));
  }));

  s.registerTool('list_folders', { description: 'Lists category folders with the number of assets in each (including subfolders).', annotations: ro, inputSchema: { kind, library } }, guard(async (a) => {
    const lib = libFor(a.kind, a.library);
    const assets = L.snapshot().assets.filter((x) => x.lib === lib.id);
    return json({ library: lib.name, assetsAtRoot: assets.filter((x) => x.folder === '').length, folders: lib.folders.map((f) => ({ folder: f, assets: assets.filter((x) => x.folder === f || x.folder.startsWith(`${f}/`)).length })) });
  }));

  s.registerTool('search_assets', {
    description: 'Finds assets by words in the name, folder or tags. Leave query empty to list everything in a folder.', annotations: ro,
    inputSchema: {
      query: z.string().default(''), kind: z.enum(['textures', 'models', 'any']).default('any'), type: z.enum(['pbr', 'texture', 'hdri', 'model', 'substance']).optional(),
      folder: z.string().optional().describe('Only this folder ("" = library root)'), recursive: z.boolean().default(true).describe('Include subfolders'),
      tag: z.string().optional(), untagged: z.boolean().optional().describe('Only assets without any tags'), has_notes: z.boolean().optional(),
      limit: z.number().int().min(1).max(500).default(50), offset: z.number().int().min(0).default(0),
    },
  }, guard(async (a) => {
    const hits = L.snapshot().assets.filter((x) => (a.kind === 'any' || x.kind === a.kind) && (!a.type || x.type === a.type) && (!a.query.trim() || matches(x, a.query.trim())) &&
      (a.folder === undefined || x.folder.toLowerCase() === a.folder.toLowerCase() || (a.recursive && (a.folder === '' || x.folder.toLowerCase().startsWith(`${a.folder.toLowerCase()}/`)))) &&
      (!a.tag || x.tags.includes(a.tag.toLowerCase())) && (!a.untagged || !x.tags.length) && (!a.has_notes || x.noteCount > 0)).sort((x, y) => x.name.localeCompare(y.name));
    return json({ total: hits.length, offset: a.offset, assets: hits.slice(a.offset, a.offset + a.limit).map(brief) });
  }));

  s.registerTool('get_asset', { description: 'Everything about one asset: full paths of every map/model file, tags and notes.', annotations: ro, inputSchema: { id } }, guard(async (a) => json(await full(a.id))));

  s.registerTool('view_asset', {
    description: 'Shows what an asset looks like: its thumbnail, or one specific image file of it in more detail.', annotations: ro,
    inputSchema: { id, file: z.string().optional().describe('"rel" of an image file from get_asset, to see that map at up to 1024px') },
  }, guard(async (a) => {
    const asset = L.detailNow(a.id);
    if (a.file !== undefined && !asset.files.some((f) => f.rel === a.file)) throw new UserError('That file is not part of this asset.');
    let buf: Buffer;
    try { buf = a.file !== undefined ? await d.image(asset.lib, a.file, 1024) : await d.thumb(a.id); } catch (e) { throw new UserError(`No preview is available for "${asset.name}" (${(e as Error).message}).`); }
    return { content: [{ type: 'text', text: `${asset.name} (${asset.type}, in "${asset.folder}")` }, { type: 'image', data: buf.toString('base64'), mimeType: a.file !== undefined ? 'image/png' : 'image/webp' }] };
  }));

  s.registerTool('export_asset', {
    description: 'Copies an asset out of the library into a new subfolder of a destination folder, ready to use in a project. Never overwrites.', annotations: rw,
    inputSchema: { id, destination: z.string().describe('Full path of an existing or new folder'), maps: z.array(z.string()).optional().describe('Only these roles, e.g. ["basecolor","normal"]'), resolution: z.string().optional().describe('Only this resolution, e.g. "2K"') },
  }, guard(async (a) => json(await L.exportAsset(a.id, a.destination, { roles: a.maps, res: a.resolution }))));

  s.registerTool('import_assets', {
    description: 'Copies files or folders from this computer into a library folder.', annotations: rw,
    inputSchema: { kind, library, folder: z.string().default(''), paths: z.array(z.string()).min(1).describe('Full paths of files or folders') },
  }, guard(async (a) => {
    if (!a.paths.every((p) => path.isAbsolute(p))) throw new UserError('Use full paths.');
    return json(await L.importPaths(libFor(a.kind, a.library).id, a.folder, a.paths));
  }));

  s.registerTool('create_folder', { description: 'Creates a category folder (also on the network share).', annotations: rw, inputSchema: { kind, library, parent: z.string().default('').describe('Existing parent folder, "" for the library root'), name: z.string() } },
    guard(async (a) => json({ folder: await L.createFolder(libFor(a.kind, a.library).id, a.parent, a.name) })));
  s.registerTool('rename_folder', { description: 'Renames a category folder.', annotations: rw, inputSchema: { kind, library, folder: z.string(), name: z.string() } },
    guard(async (a) => json({ folder: await L.renameFolder(libFor(a.kind, a.library).id, a.folder, a.name) })));
  s.registerTool('move_folder', { description: 'Moves a category folder with everything in it into another folder.', annotations: rw, inputSchema: { kind, library, folder: z.string(), new_parent: z.string().describe('"" for the library root') } },
    guard(async (a) => json({ folder: await L.moveFolder(libFor(a.kind, a.library).id, a.folder, a.new_parent) })));
  s.registerTool('delete_folder', { description: 'Moves a folder and everything in it to the library trash, from where it can be restored in the app. Only when the user asked for it.', annotations: del, inputSchema: { kind, library, folder: z.string() } },
    guard(async (a) => { await L.deleteFolder(libFor(a.kind, a.library).id, a.folder); return json({ movedToTrash: a.folder }); }));

  s.registerTool('move_assets', { description: 'Moves assets into a category folder of the same library; the files on the share move too. Returns the new ids.', annotations: rw, inputSchema: { ids: z.array(z.string()).min(1).max(500), folder: z.string().describe('Existing folder, "" for the library root') } },
    guard(async (a) => {
      const groups = new Map<string, string[]>();
      for (const x of a.ids) { const l = L.asset(x).lib; groups.set(l, [...(groups.get(l) ?? []), x]); }
      if (groups.size > 1) throw new UserError('These assets are in different libraries. Move them separately.');
      const [[lib, ids]] = [...groups];
      const r = await L.moveAssets(ids, lib, a.folder);
      return json({ moved: r.ok.map((x) => ({ id: x, name: L.detailNow(x).name })), errors: r.errors });
    }));
  s.registerTool('rename_asset', { description: 'Renames an asset and its files. Returns the new id.', annotations: rw, inputSchema: { id, name: z.string() } },
    guard(async (a) => json({ id: await L.renameAsset(a.id, a.name), name: a.name })));
  s.registerTool('delete_assets', { description: 'Moves assets to the library trash, from where they can be restored in the app. Only when the user asked for it.', annotations: del, inputSchema: { ids: z.array(z.string()).min(1).max(500) } },
    guard(async (a) => { const r = await L.deleteAssets(a.ids); return json({ movedToTrash: r.ok, errors: r.errors }); }));

  s.registerTool('set_tags', { description: 'Adds, removes or replaces the tags of assets.', annotations: rw, inputSchema: { ids: z.array(z.string()).min(1).max(500), mode: z.enum(['add', 'remove', 'replace']).default('add'), tags: z.array(z.string()) } },
    guard(async (a) => {
      const t = a.tags.map((x) => x.trim().toLowerCase());
      for (const x of a.ids) { const cur = L.detailNow(x).tags; await L.setTags(x, a.mode === 'replace' ? t : a.mode === 'add' ? [...cur, ...t] : cur.filter((c) => !t.includes(c))); }
      return json(a.ids.map((x) => ({ id: x, tags: L.detailNow(x).tags })));
    }));
  s.registerTool('add_note', { description: 'Leaves a note on an asset. Everyone using the library sees it in the asset\'s Notes section.', annotations: rw, inputSchema: { id, text: z.string(), author: z.string().default('Claude') } },
    guard(async (a) => { await L.addNote(a.id, a.text, a.author.slice(0, 60)); return json(await full(a.id).then((x) => x.notes)); }));
  s.registerTool('edit_note', { description: 'Changes the text of a note.', annotations: rw, inputSchema: { id, note_id: z.string(), text: z.string() } },
    guard(async (a) => { await L.editNote(a.id, a.note_id, a.text); return json(await full(a.id).then((x) => x.notes)); }));
  s.registerTool('delete_note', { description: 'Deletes a note.', annotations: del, inputSchema: { id, note_id: z.string() } },
    guard(async (a) => { await L.deleteNote(a.id, a.note_id); return json(await full(a.id).then((x) => x.notes)); }));

  s.registerTool('refresh_library', { description: 'Rescans the network shares for changes made outside the app and waits for the result.', annotations: ro, inputSchema: {} },
    guard(async () => { await L.scanAll(); return json(L.snapshot().libraries.map((l) => ({ name: l.name, online: l.online, error: l.error }))); }));
  return s;
}

export class McpHost {
  port = 0;
  token = '';
  error?: string;
  private server?: http.Server;
  constructor(private deps: McpDeps, private file: string) {}
  get running() { return !!this.server?.listening; }
  get url() { return `http://127.0.0.1:${this.port}/mcp`; }

  async start(wanted: number) {
    await this.stop();
    this.error = undefined;
    this.token = (await readJson<{ token?: string }>(this.file))?.token ?? randomBytes(24).toString('hex');
    for (let port = wanted; port < wanted + 10; port++) {
      const server = http.createServer((q, r) => void this.handle(q, r));
      const ok = await new Promise<boolean>((resolve) => { server.once('error', (e) => { this.error = e.message; resolve(false); }); server.listen(port, '127.0.0.1', () => resolve(true)); });
      if (!ok) continue;
      Object.assign(this, { server, port, error: undefined });
      await writeAtomic(this.file, JSON.stringify({ port, token: this.token }));
      return;
    }
  }

  async stop() {
    const s = this.server;
    this.server = undefined;
    if (s) await new Promise<void>((r) => { s.close(() => r()); s.closeAllConnections(); });
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const fail = (code: number, message: string) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
    try {
      const got = Buffer.from(req.headers.authorization ?? ''), want = Buffer.from(`Bearer ${this.token}`);
      // The Host check stops web pages from reaching this server through DNS rebinding.
      if (!/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host ?? '')) return fail(403, 'Forbidden');
      if (got.length !== want.length || !timingSafeEqual(got, want)) return fail(401, 'Missing or wrong token');
      if (new URL(req.url ?? '/', 'http://x').pathname !== '/mcp') return fail(404, 'Not found');
      if (req.method !== 'POST') return fail(405, 'Method not allowed');
      const server = buildServer(this.deps);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { void transport.close(); void server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (e) { if (!res.headersSent) fail(500, (e as Error).message); }
  }
}
