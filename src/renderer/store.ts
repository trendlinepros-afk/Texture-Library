import { create } from 'zustand';
import type { Api, AssetLite, BatchResult, Events, LibKind, LibraryState, NewAssetFile, Settings, UpdateState } from '../shared/types';

interface Bridge {
  invoke<K extends keyof Api>(c: K, ...a: Parameters<Api[K]>): Promise<Awaited<ReturnType<Api[K]>>>;
  on<K extends keyof Events>(e: K, cb: (p: Events[K]) => void): () => void;
  pathForFile(f: File): string;
  startDrag(what: { ids?: string[]; lib?: string; rel?: string }): void;
}
export const tl = (window as unknown as { tl: Bridge }).tl;

export type Section = 'textures' | 'models' | 'trash';
export type Sort = 'modified' | 'name' | 'size' | 'type';
export interface Place { lib: string; folder: string }

export type Dialog =
  | { type: 'settings' } | { type: 'create' }
  | { type: 'prompt'; title: string; label: string; value: string; action: string; submit: (v: string) => Promise<unknown> }
  | { type: 'confirm'; title: string; text: string; action: string; submit: () => Promise<unknown> }
  | { type: 'moveTo'; title: string; lib: string; exclude?: string; submit: (folder: string) => Promise<unknown> }
  | { type: 'newAsset'; place: Place; kind: LibKind; files: NewAssetFile[] }
  | { type: 'viewer'; id: string };

export interface MenuItem { label: string; run?: () => void; danger?: boolean; separator?: boolean; hint?: string }
export interface Toast { id: number; text: string; error?: boolean }

interface State {
  ready: boolean;
  settings: Settings | null;
  libraries: LibraryState[];
  assets: AssetLite[];
  section: Section;
  /** null = everything in this section */
  place: Place | null;
  query: string;
  folderQuery: string;
  types: string[];
  exts: string[];
  tag: string | null;
  sort: Sort;
  desc: boolean;
  card: number;
  selected: string[];
  anchor: string | null;
  dialog: Dialog | null;
  menu: { x: number; y: number; items: MenuItem[] } | null;
  toasts: Toast[];
  update: UpdateState;
}

export const useStore = create<State>(() => ({
  ready: false, settings: null, libraries: [], assets: [], section: 'textures', place: null, query: '', folderQuery: '', types: [], exts: [], tag: null,
  sort: 'modified', desc: true, card: Number(localStorage.getItem('card')) || 206, selected: [], anchor: null, dialog: null, menu: null, toasts: [], update: { status: 'idle' },
}));
export const set = useStore.setState;
export const get = useStore.getState;

let toastId = 0;
export function toast(text: string, error = false) {
  const id = ++toastId;
  set((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, error }] }));
  setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), error ? 9000 : 3500);
}
export const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** Runs something and tells the user if it went wrong. */
export async function attempt<T>(p: Promise<T>, done?: string): Promise<T | undefined> {
  try { const r = await p; if (done) toast(done); return r; } catch (e) { toast(msg(e), true); return undefined; }
}
export function report(r: BatchResult | undefined, verb: string, noun = 'item') {
  if (!r) return;
  if (r.ok.length) toast(`${r.ok.length} ${noun}${r.ok.length === 1 ? '' : 's'} ${verb}`);
  for (const e of r.errors.slice(0, 3)) toast(`${e.name}: ${e.error}`, true);
  if (r.errors.length > 3) toast(`...and ${r.errors.length - 3} more could not be processed.`, true);
}

export async function loadSnapshot() {
  const { libraries, assets } = await tl.invoke('library:snapshot');
  set((s) => {
    const ids = new Set(assets.map((a) => a.id));
    const lib = s.place && libraries.find((l) => l.id === s.place!.lib);
    // The open folder may have been removed or renamed on another computer.
    const place = s.place && lib && (s.place.folder === '' || lib.folders.includes(s.place.folder)) ? s.place : null;
    return { libraries, assets, place, selected: s.selected.filter((i) => ids.has(i)) };
  });
}

