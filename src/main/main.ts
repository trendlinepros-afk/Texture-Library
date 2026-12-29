import { BrowserWindow, Menu, app, clipboard, dialog, ipcMain, nativeImage, nativeTheme, protocol, shell } from 'electron';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { Api, Events, LibraryConfig, McpInfo } from '../shared/types';
import { IMAGE_EXTS, MODEL_EXTS, SUBSTANCE_EXTS } from './identify';
import { LibraryService, libraryId } from './library';
import { Images } from './images';
import { McpHost } from './mcp';
import { SettingsStore } from './settings';
import { Updater } from './updater';
import { UserError, exists, friendly, writeAtomic } from './fsutil';

// More simultaneous file requests: listing a share is mostly waiting for the network.
process.env.UV_THREADPOOL_SIZE = '32';
if (process.env.TL_DATA) app.setPath('userData', process.env.TL_DATA);
protocol.registerSchemesAsPrivileged([{ scheme: 'tl', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);

const HOUR = 60 * 60 * 1000;
const RENDERER = path.join(__dirname, '..', 'renderer');
const PRELOAD = path.join(__dirname, 'preload.cjs');
const ICON = path.join(RENDERER, 'icon.png');

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(start).catch((e) => { dialog.showErrorBox('Texture Library could not start', String(e?.stack ?? e)); app.exit(1); });

async function start() {
  Menu.setApplicationMenu(null);
  const data = app.getPath('userData');
  const settings = new SettingsStore(data);
  const library = new LibraryService({ dataDir: data, userName: () => settings.value.userName });
  let win: BrowserWindow | undefined;
  const emit = <K extends keyof Events>(name: K, payload: Events[K]) => { if (win && !win.isDestroyed()) win.webContents.send('event', name, payload); };

  const lockDown = (w: BrowserWindow) => {
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', (e) => e.preventDefault());
  };
  const webPreferences = { preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false };
  const images = new Images(library, () => {
    const w = new BrowserWindow({ show: false, width: 512, height: 512, webPreferences: { ...webPreferences, backgroundThrottling: false } });
    lockDown(w);
    void w.loadURL('tl://app/render.html');
    return w;
  });
  const updater = new Updater((s) => emit('update:state', s));
  const mcp = new McpHost({ library, thumb: (id) => images.thumb(id), image: (l, r, s) => images.image(l, r, s), version: app.getVersion() }, path.join(data, 'mcp.json'));

  protocol.handle('tl', (req) => serve(req, library, images));

  // -------------------------------------------------------------- window
  const overlay = () => (nativeTheme.shouldUseDarkColors ? { color: '#0b0c0d', symbolColor: '#c9cdd2' } : { color: '#eceef1', symbolColor: '#33373d' });
  nativeTheme.themeSource = settings.value.theme;
  const background = process.argv.includes('--background');
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 980, minHeight: 600, show: false, title: 'Texture Library', icon: ICON,
    backgroundColor: overlay().color, titleBarStyle: 'hidden', titleBarOverlay: { ...overlay(), height: 56 }, webPreferences,
  });
  lockDown(win);
  win.once('ready-to-show', () => (background ? win?.minimize() : win?.show()));
  win.on('closed', () => { win = undefined; images.dispose(); app.quit(); });
  nativeTheme.on('updated', () => { if (win && process.platform === 'win32') win.setTitleBarOverlay({ ...overlay(), height: 56 }); });
  app.on('second-instance', (_e, argv) => { if (!win || argv.includes('--background')) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); });
  app.on('window-all-closed', () => app.quit());

  // -------------------------------------------------------------- scanning: at start, hourly and on demand
  library.on('changed', () => emit('library:changed', undefined));
  library.on('progress', (p) => emit('library:progress', p));
  let lastScan = 0;
  const scan = () => { lastScan = Date.now(); images.retryFailed(); void library.scanAll(); };
  // Checked every minute instead of one long timer, so it also catches up after the computer was asleep.
  setInterval(() => { if (Date.now() - lastScan >= HOUR) scan(); }, 60_000);

  // -------------------------------------------------------------- what the interface can ask for
  const bridge = path.join(__dirname, 'mcp-bridge.cjs').replace('app.asar', 'app.asar.unpacked');
  const desktopEntry = () => ({ command: process.execPath, args: [bridge], env: { ELECTRON_RUN_AS_NODE: '1', TL_DATA: data, ...(app.isPackaged ? {} : { TL_APP_ARGS: JSON.stringify([app.getAppPath()]) }) } });
  const mcpInfo = (): McpInfo => ({
    running: mcp.running, url: mcp.url, token: mcp.token, error: mcp.error,
    claudeDesktopConfig: JSON.stringify({ mcpServers: { 'texture-library': desktopEntry() } }, null, 2),
    claudeCodeCommand: `claude mcp add --scope user --transport http texture-library ${mcp.url} --header "Authorization: Bearer ${mcp.token}"`,
  });
  const pick = async (o: Electron.OpenDialogOptions) => { const r = win ? await dialog.showOpenDialog(win, o) : await dialog.showOpenDialog(o); return r.canceled ? [] : r.filePaths; };

  const api: { [K in keyof Api]: (...a: Parameters<Api[K]>) => ReturnType<Api[K]> | Promise<ReturnType<Api[K]>> } = {
    'settings:get': () => settings.value,
    'settings:update': async (p) => {
      const next: typeof p = {};
      if (p.theme && ['system', 'light', 'dark'].includes(p.theme)) next.theme = p.theme;
      if (typeof p.userName === 'string' && p.userName.trim()) next.userName = p.userName.trim().slice(0, 60);
      if (typeof p.mcpEnabled === 'boolean') next.mcpEnabled = p.mcpEnabled;
      if (Number.isInteger(p.mcpPort) && p.mcpPort! >= 1024 && p.mcpPort! < 65500) next.mcpPort = p.mcpPort;
      settings.update(next);
      if (next.theme) nativeTheme.themeSource = next.theme;
      if (next.mcpEnabled !== undefined || next.mcpPort !== undefined) await (settings.value.mcpEnabled ? mcp.start(settings.value.mcpPort) : mcp.stop());
      emit('settings:changed', settings.value);
      return settings.value;
    },
    'libraries:set': async (list) => {
      const libs: LibraryConfig[] = [];
      for (const { kind, path: p } of list) {
        const abs = path.resolve(p.trim());
        if (!p.trim() || !path.isAbsolute(p.trim())) throw new UserError('Choose a folder, or type a full path like \\\\server\\share\\Textures.');
        const known = settings.value.libraries.some((l) => l.path === abs); // An already configured share may be offline right now.
        if (!known && !(await fs.stat(abs).then((s) => s.isDirectory(), () => false))) throw new UserError(`"${abs}" can't be opened. Check the path and that you have access to it.`);
        if (libs.some((l) => l.path.toLowerCase() === abs.toLowerCase())) throw new UserError('Each library needs its own folder. Textures and 3D models can\'t share the same one.');
        libs.push({ id: libraryId(kind, abs), kind, path: abs, name: path.basename(abs) || abs });
      }
      if (!libs.some((l) => l.kind === 'textures') || !libs.some((l) => l.kind === 'models')) throw new UserError('Choose both a texture library and a 3D model library.');
      settings.update({ libraries: libs });
      await library.setLibraries(libs);
      scan();
      emit('settings:changed', settings.value);
      return settings.value;
    },
    'dialog:folder': async (title) => (await pick({ title, properties: ['openDirectory', 'createDirectory'] }))[0] ?? null,
    'dialog:files': (kind) => pick({
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: kind === 'models' ? 'Models and textures' : 'Textures', extensions: [...(kind === 'models' ? [...MODEL_EXTS, 'mtl', 'bin'] : SUBSTANCE_EXTS), ...IMAGE_EXTS] }, { name: 'All files', extensions: ['*'] }],
    }),
    'app:info': () => ({ version: app.getVersion(), platform: process.platform, packaged: app.isPackaged }),
    'library:snapshot': () => library.snapshot(),
    'library:refresh': () => scan(),
    'asset:get': (id) => library.detail(id),
    'asset:rename': (id, n) => library.renameAsset(id, n),
    'asset:move': (ids, lib, f) => library.moveAssets(ids, lib, f),
    'asset:delete': (ids) => library.deleteAssets(ids),
    'asset:tags': (id, t) => library.setTags(id, t),
    'asset:role': (id, rel, r) => library.setRole(id, rel, r),
    'asset:addFiles': (id, p) => library.addFiles(id, p),
    'asset:deleteFile': (id, rel) => library.deleteFile(id, rel),
    'asset:create': (l, f, n, files) => library.createAsset(l, f, n, files),
    'asset:import': (l, f, p) => library.importPaths(l, f, p),
    'asset:export': async (id, dest) => (await library.exportAsset(id, dest)).folder,
    'note:add': (id, t) => library.addNote(id, t),
    'note:edit': (id, n, t) => library.editNote(id, n, t),
    'note:delete': (id, n) => library.deleteNote(id, n),
    'folder:create': (l, p, n) => library.createFolder(l, p, n),
    'folder:rename': (l, f, n) => library.renameFolder(l, f, n),
    'folder:move': (l, f, p) => library.moveFolder(l, f, p),
    'folder:delete': (l, f) => library.deleteFolder(l, f),
    'drop:resolve': (p) => library.resolveDrop(p),
    'trash:list': () => library.listTrash(),
    'trash:restore': (l, id) => library.restoreTrash(l, id),
    'trash:purge': (l, id) => library.purgeTrash(l, id),
    'shell:reveal': (l, rel) => { if (rel === '') void shell.openPath(library.root(l)); else shell.showItemInFolder(library.abs(l, rel)); },
    'shell:open': async (l, rel) => {
      const ext = path.extname(rel).slice(1).toLowerCase();
      if (!IMAGE_EXTS.has(ext) && !MODEL_EXTS.has(ext) && !SUBSTANCE_EXTS.has(ext)) throw new UserError('This type of file can\'t be opened from here.');
      const err = await shell.openPath(library.abs(l, rel));
      if (err) throw new UserError(err);
    },
    'clipboard:write': (t) => clipboard.writeText(String(t)),
    'update:get': () => updater.state,
    'update:check': () => updater.check(),
    'update:install': () => updater.install(),
    'mcp:info': mcpInfo,
    'mcp:connectDesktop': () => connectDesktop(desktopEntry()),
  };
  ipcMain.handle('api', async (e, channel: string, args: unknown[]) => {
    if (e.sender !== win?.webContents || !Object.hasOwn(api, channel)) return { error: 'Not allowed' };
    try { return { value: await (api[channel as keyof Api] as (...a: unknown[]) => unknown)(...args) }; } catch (err) { return { error: friendly(err) }; }
  });

  const dragIcon = nativeImage.createFromPath(ICON).resize({ width: 48 });
  ipcMain.on('drag:start', (e, what: { ids?: string[]; lib?: string; rel?: string }) => {
    if (e.sender !== win?.webContents) return;
    const files: string[] = [];
    try {
      if (what.lib && what.rel) files.push(library.abs(what.lib, what.rel));
      for (const id of what.ids ?? []) {
        const a = library.detailNow(id);
        // DCC tools want the model file itself; for materials they want every map.
        const use = a.type === 'model' ? a.files.filter((f) => f.role === 'model').slice(0, 1) : a.files.filter((f) => f.role !== 'support' && f.role !== 'preview');
        files.push(...(use.length ? use : a.files).map((f) => library.abs(a.lib, f.rel)));
      }
      if (files.length) e.sender.startDrag({ file: files[0], files, icon: dragIcon });
    } catch { /* asset disappeared while the drag began */ }
  });

  if (settings.value.libraries.length) { await library.setLibraries(settings.value.libraries); scan(); }
  if (settings.value.mcpEnabled) await mcp.start(settings.value.mcpPort).catch((e) => { mcp.error = friendly(e); });
  await win.loadURL('tl://app/index.html');
  void updater.check();
  void images.prune();
}

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', wasm: 'application/wasm', woff2: 'font/woff2', svg: 'image/svg+xml', json: 'application/json',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif',
};
const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' tl: blob: data:; connect-src 'self' tl: blob: data:; object-src 'none'; frame-src 'none'; base-uri 'none'";

