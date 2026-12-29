import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AssetDetail, AssetLite, BatchResult, FileRole, LibKind, LibraryConfig, NewAssetFile, Snapshot, TrashItem } from '../shared/types';
import { MAP_ROLES, ROLE_SUFFIX } from '../shared/types';
import {
  type Asset, type RawDir, type Tree, GENERIC, IMAGE_EXTS, META_DIR, MODEL_EXTS, REFERENCING_EXTS, SUBSTANCE_EXTS, baseName, identify,
  isIgnoredDir, isIgnoredFile, isInside, join, metaIdOf, normKey, parentOf, sha, stemOf,
} from './identify';
import { type AssetRecord, type MetaRecord, MetaStore, recordId } from './meta';
import { UserError, copyNew, exists, friendly, limiter, moveAll, readJson, validName, writeAtomic } from './fsutil';

interface Lib {
  cfg: LibraryConfig;
  tree: Tree;
  meta: MetaStore;
  assets: Asset[];
  folders: string[];
  byFile: Map<string, Asset>;
  online: boolean;
  scanning: boolean;
  scanned: number;
  lastScan: number;
  error?: string;
  /** Folders changed by the user while a scan was running; re-read before the scan result is used. */
  touched: { rel: string; deep: boolean }[];
}
interface Touch { shallow?: string[]; deep?: string[] }
interface TrashInfo extends Omit<TrashItem, 'lib'> { paths: string[]; records: MetaRecord[] }

const extOf = (n: string) => path.extname(n).slice(1).toLowerCase();
const isUsable = (n: string) => { const e = extOf(n); return IMAGE_EXTS.has(e) || MODEL_EXTS.has(e) || SUBSTANCE_EXTS.has(e); };
const isMapRole = (r: string) => (MAP_ROLES as readonly string[]).includes(r);
export const libraryId = (kind: LibKind, p: string) => sha(`${kind}|${path.resolve(p).toLowerCase()}`).slice(0, 12);

export class LibraryService extends EventEmitter {
  private libs = new Map<string, Lib>();
  private assets = new Map<string, Asset>();
  private queue: Promise<unknown> = Promise.resolve();
  private io = limiter(32);
  private saveTimers = new Map<string, NodeJS.Timeout>();
  private changedTimer?: NodeJS.Timeout;

  constructor(private opts: { dataDir: string; userName: () => string }) { super(); }

  // ---------------------------------------------------------------- setup

  async setLibraries(configs: LibraryConfig[]) {
    const next = new Map<string, Lib>();
    for (const cfg of configs) {
      const old = this.libs.get(cfg.id);
      if (old) { old.cfg = cfg; next.set(cfg.id, old); continue; }
      const lib: Lib = { cfg, tree: new Map(), meta: new MetaStore(cfg.path), assets: [], folders: [], byFile: new Map(), online: true, scanning: false, scanned: 0, lastScan: 0, touched: [] };
      // Last known contents, so the app opens instantly and still works for browsing while the share is offline.
      const cache = await readJson<{ v: number; lastScan: number; tree: [string, RawDir][]; meta: MetaRecord[] }>(this.cacheFile(cfg.id));
      if (cache?.v === 1) {
        lib.tree = new Map(cache.tree);
        for (const r of cache.meta) lib.meta.records.set(recordId(r), r);
        lib.lastScan = cache.lastScan;
        this.rebuild(lib);
      }
      next.set(cfg.id, lib);
    }
    this.libs = next;
    this.reindex();
  }

  private cacheFile(id: string) { return path.join(this.opts.dataDir, 'index', `${id}.json`); }
  private save(lib: Lib) {
    clearTimeout(this.saveTimers.get(lib.cfg.id));
    this.saveTimers.set(lib.cfg.id, setTimeout(() => {
      void writeAtomic(this.cacheFile(lib.cfg.id), JSON.stringify({ v: 1, lastScan: lib.lastScan, tree: [...lib.tree], meta: [...lib.meta.records.values()] })).catch(() => {});
    }, 1500));
  }

  // ---------------------------------------------------------------- scanning

  async scanAll() { await Promise.all([...this.libs.values()].map((l) => this.scan(l))); }