export async function init() {
  let timer = 0;
  tl.on('library:changed', () => { clearTimeout(timer); timer = window.setTimeout(() => void loadSnapshot(), 40); });
  tl.on('library:progress', (p) => set((s) => ({ libraries: s.libraries.map((l) => (l.id === p.lib ? { ...l, scanning: p.scanning, scanned: p.scanned } : l)) })));
  tl.on('update:state', (update) => set({ update }));
  tl.on('settings:changed', (settings) => set({ settings }));
  const [settings, update] = await Promise.all([tl.invoke('settings:get'), tl.invoke('update:get')]);
  await loadSnapshot();
  set({ settings, update, ready: true });
}

const within = (a: AssetLite, p: Place) => a.lib === p.lib && (p.folder === '' || a.folder === p.folder || a.folder.startsWith(`${p.folder}/`));
const norm = (s: string) => s.toLowerCase().replace(/[_-]+/g, ' ');
const hay = new WeakMap<AssetLite, string>();
function hit(a: AssetLite, words: string[]) {
  let h = hay.get(a);
  if (h === undefined) { h = norm(`${a.name} ${a.folder} ${a.tags.join(' ')} ${a.exts.join(' ')}`); hay.set(a, h); }
  return words.every((w) => h.includes(w));
}

/** What the grid shows. The top search looks through the whole section, the folder search only through the open folder. */
export function visible(s: State): AssetLite[] {
  const q = norm(s.query).split(/\s+/).filter(Boolean), fq = norm(s.folderQuery).split(/\s+/).filter(Boolean);
  const list = s.assets.filter((a) => a.kind === s.section && (q.length > 0 || !s.place || within(a, s.place)) && hit(a, q) && hit(a, fq) &&
    (!s.types.length || s.types.includes(a.type)) && (!s.exts.length || a.exts.some((e) => s.exts.includes(e))) && (!s.tag || a.tags.includes(s.tag)));
  const by: Record<Sort, (a: AssetLite, b: AssetLite) => number> = {
    name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }), modified: (a, b) => a.modified - b.modified,
    size: (a, b) => a.size - b.size, type: (a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name),
  };
  list.sort(by[s.sort]);
  return s.desc ? list.reverse() : list;
}

/** Where new files go: the open folder, or the root of the first library in this section. */
export function currentPlace(): Place | null {
  const s = get();
  if (s.place) return s.place;
  const l = s.libraries.find((x) => x.kind === s.section);
  return l ? { lib: l.id, folder: '' } : null;
}
export const kindOf = (lib: string): LibKind => get().libraries.find((l) => l.id === lib)?.kind ?? 'textures';

// ------------------------------------------------------------------ actions shared by menus, keys and buttons

export const ask = (d: Dialog) => set({ dialog: d, menu: null });

