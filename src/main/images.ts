import { type BrowserWindow, app, ipcMain, utilityProcess, type UtilityProcess } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { GPU_ONLY, VIEWABLE_MODELS, type RenderFile, type RenderJob, type RenderResult } from '../shared/render';
import { META_DIR, sha } from './identify';
import type { AssetDetail, AssetFile } from '../shared/types';
import type { LibraryService } from './library';
import { blendThumbnail } from './blend';
import { limiter, writeAtomic } from './fsutil';

type Pending = { resolve: (b: Buffer) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };
type NoId<T> = T extends unknown ? Omit<T, 'id'> : never;
const ORDER = ['basecolor', 'image', 'environment'];

/** Newest request first: what the user is looking at now beats what they scrolled past. */
class Stack {
  private active = 0;
  private jobs: { run: () => Promise<void>; signal?: AbortSignal; skip: () => void }[] = [];
  constructor(private max: number) {}
  add<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.jobs.push({ run: () => fn().then(resolve, reject), signal, skip: () => reject(new Error('aborted')) });
      this.next();
    });
  }
  private next() {
    while (this.active < this.max) {
      const j = this.jobs.pop();
      if (!j) return;
      if (j.signal?.aborted) { j.skip(); continue; }
      this.active++;
      void j.run().finally(() => { this.active--; this.next(); });
    }
  }
}

export const fileUrl = (lib: string, rel: string) => `tl://lib/${lib}/${rel.split('/').map(encodeURIComponent).join('/')}`;

export class Images {
  private workers: { proc: UtilityProcess; pending: Map<number, Pending> }[] = [];
  private seq = 0;
  private win?: BrowserWindow;
  private winReady?: Promise<void>;
  private renders = new Map<number, Pending>();
  private thumbStack = new Stack(4);
  private renderLimit = limiter(1);
  private running = new Map<string, Promise<Buffer>>();
  private failed = new Map<string, string>();
  private dir = path.join(app.getPath('userData'), 'cache');

  constructor(private library: LibraryService, private createRenderWindow: () => BrowserWindow) {
    ipcMain.on('render:done', (e, r: RenderResult) => {
      if (e.sender !== this.win?.webContents) return;
      const p = this.renders.get(r.id);
      if (!p) return;
      this.renders.delete(r.id);
      clearTimeout(p.timer);
      if (r.ok) p.resolve(Buffer.from(r.ok)); else p.reject(new Error(r.error ?? 'render failed'));
    });
  }

  // ------------------------------------------------------------ decoding

  private worker() {
    const make = () => {
      const w = { proc: utilityProcess.fork(path.join(__dirname, 'convert-worker.cjs'), [], { serviceName: 'Texture Library image decoder' }), pending: new Map<number, Pending>() };
      w.proc.on('message', (m: { id: number; ok?: Uint8Array; error?: string }) => {
        const p = w.pending.get(m.id);
        if (!p) return;
        w.pending.delete(m.id);
        clearTimeout(p.timer);
        if (m.ok) p.resolve(Buffer.from(m.ok)); else p.reject(new Error(m.error));
      });
      w.proc.on('exit', () => {
        this.workers = this.workers.filter((x) => x !== w);
        for (const p of w.pending.values()) { clearTimeout(p.timer); p.reject(new Error('The image decoder stopped.')); }
        w.pending.clear();
      });
      this.workers.push(w);
      return w;
    };
    if (this.workers.length < 2) make();
    return this.workers.reduce((a, b) => (b.pending.size < a.pending.size ? b : a));
  }