  private async scan(lib: Lib) {
    if (lib.scanning) return;
    Object.assign(lib, { scanning: true, scanned: 0, touched: [], error: undefined });
    this.emit('progress', { lib: lib.cfg.id, scanned: 0, scanning: true });
    let last = 0;
    try {
      const tree: Tree = new Map();
      await this.read(lib, '', tree, true, (n) => {
        lib.scanned += n;
        if (Date.now() - last > 250) { last = Date.now(); this.emit('progress', { lib: lib.cfg.id, scanned: lib.scanned, scanning: true }); }
      });
      await lib.meta.load();
      await this.exclusive(async () => {
        for (const t of lib.touched) await this.reread(lib, tree, t.rel, t.deep);
        if (!this.libs.has(lib.cfg.id)) return;
        lib.tree = tree;
        lib.online = true;
        lib.lastScan = Date.now();
        this.rebuild(lib);
        await this.relink(lib).catch(() => {});
      });
      this.save(lib);
    } catch (e) {
      lib.online = await exists(lib.cfg.path);
      lib.error = lib.online ? friendly(e) : `${lib.cfg.path} can't be reached. Showing the last known contents.`;
    } finally {
      lib.scanning = false;
      this.emit('progress', { lib: lib.cfg.id, scanned: lib.scanned, scanning: false });
      this.reindex();
    }
  }

  private async list(lib: Lib, rel: string): Promise<RawDir> {
    const abs = this.abs(lib, rel);
    const entries = await this.io(() => fs.readdir(abs, { withFileTypes: true }));
    const others = new Set([...this.libs.values()].filter((l) => l !== lib).map((l) => path.resolve(l.cfg.path).toLowerCase()));
    const dirs = entries.filter((e) => e.isDirectory() && !isIgnoredDir(e.name) && !others.has(path.join(abs, e.name).toLowerCase())).map((e) => e.name).sort((a, b) => a.localeCompare(b));
    const files = (await Promise.all(entries.filter((e) => !e.isDirectory() && !isIgnoredFile(e.name)).map((e) => this.io(async () => {
      try {
        const s = await fs.stat(path.join(abs, e.name));
        return s.isFile() ? { name: e.name, size: s.size, mtime: Math.round(s.mtimeMs) } : null;
      } catch { return null; }
    })))).filter((f) => f !== null);
    return { dirs, files };
  }

  private async read(lib: Lib, rel: string, out: Tree, root: boolean, progress?: (files: number) => void): Promise<void> {
    let d: RawDir;
    try { d = await this.list(lib, rel); } catch (e) {
      if (root || (e as NodeJS.ErrnoException).code === 'ENOENT') throw e;
      // One unreadable folder (permissions, network blip): keep what we knew about it instead of dropping it.
      for (const [k, v] of lib.tree) if (isInside(k, rel)) out.set(k, v);
      return;
    }
    out.set(rel, d);
    progress?.(d.files.length);
    await Promise.all(d.dirs.map((s) => this.read(lib, join(rel, s), out, false, progress).catch((e) => {
      if (e.code !== 'ENOENT') throw e; // Removed while we were scanning.
      d.dirs = d.dirs.filter((x) => x !== s);
    })));
  }

  /** Brings one folder (optionally with everything below it) up to date in a tree. */
  private async reread(lib: Lib, tree: Tree, rel: string, deep: boolean) {
    if (!(await exists(this.abs(lib, rel)))) {
      if (rel === '') throw new UserError('The library folder is not reachable.');
      for (const k of [...tree.keys()]) if (isInside(k, rel)) tree.delete(k);
      const parent = tree.get(parentOf(rel));
      if (parent) parent.dirs = parent.dirs.filter((d) => d !== baseName(rel));
      return;
    }
    if (deep) {
      for (const k of [...tree.keys()]) if (isInside(k, rel)) tree.delete(k);
      await this.read(lib, rel, tree, true);
    } else {
      const d = await this.list(lib, rel);
      const known = new Set(d.dirs);
      for (const k of [...tree.keys()]) if (k !== rel && isInside(k, rel)) { const sub = rel ? k.slice(rel.length + 1) : k; if (!known.has(sub.split('/')[0])) tree.delete(k); }
      tree.set(rel, d);
      for (const s of d.dirs) if (!tree.has(join(rel, s))) await this.read(lib, join(rel, s), tree, true);
    }
    for (let r = rel; r !== ''; r = parentOf(r)) {
      const p = tree.get(parentOf(r)) ?? { files: [], dirs: [] };
      if (!p.dirs.includes(baseName(r))) { p.dirs = [...p.dirs, baseName(r)].sort((a, b) => a.localeCompare(b)); tree.set(parentOf(r), p); }
    }
  }

  private async refresh(lib: Lib, t: Touch) {
    for (const [list, deep] of [[t.deep, true], [t.shallow, false]] as const) {
      for (const rel of new Set(list)) {
        if (lib.scanning) lib.touched.push({ rel, deep });
        await this.reread(lib, lib.tree, rel, deep);
      }
    }
    this.rebuild(lib);
  }