export function renameAsset(id: string) {
  const a = get().assets.find((x) => x.id === id);
  if (!a) return;
  ask({ type: 'prompt', title: 'Rename asset', label: 'Name', value: a.name, action: 'Rename', submit: async (v) => { const next = await tl.invoke('asset:rename', id, v); await loadSnapshot(); set({ selected: [next] }); } });
}
export function deleteAssets(ids: string[]) {
  if (!ids.length) return;
  const one = ids.length === 1 && get().assets.find((a) => a.id === ids[0])?.name;
  ask({ type: 'confirm', title: one ? `Delete "${one}"?` : `Delete ${ids.length} assets?`, text: 'The files are removed from the shared folder for everyone. You can bring them back from the Trash until it is emptied.', action: 'Delete', submit: async () => report(await tl.invoke('asset:delete', ids), 'moved to trash', 'asset') });
}
export async function moveAssets(ids: string[], to: Place) {
  const r = await attempt(tl.invoke('asset:move', ids, to.lib, to.folder));
  report(r, 'moved', 'asset');
  if (r) { await loadSnapshot(); set({ selected: r.ok }); }
}
export function moveAssetsTo(ids: string[]) {
  const libs = new Set(get().assets.filter((a) => ids.includes(a.id)).map((a) => a.lib));
  if (libs.size !== 1) { toast('Select assets from one library at a time.', true); return; }
  const lib = [...libs][0];
  ask({ type: 'moveTo', title: ids.length === 1 ? 'Move asset to' : `Move ${ids.length} assets to`, lib, submit: (folder) => moveAssets(ids, { lib, folder }) });
}
export async function exportAssets(ids: string[]) {
  const dest = await attempt(tl.invoke('dialog:folder', 'Copy to which folder?'));
  if (!dest) return;
  let n = 0;
  for (const id of ids) if (await attempt(tl.invoke('asset:export', id, dest))) n++;
  if (n) toast(`${n} asset${n === 1 ? '' : 's'} copied to ${dest}`);
}
export function newFolder(p: Place) {
  ask({ type: 'prompt', title: p.folder ? `New folder in "${p.folder}"` : 'New folder', label: 'Folder name', value: '', action: 'Create', submit: async (v) => { const f = await tl.invoke('folder:create', p.lib, p.folder, v); await loadSnapshot(); set({ place: { lib: p.lib, folder: f }, query: '' }); } });
}
export function renameFolder(p: Place) {
  ask({ type: 'prompt', title: 'Rename folder', label: 'Folder name', value: p.folder.split('/').pop()!, action: 'Rename', submit: async (v) => { const f = await tl.invoke('folder:rename', p.lib, p.folder, v); await followFolder(p, f); } });
}
async function followFolder(from: Place, to: string) {
  const open = get().place;
  await loadSnapshot();
  if (open?.lib === from.lib && (open.folder === from.folder || open.folder.startsWith(`${from.folder}/`))) set({ place: { lib: from.lib, folder: to + open.folder.slice(from.folder.length) } });
}
export async function moveFolder(p: Place, parent: string) {
  const f = await attempt(tl.invoke('folder:move', p.lib, p.folder, parent), 'Folder moved');
  if (f !== undefined) await followFolder(p, f);
}
export function moveFolderTo(p: Place) { ask({ type: 'moveTo', title: `Move "${p.folder.split('/').pop()}" to`, lib: p.lib, exclude: p.folder, submit: (f) => moveFolder(p, f) }); }
export function deleteFolder(p: Place) {
  const n = get().assets.filter((a) => within(a, p)).length;
  ask({ type: 'confirm', title: `Delete folder "${p.folder.split('/').pop()}"?`, text: `The folder ${n ? `and the ${n} asset${n === 1 ? '' : 's'} inside ` : ''}will be removed from the shared folder for everyone. You can bring it back from the Trash until it is emptied.`, action: 'Delete', submit: () => tl.invoke('folder:delete', p.lib, p.folder) });
}
export async function importInto(p: Place, paths: string[]) { report(await attempt(tl.invoke('asset:import', p.lib, p.folder, paths)), 'imported'); }
/** `importOnly`: the grid shows assets from many folders, so letting go of one there must not move it. */
export async function dropFiles(p: Place, files: FileList, importOnly = false) {
  const paths = [...files].map((f) => tl.pathForFile(f)).filter(Boolean);
  if (!paths.length) return;
  const r = await attempt(tl.invoke('drop:resolve', paths));
  if (r?.assetIds.length && !importOnly) {
    // Dropping back where it came from is just a cancelled drag.
    const ids = r.assetIds.filter((i) => { const a = get().assets.find((x) => x.id === i); return a && (a.lib !== p.lib || a.folder !== p.folder); });
    if (ids.length) await moveAssets(ids, p);
  }
  if (r?.external.length) await importInto(p, r.external);
}