  private decode(src: { file?: string; data?: Uint8Array }, size: number, format: 'webp' | 'png'): Promise<Buffer> {
    const id = ++this.seq;
    const w = this.worker();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { w.proc.kill(); }, 180_000);
      w.pending.set(id, { resolve, reject, timer });
      w.proc.postMessage({ id, ...src, size, format });
    });
  }

  private async convert(lib: string, f: AssetFile, size: number, format: 'webp' | 'png') {
    if (!GPU_ONLY.includes(f.ext)) return this.decode({ file: this.library.abs(lib, f.rel) }, size, format);
    const png = await this.render({ type: 'compressed', files: [this.renderFile(lib, f)], size });
    return format === 'png' ? png : this.decode({ data: png }, size, format);
  }

  /** A browser-friendly version of any image file, cached on this computer. */
  async image(lib: string, rel: string, size: number): Promise<Buffer> {
    const abs = this.library.abs(lib, rel);
    const st = await fs.stat(abs);
    const key = sha(`${abs.toLowerCase()}|${st.size}|${st.mtimeMs}|${size}`);
    const file = path.join(this.dir, 'images', key.slice(0, 2), `${key}.png`);
    return this.once(`img:${key}`, async () => {
      const hit = await fs.readFile(file).catch(() => null);
      if (hit?.length) return hit;
      const ext = path.extname(rel).slice(1).toLowerCase();
      const buf = await this.convert(lib, { rel, ext, name: path.basename(rel), size: st.size, mtime: st.mtimeMs, role: 'image' }, size, 'png');
      void writeAtomic(file, buf).catch(() => {});
      return buf;
    });
  }

  private once(key: string, fn: () => Promise<Buffer>) {
    let p = this.running.get(key);
    if (!p) { p = fn().finally(() => this.running.delete(key)); this.running.set(key, p); }
    return p;
  }

  // ------------------------------------------------------------ WebGL rendering

  private async render(job: NoId<RenderJob>): Promise<Buffer> {
    return this.renderLimit(async () => {
      if (!this.win || this.win.isDestroyed()) {
        const win = this.createRenderWindow();
        this.win = win;
        this.winReady = new Promise((r) => { const on = (e: Electron.IpcMainEvent) => { if (e.sender === win.webContents) { ipcMain.off('render:ready', on); r(); } }; ipcMain.on('render:ready', on); });
        win.webContents.on('render-process-gone', () => this.resetRenderer('The 3D renderer stopped.'));
      }
      const started = await Promise.race([this.winReady!.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 30_000).unref())]);
      if (!started || !this.win) { this.resetRenderer('stopped'); throw new Error('The 3D renderer did not start.'); }
      const id = ++this.seq;
      return new Promise<Buffer>((resolve, reject) => {
        const timer = setTimeout(() => this.resetRenderer('Rendering took too long.'), 120_000);
        this.renders.set(id, { resolve, reject, timer });
        this.win!.webContents.send('render:job', { ...job, id });
      });
    });
  }

  private resetRenderer(reason: string) {
    for (const p of this.renders.values()) { clearTimeout(p.timer); p.reject(new Error(reason)); }
    this.renders.clear();
    this.win?.destroy();
    this.win = undefined;
  }

  private renderFile = (lib: string, f: AssetFile): RenderFile => ({ url: fileUrl(lib, f.rel), name: f.name, ext: f.ext, role: f.role });

  // ------------------------------------------------------------ thumbnails

  async thumb(id: string, signal?: AbortSignal): Promise<Buffer> {
    const a = this.library.detailNow(id);
    const bad = this.failed.get(a.sig);
    if (bad) throw new Error(bad);
    const part = path.join('thumbs', a.sig.slice(0, 2), `${a.sig}.webp`);
    const local = path.join(this.dir, part);
    const hit = await fs.readFile(local).catch(() => null);
    if (hit?.length) return hit;
    return this.once(a.sig, () => this.thumbStack.add(async () => {
      // Another computer may already have done the work.
      const shared = path.join(this.library.root(a.lib), META_DIR, part);
      let buf: Buffer | null = await fs.readFile(shared).catch(() => null);
      if (!buf?.length) {
        try { buf = await this.make(a); } catch (e) {
          const msg = (e as Error).message;
          // Only remember failures of the file itself; a dropped network connection may recover.
          if (await fs.access(this.library.abs(a.lib, a.files[0].rel)).then(() => true, () => false)) this.failed.set(a.sig, msg);
          throw e;
        }
        void writeAtomic(shared, buf).catch(() => {}); // Fine on read-only shares: each computer then keeps its own.
      }
      await writeAtomic(local, buf!).catch(() => {});
      return buf!;
    }, signal));
  }

  retryFailed() { this.failed.clear(); }

  private async make(a: AssetDetail): Promise<Buffer> {
    const preview = a.files.filter((f) => f.role === 'preview').sort((x, y) => y.size - x.size)[0];
    if (preview) { try { return await this.convert(a.lib, preview, 512, 'webp'); } catch { /* fall through to a rendered one */ } }
    if (a.type === 'model' || a.type === 'substance') {
      const models = a.files.filter((f) => f.role === 'model');
      const pick = VIEWABLE_MODELS.map((e) => models.find((f) => f.ext === e)).find(Boolean);
      const blend = models.find((f) => f.ext === 'blend');
      if (pick) {
        const files = [pick, ...a.files.filter((f) => f !== pick)].map((f) => this.renderFile(a.lib, f));
        try { return await this.decode({ data: await this.render({ type: 'model', files, size: 512 }) }, 512, 'webp'); } catch (e) { if (!blend) throw e; }
      }
      const t = blend && (await blendThumbnail(this.library.abs(a.lib, blend.rel)));
      if (!t) throw new Error('No preview for this format');
      return this.decode({ data: rgbaToTiff(t) }, 512, 'webp');
    }
    if (a.type === 'pbr') {
      const files = a.files.filter((f) => f.role !== 'support' && f.role !== 'preview').map((f) => this.renderFile(a.lib, f));
      try { return await this.decode({ data: await this.render({ type: 'sphere', files, size: 512 }) }, 512, 'webp'); } catch { /* show the flat map instead */ }
    }
    const imgs = a.files.filter((f) => f.role !== 'support');
    const rank = (f: AssetFile) => { const i = ORDER.indexOf(f.role); return (i < 0 ? 9 : i) * 1000 + (parseInt(f.res ?? '0') || 0); };
    let last: unknown = new Error('No image');
    for (const f of imgs.sort((x, y) => rank(x) - rank(y))) {
      try { return await this.convert(a.lib, f, 512, 'webp'); } catch (e) { last = e; }
    }
    throw last;
  }

  /** Keeps the local image cache from growing forever. Thumbnails are tiny and are kept. */
  async prune(maxBytes = 2 * 1024 ** 3) {
    const dir = path.join(this.dir, 'images');
    const files: { p: string; size: number; t: number }[] = [];
    for (const d of await fs.readdir(dir).catch(() => [] as string[])) for (const f of await fs.readdir(path.join(dir, d)).catch(() => [] as string[])) {
      const p = path.join(dir, d, f);
      const s = await fs.stat(p).catch(() => null);
      if (s) files.push({ p, size: s.size, t: s.mtimeMs });
    }
    let total = files.reduce((s, f) => s + f.size, 0);
    for (const f of files.sort((x, y) => x.t - y.t)) { if (total <= maxBytes) break; await fs.rm(f.p, { force: true }).catch(() => {}); total -= f.size; }
  }

  dispose() { for (const w of this.workers) w.proc.kill(); this.win?.destroy(); }
}