  private rebuild(lib: Lib) {
    const categories = new Set<string>(), assetFolders = new Set<string>();
    for (const r of lib.meta.records.values()) if (r.type === 'folder') (r.mode === 'asset' ? assetFolders : categories).add(r.home.toLowerCase());
    const { assets, folders } = identify(lib.cfg.id, lib.cfg.kind, lib.tree, { categories, assetFolders });
    lib.byFile = new Map();
    for (const a of assets) {
      const r = this.record(lib, a);
      if (r?.displayName) a.name = r.displayName;
      if (r?.roles && Object.keys(r.roles).length) {
        for (const f of a.files) if (r.roles[f.name]) f.role = r.roles[f.name];
        const maps = new Set(a.files.filter((f) => isMapRole(f.role)).map((f) => f.role));
        if (a.type === 'pbr' || a.type === 'texture') a.type = maps.size >= 2 ? 'pbr' : 'texture';
        a.sig = sha(a.sig + JSON.stringify(r.roles));
      }
      for (const f of a.files) lib.byFile.set(f.rel.toLowerCase(), a);
    }
    lib.assets = assets;
    lib.folders = folders;
  }

  private reindex() {
    this.assets.clear();
    for (const l of this.libs.values()) for (const a of l.assets) this.assets.set(a.id, a);
    clearTimeout(this.changedTimer);
    this.changedTimer = setTimeout(() => this.emit('changed'), 30);
  }

  private record(lib: Lib, a: Asset) {
    const r = lib.meta.records.get(metaIdOf(a.home, a.group, a.key));
    return r?.type === 'asset' ? r : undefined;
  }

  /** Someone moved files in Explorer: find assets whose notes are now filed under the old location. */
  private async relink(lib: Lib) {
    const live = new Set(lib.assets.map((a) => metaIdOf(a.home, a.group, a.key)));
    const orphans = [...lib.meta.records].filter(([id, r]) => r.type === 'asset' && !live.has(id)) as [string, AssetRecord][];
    if (!orphans.length) return;
    const byFp = new Map<string, Asset[]>();
    for (const a of lib.assets) if (!this.record(lib, a)) byFp.set(a.fp, [...(byFp.get(a.fp) ?? []), a]);
    let moved = false;
    for (const [id, r] of orphans) {
      const hit = byFp.get(r.fp);
      if (hit?.length !== 1) continue; // Ambiguous or really gone: leave the record alone, nothing is lost.
      byFp.delete(r.fp);
      await lib.meta.move(id, { ...r, home: hit[0].home, group: hit[0].group, key: hit[0].key });
      moved = true;
    }
    if (moved) this.rebuild(lib);
  }

  // ---------------------------------------------------------------- reading

  snapshot(): Snapshot {
    return {
      libraries: [...this.libs.values()].map((l) => ({ ...l.cfg, online: l.online, scanning: l.scanning, scanned: l.scanned, lastScan: l.lastScan, error: l.error, folders: l.folders })),
      assets: [...this.libs.values()].flatMap((l) => l.assets.map((a) => this.lite(l, a))),
    };
  }

  private lite(lib: Lib, a: Asset): AssetLite {
    const r = this.record(lib, a);
    const main = a.files.filter((f) => f.role !== 'support' && f.role !== 'preview');
    const shown = a.type === 'model' ? main.filter((f) => f.role === 'model') : main;
    return {
      id: a.id, lib: a.lib, kind: a.kind, type: a.type, name: a.name, folder: a.folder, sig: a.sig,
      exts: [...new Set((shown.length ? shown : a.files).map((f) => f.ext))],
      res: [...new Set(a.files.map((f) => f.res).filter((x) => x !== undefined))].sort((x, y) => parseInt(x) - parseInt(y)),
      fileCount: a.files.length, size: a.files.reduce((s, f) => s + f.size, 0), modified: Math.max(...a.files.map((f) => f.mtime)),
      tags: r?.tags ?? [], noteCount: r?.notes.length ?? 0,
    };
  }

  private need(id: string): { lib: Lib; a: Asset } {
    const a = this.assets.get(id);
    const lib = a && this.libs.get(a.lib);
    if (!a || !lib) throw new UserError('That asset is no longer in the library. Press Refresh and try again.');
    return { lib, a };
  }
  private needLib(id: string) {
    const lib = this.libs.get(id);
    if (!lib) throw new UserError('Unknown library.');
    return lib;
  }
  private needFolder(lib: Lib, rel: string) {
    if (rel === '') return '';
    const hit = lib.folders.find((f) => f.toLowerCase() === rel.toLowerCase());
    if (hit === undefined) throw new UserError(`The folder "${rel}" was not found. Press Refresh and try again.`);
    return hit;
  }