async function serve(req: Request, library: LibraryService, images: Images): Promise<Response> {
  const headers = { 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff' };
  try {
    const url = new URL(req.url);
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const send = (buf: Buffer, type: string) => new Response(new Uint8Array(buf), { headers: { ...headers, 'content-type': type, 'cache-control': 'max-age=31536000, immutable' } });
    if (url.host === 'app') {
      const file = path.join(RENDERER, ...parts);
      if (!file.startsWith(RENDERER + path.sep)) return new Response(null, { status: 403 });
      return new Response(new Uint8Array(await fs.readFile(file)), { headers: { ...headers, 'content-type': MIME[path.extname(file).slice(1)] ?? 'application/octet-stream', 'content-security-policy': CSP } });
    }
    if (url.host === 'thumb') {
      try { return send(await images.thumb(parts[0], req.signal), 'image/webp'); } catch (e) {
        // Joined a request that somebody else cancelled: we still want it.
        if ((e as Error).message !== 'aborted' || req.signal.aborted) throw e;
        return send(await images.thumb(parts[0], req.signal), 'image/webp');
      }
    }
    if (url.host === 'lib') {
      const [lib, ...rest] = parts;
      const rel = rest.join('/');
      const size = Number(url.searchParams.get('s'));
      if (size) return send(await images.image(lib, rel, Math.min(8192, Math.max(16, size))), 'image/png');
      const abs = library.abs(lib, rel);
      const st = await fs.stat(abs);
      return new Response(Readable.toWeb(createReadStream(abs)) as ReadableStream, { headers: { ...headers, 'content-length': String(st.size), 'content-type': MIME[path.extname(abs).slice(1).toLowerCase()] ?? 'application/octet-stream' } });
    }
  } catch { /* 404 below */ }
  return new Response(null, { status: 404, headers });
}

/** Adds this app to Claude Desktop's config, leaving everything else in there untouched. */
async function connectDesktop(entry: object): Promise<string> {
  const dirs = [path.join(app.getPath('appData'), 'Claude')];
  // The Microsoft Store build of Claude keeps its settings in a private folder.
  const packages = path.join(process.env.LOCALAPPDATA ?? '', 'Packages');
  for (const p of await fs.readdir(packages).catch(() => [] as string[])) if (/^claude_/i.test(p)) dirs.push(path.join(packages, p, 'LocalCache', 'Roaming', 'Claude'));
  const found = (await Promise.all(dirs.map(async (d) => ((await exists(d)) ? d : null)))).filter((d) => d !== null);
  if (!found.length) throw new UserError('Claude Desktop was not found on this computer. Install it and start it once, then try again.');
  for (const dir of found) {
    const file = path.join(dir, 'claude_desktop_config.json');
    let cfg: { mcpServers?: Record<string, unknown> } = {};
    if (await exists(file)) {
      const text = await fs.readFile(file, 'utf8');
      try { cfg = text.trim() ? JSON.parse(text.replace(/^\uFEFF/, '')) : {}; } catch { throw new UserError(`${file} is not valid JSON, so it was left unchanged. Add the configuration by hand.`); }
      await fs.copyFile(file, `${file}.bak`);
    }
    cfg.mcpServers = { ...cfg.mcpServers, 'texture-library': entry };
    await writeAtomic(file, JSON.stringify(cfg, null, 2));
  }
  return 'Added to Claude Desktop. Quit Claude completely (also from the system tray) and start it again.';
}