/** sharp needs a container format when data crosses the process boundary: an uncompressed 32 bit TIFF is the simplest. */
function rgbaToTiff({ width, height, data }: { width: number; height: number; data: Buffer }): Buffer {
  const tags: [number, number, number, number][] = [[256, 4, 1, width], [257, 4, 1, height], [258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, 2], [273, 4, 1, 8], [277, 3, 1, 4], [278, 4, 1, height], [279, 4, 1, data.length], [338, 3, 1, 2]];
  tags[2] = [258, 3, 4, 8 + data.length];
  const ifdAt = 8 + data.length + 8;
  const out = Buffer.alloc(ifdAt + 2 + tags.length * 12 + 4);
  out.write('II*\0', 0, 'latin1'); out.writeUInt32LE(ifdAt, 4);
  data.copy(out, 8);
  for (let i = 0; i < 4; i++) out.writeUInt16LE(8, 8 + data.length + i * 2);
  out.writeUInt16LE(tags.length, ifdAt);
  tags.forEach(([t, ty, n, v], i) => { const p = ifdAt + 2 + i * 12; out.writeUInt16LE(t, p); out.writeUInt16LE(ty, p + 2); out.writeUInt32LE(n, p + 4); if (ty === 3 && n === 1) out.writeUInt16LE(v, p + 8); else out.writeUInt32LE(v, p + 8); });
  return out;
}