  has(id: string) { return this.assets.has(id); }
  asset(id: string) { return this.need(id).a; }

  detailNow(id: string): AssetDetail {
    const { lib, a } = this.need(id);
    return {
      ...this.lite(lib, a), home: a.home, ownFolder: a.ownFolder, absPath: this.abs(lib, a.home), notes: this.record(lib, a)?.notes ?? [],
      files: a.files.map(({ base: _, ...f }) => f),
    };
  }

  /** Also picks up notes another computer (or Claude) just added, without waiting for the hourly scan. */
  async detail(id: string): Promise<AssetDetail | null> {
    if (!this.has(id)) return null;
    const { lib, a } = this.need(id);
    const before = JSON.stringify(this.record(lib, a) ?? null);
    await lib.meta.reload(metaIdOf(a.home, a.group, a.key));
    if (JSON.stringify(this.record(lib, a) ?? null) !== before) { this.rebuild(lib); this.reindex(); this.save(lib); }
    return this.has(id) ? this.detailNow(id) : null;
  }

  abs(libOrId: Lib | string, rel: string): string {
    const lib = typeof libOrId === 'string' ? this.needLib(libOrId) : libOrId;
    const parts = rel.split(/[\\/]/).filter(Boolean);
    if (parts.some((p) => p === '..' || p === '.' || p.includes(':') || p.includes('\0'))) throw new UserError('Invalid path.');
    return path.join(lib.cfg.path, ...parts);
  }

  root(libId: string) { return this.needLib(libId).cfg.path; }

  /** Which dropped paths are assets we already own (a move) and which come from outside (an import)? */
  resolveDrop(paths: string[]) {
    const ids = new Set<string>(), external: string[] = [];
    for (const p of paths) {
      let owner: Asset | undefined, inside = false;
      for (const lib of this.libs.values()) {
        const rel = path.relative(lib.cfg.path, p);
        if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
        inside = true;
        const key = rel.split(path.sep).join('/').toLowerCase();
        owner ??= lib.byFile.get(key) ?? lib.assets.find((a) => a.ownFolder && a.home.toLowerCase() === key);
      }
      if (owner) ids.add(owner.id); else if (!inside) external.push(p);
    }
    return { assetIds: [...ids], external };
  }

  // ---------------------------------------------------------------- changing things

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  private change<T>(lib: Lib, fn: () => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      try { return await fn(); } finally { this.reindex(); this.save(lib); }
    });
  }

  private blank(a: Asset): AssetRecord { return { type: 'asset', home: a.home, group: a.group, key: a.key, fp: a.fp, tags: [], notes: [] }; }

  private editMeta(id: string, fn: (r: AssetRecord) => void) {
    const { lib } = this.need(id);
    return this.change(lib, async () => {
      const { a } = this.need(id);
      await lib.meta.update(this.blank(a), fn);
      this.rebuild(lib);
    });
  }

  addNote(id: string, text: string, author = this.opts.userName()) {
    const t = text.trim();
    if (!t) throw new UserError('The note is empty.');
    return this.editMeta(id, (r) => { r.notes.push({ id: randomUUID(), author, text: t.slice(0, 20000), createdAt: Date.now() }); });
  }
  editNote(id: string, noteId: string, text: string) {
    const t = text.trim();
    if (!t) throw new UserError('The note is empty.');
    return this.editMeta(id, (r) => {
      const n = r.notes.find((x) => x.id === noteId);
      if (!n) throw new UserError('That note was already deleted.');
      n.text = t.slice(0, 20000); n.editedAt = Date.now();
    });
  }
  deleteNote(id: string, noteId: string) { return this.editMeta(id, (r) => { r.notes = r.notes.filter((n) => n.id !== noteId); }); }
  setTags(id: string, tags: string[]) {
    const clean = [...new Set(tags.map((t) => t.trim().toLowerCase().slice(0, 60)).filter(Boolean))];
    return this.editMeta(id, (r) => { r.tags = clean; });
  }
  setRole(id: string, rel: string, role: FileRole | null) {
    const name = baseName(rel);
    return this.editMeta(id, (r) => {
      const roles = { ...r.roles };
      if (role) roles[name] = role; else delete roles[name];
      r.roles = roles;
    });
  }

  /** Re-files the notes of everything below a folder that moved. */
  private async remap(lib: Lib, from: string, to: string, skip?: string) {
    for (const [id, r] of [...lib.meta.records]) {
      if (id === skip || !isInside(r.home.toLowerCase(), from.toLowerCase())) continue;
      await lib.meta.move(id, { ...r, home: to + r.home.slice(from.length) });
    }
  }

  /** Attaches a saved record to whichever asset now owns `rel`. */
  private async rehome(lib: Lib, oldId: string, rec: AssetRecord | undefined, rel: string, renamed?: Map<string, string>): Promise<Asset> {
    const a = lib.byFile.get(rel.toLowerCase());
    if (!a) throw new UserError('The files were moved, but could not be found afterwards. Press Refresh.');
    if (!rec) return a;
    const roles = rec.roles && Object.fromEntries(Object.entries(rec.roles).map(([n, r]) => [renamed?.get(n) ?? n, r]));
    await lib.meta.move(oldId, { ...rec, roles, home: a.home, group: a.group, key: a.key, fp: a.fp });
    this.rebuild(lib);
    return lib.byFile.get(rel.toLowerCase()) ?? a;
  }

  private async markFolder(lib: Lib, home: string, mode: 'category' | 'asset') {
    if (home === '') return;
    const old = [...lib.meta.records.values()].find((r) => r.type === 'folder' && r.home.toLowerCase() === home.toLowerCase());
    if (old?.type === 'folder' && old.mode === mode) return;
    await lib.meta.put({ type: 'folder', home, mode });
  }

  createFolder(libId: string, parent: string, name: string) {
    const lib = this.needLib(libId);
    return this.change(lib, async () => {
      const rel = join(this.needFolder(lib, parent), validName(name));
      const abs = this.abs(lib, rel);
      if (await exists(abs)) throw new UserError(`A folder named "${baseName(rel)}" already exists here.`);
      await fs.mkdir(abs);
      await this.markFolder(lib, rel, 'category');
      await this.refresh(lib, { deep: [rel] });
      return rel;
    });
  }

  renameFolder(libId: string, folder: string, name: string) {
    return this.relocateFolder(libId, folder, (rel) => join(parentOf(rel), validName(name)));
  }
  moveFolder(libId: string, folder: string, newParent: string) {
    return this.relocateFolder(libId, folder, (rel, lib) => join(this.needFolder(lib, newParent), baseName(rel)));
  }
  private relocateFolder(libId: string, folder: string, target: (rel: string, lib: Lib) => string) {
    const lib = this.needLib(libId);
    return this.change(lib, async () => {
      const rel = this.needFolder(lib, folder);
      if (rel === '') throw new UserError('The library folder itself can\'t be renamed or moved here.');
      const to = target(rel, lib);
      if (to === rel) return rel;
      if (to !== rel && isInside(to.toLowerCase(), rel.toLowerCase()) && to.toLowerCase() !== rel.toLowerCase()) throw new UserError('A folder can\'t be moved into itself.');
      await moveAll([[this.abs(lib, rel), this.abs(lib, to)]]);
      await this.remap(lib, rel, to);
      await this.markFolder(lib, to, 'category');
      await this.refresh(lib, { shallow: [parentOf(rel)], deep: [to] });
      return to;
    });
  }

  deleteFolder(libId: string, folder: string) {
    const lib = this.needLib(libId);
    return this.change(lib, async () => {
      const rel = this.needFolder(lib, folder);
      if (rel === '') throw new UserError('The library folder itself can\'t be deleted.');
      const records = [...lib.meta.records.values()].filter((r) => isInside(r.home.toLowerCase(), rel.toLowerCase()));
      await this.toTrash(lib, { name: baseName(rel), type: 'folder', originalPath: rel }, [rel], records);
      await this.refresh(lib, { shallow: [parentOf(rel)] });
    });
  }

  private async batch(ids: string[], fn: (id: string) => Promise<string>): Promise<BatchResult> {
    const res: BatchResult = { ok: [], errors: [] };
    for (const id of new Set(ids)) {
      const name = this.assets.get(id)?.name ?? id;
      try { res.ok.push(await fn(id)); } catch (e) { res.errors.push({ name, error: friendly(e) }); }
    }
    return res;
  }

  moveAssets(ids: string[], libId: string, folder: string) { return this.batch(ids, (id) => this.moveAsset(id, libId, folder)); }

  private moveAsset(id: string, libId: string, folder: string) {
    const { lib } = this.need(id);
    if (lib.cfg.id !== libId) throw new UserError('Assets can only be moved inside the library they belong to.');
    return this.change(lib, async () => {
      const { a } = this.need(id);
      const dest = this.needFolder(lib, folder);
      if (a.folder.toLowerCase() === dest.toLowerCase()) return id;
      const rec = this.record(lib, a);
      const oldId = metaIdOf(a.home, a.group, a.key);
      const first = a.files[0].rel;
      if (a.ownFolder) {
        const to = join(dest, baseName(a.home));
        await moveAll([[this.abs(lib, a.home), this.abs(lib, to)]]);
        await this.remap(lib, a.home, to, oldId);
        await this.markFolder(lib, to, 'asset');
        await this.markFolder(lib, dest, 'category');
        await this.refresh(lib, { shallow: [parentOf(a.home)], deep: [to] });
        return (await this.rehome(lib, oldId, rec, to + first.slice(a.home.length))).id;
      }
      if (lib.assets.some((x) => x.home === dest && x.key === a.key && x.group === a.group)) throw new UserError(`"${a.name}" already exists in that folder.`);
      const newRel = (rel: string) => join(dest, a.home ? rel.slice(a.home.length + 1) : rel);
      await moveAll(a.files.map((f) => [this.abs(lib, f.rel), this.abs(lib, newRel(f.rel))]));
      const subs = new Set(a.files.map((f) => parentOf(f.rel)).filter((d) => d !== a.home));
      for (const d of subs) await fs.rmdir(this.abs(lib, d)).catch(() => {}); // Only succeeds when nothing is left inside.
      await this.markFolder(lib, dest, 'category');
      await this.refresh(lib, { deep: [...subs, ...[...subs].map((d) => newRel(d))], shallow: [a.home, dest] });
      return (await this.rehome(lib, oldId, rec, newRel(first))).id;
    });
  }

  renameAsset(id: string, input: string) {
    const { lib } = this.need(id);
    return this.change(lib, async () => {
      const { a } = this.need(id);
      const name = validName(input);
      if (name === a.name) return id;
      const rec = this.record(lib, a);
      const oldId = metaIdOf(a.home, a.group, a.key);
      const own = (f: Asset['files'][number]) => f.base !== '' && normKey(f.base) === a.key && !GENERIC.test(a.key);
      let targets: Asset['files'];
      if (a.group === 'm') targets = a.files.filter((f) => (f.role === 'model' || f.role === 'preview') && own(f));
      else targets = a.files.some((f) => REFERENCING_EXTS.has(f.ext)) ? [] : a.files.filter(own);
      // In a shared folder, files are tied together by name alone: rename all of them or none.
      if (!a.ownFolder && targets.length !== a.files.length) targets = [];
      const newFile = new Map(targets.map((f) => [f.name, name + f.name.slice(f.base.length)]));
      const newRel = (f: Asset['files'][number]) => join(parentOf(f.rel), newFile.get(f.name) ?? f.name);
      const pairs = targets.map((f): [string, string] => [this.abs(lib, f.rel), this.abs(lib, newRel(f))]);

      if (!a.ownFolder) {
        if (!targets.length) {
          await lib.meta.update(this.blank(a), (r) => { r.displayName = name; });
          this.rebuild(lib);
          return id;
        }
        const key = normKey(name);
        if (key !== a.key && lib.assets.some((x) => x !== a && x.home === a.home && x.key === key && x.group === a.group)) throw new UserError(`"${name}" already exists in that folder.`);
        await moveAll(pairs);
        await this.refresh(lib, { shallow: [a.home], deep: [...new Set(a.files.map((f) => parentOf(f.rel)).filter((d) => d !== a.home))] });
        const next = await this.rehome(lib, oldId, rec && { ...rec, displayName: undefined }, newRel(a.files[0]), newFile);
        return next.id;
      }

      const to = join(parentOf(a.home), name);
      const absFrom = this.abs(lib, a.home), absTo = this.abs(lib, to);
      if (absFrom.toLowerCase() !== absTo.toLowerCase() && (await exists(absTo))) throw new UserError(`"${name}" already exists in that folder.`);
      await moveAll(pairs);
      try { await moveAll([[absFrom, absTo]]); } catch (e) {
        await moveAll(pairs.map(([x, y]) => [y, x])).catch(() => {});
        throw e;
      }
      await this.remap(lib, a.home, to, oldId);
      await this.markFolder(lib, to, 'asset');
      await this.refresh(lib, { shallow: [parentOf(a.home)], deep: [to] });
      const base: AssetRecord = rec ?? this.blank(a);
      const displayName = targets.length || GENERIC.test(a.key) ? undefined : name;
      const next = await this.rehome(lib, oldId, { ...base, displayName }, to + newRel(a.files[0]).slice(a.home.length), newFile);
      return next.id;
    });
  }

  deleteAssets(ids: string[]) {
    return this.batch(ids, (id) => {
      const { lib } = this.need(id);
      return this.change(lib, async () => {
        const { a } = this.need(id);
        const rec = this.record(lib, a);
        const paths = a.ownFolder ? [a.home] : a.files.map((f) => f.rel);
        const records: MetaRecord[] = a.ownFolder ? [...lib.meta.records.values()].filter((r) => isInside(r.home.toLowerCase(), a.home.toLowerCase())) : rec ? [rec] : [];
        await this.toTrash(lib, { name: a.name, type: 'asset', originalPath: a.ownFolder ? a.home : join(a.home, a.name) }, paths, records);
        await this.refresh(lib, a.ownFolder ? { shallow: [parentOf(a.home)] } : { shallow: [a.home], deep: [...new Set(a.files.map((f) => parentOf(f.rel)).filter((d) => d !== a.home))] });
        return a.name;
      });
    });
  }

  deleteFile(id: string, rel: string) {
    const { lib } = this.need(id);
    return this.change(lib, async () => {
      const { a } = this.need(id);
      const f = a.files.find((x) => x.rel === rel);
      if (!f) throw new UserError('That file is no longer part of this asset.');
      const rec = this.record(lib, a);
      const oldId = metaIdOf(a.home, a.group, a.key);
      const other = a.files.find((x) => x !== f);
      await this.toTrash(lib, { name: f.name, type: 'file', originalPath: rel }, [rel], []);
      await this.refresh(lib, { shallow: [parentOf(rel)] });
      if (other && rec) await this.rehome(lib, oldId, rec, other.rel);
    });
  }

  addFiles(id: string, paths: string[]): Promise<BatchResult> {
    const { lib } = this.need(id);
    return this.change(lib, async () => {
      const { a } = this.need(id);
      const rec = this.record(lib, a);
      const oldId = metaIdOf(a.home, a.group, a.key);
      const res: BatchResult = { ok: [], errors: [] };
      for (const p of paths) {
        const name = path.basename(p);
        try {
          // In a shared folder the name is what ties files together, so give the newcomer the asset's name.
          let target = name;
          if (!a.ownFolder && a.group === 'i') {
            const base = a.files.find((f) => normKey(f.base) === a.key)?.base ?? a.name;
            if (!normKey(stemOf(name)).startsWith(a.key)) target = `${base}_${name}`;
          }
          await copyNew(p, this.abs(lib, join(a.home, target)));
          res.ok.push(name);
        } catch (e) { res.errors.push({ name, error: friendly(e) }); }
      }
      await this.refresh(lib, { shallow: [a.home] });
      await this.rehome(lib, oldId, rec, a.files[0].rel);
      return res;
    });
  }

  createAsset(libId: string, folder: string, input: string, files: NewAssetFile[]) {
    const lib = this.needLib(libId);
    return this.change(lib, async () => {
      const name = validName(input);
      if (!files.length) throw new UserError('Add at least one file.');
      const parent = this.needFolder(lib, folder);
      const home = join(parent, name);
      const absHome = this.abs(lib, home);
      if (await exists(absHome)) throw new UserError(`"${name}" already exists in that folder.`);
      const names = files.map((f) => (f.role === 'keep' ? path.basename(f.path) : `${name}_${ROLE_SUFFIX[f.role]}${path.extname(f.path).toLowerCase()}`));
      const dup = names.find((n, i) => names.findIndex((m) => m.toLowerCase() === n.toLowerCase()) !== i);
      if (dup) throw new UserError(`Two files would both be saved as "${dup}". Give each one a different map type.`);
      if (!names.some(isUsable)) throw new UserError('None of those files are a supported texture or model format.');
      await fs.mkdir(absHome);
      try { for (let i = 0; i < files.length; i++) await copyNew(files[i].path, path.join(absHome, names[i])); } catch (e) {
        await fs.rm(absHome, { recursive: true, force: true }).catch(() => {}); // We created this folder just now.
        throw e;
      }
      await this.markFolder(lib, home, 'asset');
      await this.markFolder(lib, parent, 'category');
      await this.refresh(lib, { deep: [home] });
      const main = names.find(isUsable)!;
      return lib.byFile.get(join(home, main).toLowerCase())?.id ?? '';
    });
  }

  importPaths(libId: string, folder: string, paths: string[]): Promise<BatchResult> {
    const lib = this.needLib(libId);
    return this.change(lib, async () => {
      const dest = this.needFolder(lib, folder);
      const res: BatchResult = { ok: [], errors: [] };
      const touched: string[] = [];
      for (const p of paths) {
        const name = path.basename(p);
        try {
          const st = await fs.stat(p);
          const to = this.abs(lib, join(dest, name));
          if (st.isDirectory()) {
            const rel = path.relative(p, to);
            if (!rel.startsWith('..') && !path.isAbsolute(rel)) throw new UserError('A folder can\'t be imported into itself.');
            touched.push(join(dest, name));
          } else if (!isUsable(name) && extOf(name) !== 'mtl' && extOf(name) !== 'bin') throw new UserError('Not a supported texture or model format.');
          await copyNew(p, to);
          res.ok.push(name);
        } catch (e) { res.errors.push({ name, error: friendly(e) }); }
      }
      await this.markFolder(lib, dest, 'category');
      await this.refresh(lib, { shallow: [dest], deep: touched });
      return res;
    });
  }

  /** Copies an asset out of the library, ready to use in a project. Never overwrites. */
  async exportAsset(id: string, dest: string, filter: { roles?: string[]; res?: string } = {}) {
    const { lib, a } = this.need(id);
    if (!path.isAbsolute(dest)) throw new UserError('The destination must be a full path.');
    const files = a.files.filter((f) => (!filter.roles?.length || filter.roles.includes(f.role)) && (!filter.res || !f.res || f.res.toLowerCase() === filter.res.toLowerCase()));
    if (!files.length) throw new UserError('No files match that selection.');
    const safe = a.name.replace(/[<>:"/\\|?*]/g, '_');
    let target = path.join(dest, safe);
    for (let n = 2; await exists(target); n++) target = path.join(dest, `${safe} (${n})`);
    const out: string[] = [];
    for (const f of files) {
      const to = path.join(target, ...(a.home ? f.rel.slice(a.home.length + 1) : f.rel).split('/'));
      await copyNew(this.abs(lib, f.rel), to);
      out.push(to);
    }
    return { folder: target, files: out };
  }

  // ---------------------------------------------------------------- trash (on the share, so anyone can restore)

  private trashDir(lib: Lib, id = '') {
    if (id && !/^[\w-]+$/.test(id)) throw new UserError('Invalid trash item.');
    return path.join(lib.cfg.path, META_DIR, 'trash', id);
  }

  private async toTrash(lib: Lib, item: Pick<TrashItem, 'name' | 'type' | 'originalPath'>, paths: string[], records: MetaRecord[]) {
    const id = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const dir = this.trashDir(lib, id);
    const info: TrashInfo = { id, ...item, deletedAt: Date.now(), deletedBy: this.opts.userName(), paths, records };
    await writeAtomic(path.join(dir, 'info.json'), JSON.stringify(info));
    try { await moveAll(paths.map((p) => [this.abs(lib, p), path.join(dir, 'files', ...p.split('/'))])); } catch (e) {
      // Everything was rolled back to its original place; rmdir (not rm) so nothing real can be lost here.
      await fs.rm(path.join(dir, 'info.json'), { force: true }).catch(() => {});
      throw e;
    }
    for (const r of records) await lib.meta.remove(recordId(r)).catch(() => {});
  }

  async listTrash(): Promise<TrashItem[]> {
    const all = await Promise.all([...this.libs.values()].map(async (lib) => {
      const ids = await fs.readdir(this.trashDir(lib)).catch(() => [] as string[]);
      const infos = await Promise.all(ids.map((id) => this.io(() => readJson<TrashInfo>(path.join(this.trashDir(lib), id, 'info.json')))));
      return infos.filter((i) => i !== null).map(({ paths: _p, records: _r, ...i }) => ({ ...i, lib: lib.cfg.id }));
    }));
    return all.flat().sort((a, b) => b.deletedAt - a.deletedAt);
  }

  restoreTrash(libId: string, id: string) {
    const lib = this.needLib(libId);
    return this.change(lib, async () => {
      const dir = this.trashDir(lib, id);
      const info = await readJson<TrashInfo>(path.join(dir, 'info.json'));
      if (!info) throw new UserError('That item is no longer in the trash.');
      await moveAll(info.paths.map((p) => [path.join(dir, 'files', ...p.split('/')), this.abs(lib, p)]));
      for (const r of info.records) await lib.meta.put(r);
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      await this.refresh(lib, info.type === 'folder' ? { deep: info.paths } : { shallow: [...new Set(info.paths.map(parentOf))] });
    });
  }

  async purgeTrash(libId: string, id: string) {
    if (!id) throw new UserError('Invalid trash item.');
    await fs.rm(this.trashDir(this.needLib(libId), id), { recursive: true, force: true });
  }
}
