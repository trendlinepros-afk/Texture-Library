/**
 * Turns a raw directory listing into assets: groups the maps of a PBR set together, works out which
 * file is which map, attaches textures to models and decides which folders are really "one asset".
 * Pure (no disk access) so it can be unit tested and re-run cheaply after every change.
 */
import { createHash } from 'node:crypto';
import type { AssetFile, AssetType, FileRole, LibKind, MapRole } from '../shared/types';
import { LETTERS, RES, type Stem, analyzeStem, normKey } from '../shared/names';

export { analyzeStem, normKey };

export interface RawFile { name: string; size: number; mtime: number }
export interface RawDir { files: RawFile[]; dirs: string[] }
export type Tree = Map<string, RawDir>;

export interface Asset {
  id: string;
  lib: string;
  kind: LibKind;
  type: AssetType;
  name: string;
  folder: string;
  home: string;
  ownFolder: boolean;
  /** 'i' for image based assets, 'm' for models: part of the identity, so a model and a texture may share a name. */
  group: 'i' | 'm';
  key: string;
  files: (AssetFile & { base: string })[];
  sig: string;
  /** Name + size fingerprint. Survives moves, used to re-attach notes to assets moved outside the app. */
  fp: string;
}

export const IMAGE_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'jpe', 'jfif', 'tif', 'tiff', 'tga', 'bmp', 'webp', 'gif', 'avif', 'svg', 'dds', 'ktx2', 'ktx', 'exr', 'hdr',
  'psd', 'psb', 'jp2', 'j2k', 'jxl', 'heic', 'heif', 'ico', 'pcx', 'iff', 'tx', 'rat', 'vtf', 'ppm', 'pgm', 'pbm', 'pic', 'dib', 'icb', 'vda',
]);
export const SUBSTANCE_EXTS = new Set(['sbsar', 'sbs', 'spsm', 'spp']);
export const MODEL_EXTS = new Set([
  'fbx', 'obj', 'gltf', 'glb', 'blend', 'max', 'ma', 'mb', 'c4d', 'stl', 'ply', 'usd', 'usda', 'usdc', 'usdz', 'dae', '3ds', 'abc',
  'skp', 'ztl', 'zpr', 'lxo', 'lwo', '3dm', 'step', 'stp', 'iges', 'igs', 'sldprt', '3mf', 'x3d', 'wrl', 'hip', 'hda', 'uasset', 'rfa',
]);
/** Files that belong next to an asset but are not one themselves. */
const SUPPORT_EXTS = new Set(['mtl', 'bin', 'mtlx', 'mat', 'tres', 'arnold', 'vrmat', 'vrmesh', 'ies', 'cube']);
/** Files that refer to textures by file name: renaming those textures would break them. */
export const REFERENCING_EXTS = new Set(['mtl', 'gltf', 'usd', 'usda', 'usdc', 'blend', 'mtlx', 'tres', 'fbx', 'max', 'ma', 'mb', 'c4d', 'sbs', 'dae']);

export const META_DIR = '.texturelibrary';
const IGNORED_DIRS = /^(\..*|\$recycle\.bin|system volume information|@eadir|#recycle|#snapshot|@recycle|__macosx|lost\+found)$/i;
const IGNORED_FILES = /^(\..*|thumbs\.db|desktop\.ini|~\$.*|.*\.(tmp|part|crdownload|blend\d+))$/i;
export const isIgnoredDir = (n: string) => IGNORED_DIRS.test(n);
export const isIgnoredFile = (n: string) => IGNORED_FILES.test(n);

export const GENERIC = /^(|scene|model|untitled|source|textures?|materials?|mesh|export|object|default|main|low|high|lowpoly|highpoly|final)$/;
const HELPER_DIR = /^(textures?|tex|maps?|source|src|previews?|thumb(nail)?s?|renders?|images?|materials?|lods?\d*|png|jpe?g|exr|tiff?|tga|fbx|obj|gltf|glb|blend(er)?|usd)$/i;

const extOf = (name: string) => { const i = name.lastIndexOf('.'); return i > 0 ? name.slice(i + 1).toLowerCase() : ''; };
export const stemOf = (name: string) => { const i = name.lastIndexOf('.'); return i > 0 ? name.slice(0, i) : name; };
export const join = (a: string, b: string) => (a ? `${a}/${b}` : b);
export const parentOf = (rel: string) => { const i = rel.lastIndexOf('/'); return i < 0 ? '' : rel.slice(0, i); };
export const baseName = (rel: string) => rel.slice(rel.lastIndexOf('/') + 1);
export const isInside = (rel: string, dir: string) => dir === '' || rel === dir || rel.startsWith(`${dir}/`);
export const sha = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 20);

interface Item extends Stem { f: AssetFile; cls: 'image' | 'model' | 'substance' | 'support' }

/** Folders the user has explicitly made (always shown as folders) or that are known to be a single asset. */
export interface FolderHints { categories: Set<string>; assetFolders: Set<string> }

export function identify(libId: string, kind: LibKind, tree: Tree, { categories, assetFolders }: FolderHints): { assets: Asset[]; folders: string[] } {
  const assets: Asset[] = [];
  const folders: string[] = [];
  const isCategory = (rel: string) => categories.has(rel.toLowerCase());
  const relevant = (d: RawDir) => d.files.some((f) => { const e = extOf(f.name); return IMAGE_EXTS.has(e) || MODEL_EXTS.has(e) || SUBSTANCE_EXTS.has(e); });

  const collect = (rel: string, out: AssetFile[]) => {
    const d = tree.get(rel);
    if (!d) return;
    for (const f of d.files) out.push({ rel: join(rel, f.name), name: f.name, ext: extOf(f.name), size: f.size, mtime: f.mtime, role: 'support' });
    for (const s of d.dirs) collect(join(rel, s), out);
  };

  const walk = (rel: string) => {
    const d = tree.get(rel);
    if (!d) return;
    const direct = relevant(d);
    const allRes = !direct && rel !== '' && d.dirs.length > 0 && d.dirs.every((s) => RES.test(s) && !isCategory(join(rel, s)));
    const files: AssetFile[] = [];
    for (const f of d.files) files.push({ rel: join(rel, f.name), name: f.name, ext: extOf(f.name), size: f.size, mtime: f.mtime, role: 'support' });
    const rest: string[] = [];
    for (const s of d.dirs) {
      const sub = join(rel, s);
      const absorb = rel !== '' && !isCategory(sub) && (allRes || (direct && (HELPER_DIR.test(s) || RES.test(s))));
      if (absorb) collect(sub, files); else rest.push(s);
    }

    const found = group(libId, kind, rel, files);
    const folderKey = normKey(baseName(rel));
    let own = false;
    if (rel !== '' && !isCategory(rel) && rest.length === 0 && found.length === 1) {
      const k = found[0].key;
      own = assetFolders.has(rel.toLowerCase()) || GENERIC.test(k) || folderKey.includes(k) || (k.includes(folderKey) && /[ \d]/.test(folderKey));
    }
    if (rel !== '' && !own) folders.push(rel);
    for (const a of found) {
      a.ownFolder = own;
      a.folder = own ? parentOf(rel) : rel;
      if (GENERIC.test(a.key) && rel !== '' && (own || a.key === '')) a.name = baseName(rel);
      assets.push(a);
    }
    for (const s of rest) walk(join(rel, s));
  };
  walk('');
  return { assets, folders };
}

function group(libId: string, kind: LibKind, home: string, files: AssetFile[]): Asset[] {
  const items: Item[] = [];
  for (const f of files) {
    const cls = IMAGE_EXTS.has(f.ext) ? 'image' : MODEL_EXTS.has(f.ext) ? 'model' : SUBSTANCE_EXTS.has(f.ext) ? 'substance' : SUPPORT_EXTS.has(f.ext) ? 'support' : null;
    if (!cls) continue;
    const stem = analyzeStem(stemOf(f.name));
    // Map words in a model's file name are part of its name ("lamp_metal.fbx").
    if (cls !== 'image' && stem.role) { stem.role = undefined; stem.base = stemOf(f.name); stem.key = normKey(stem.base); }
    items.push({ f, cls, ...stem });
  }
  const images = items.filter((i) => i.cls === 'image');

  // Single letter suffixes (_d, _n, _r) only count when the whole set is there.
  const letterSets = new Map<string, { it: Item; role: MapRole; base: string }[]>();
  for (const it of images) {
    if (it.role || it.preview) continue;
    const m = /^(.+)[_\-. ]([a-z])$/i.exec(it.base);
    const role = m && LETTERS[m[2].toLowerCase()];
    if (!m || !role) continue;
    const k = normKey(m[1]);
    letterSets.set(k, [...(letterSets.get(k) ?? []), { it, role, base: m[1] }]);
  }
  for (const [key, set] of letterSets) {
    const roles = new Set(set.map((s) => s.role));
    if (roles.size < 2 || !roles.has('normal')) continue;
    for (const s of set) Object.assign(s.it, { role: s.role, base: s.base, key });
  }

  const by = (list: Item[]) => {
    const m = new Map<string, Item[]>();
    for (const i of list) { const l = m.get(i.key); if (l) l.push(i); else m.set(i.key, [i]); }
    return m;
  };
  // "rusty_metal.jpg" on its own is a photo of rusty metal, not the metalness map of "rusty".
  for (const [key, list] of by(images)) {
    const roles = new Set(list.map((i) => i.role).filter(Boolean));
    const plain = list.some((i) => !i.role && !i.preview);
    const lonely = roles.size === 1 && !plain && list.every((i) => !i.role || i.weak);
    const emptyLonely = key === '' && roles.size < 2 && roles.size > 0;
    if (!lonely && !emptyLonely) continue;
    for (const i of list) {
      if (!i.role) continue;
      const stem = stemOf(i.f.name);
      const base = stem.replace(/[_\-\s.]+(\d{1,2}k|512|1024|2048|4096|8192)$/i, '');
      Object.assign(i, { role: undefined, base, key: normKey(base) });
    }
  }

  const imageGroups = by(images);
  // A lone "preview.png" illustrates whatever else is in the folder.
  const loose = imageGroups.get('');
  if (loose?.every((i) => i.preview) && imageGroups.size > 1) {
    imageGroups.delete('');
    if (imageGroups.size === 1) [...imageGroups.values()][0].push(...loose);
  }
  const modelGroups = by(items.filter((i) => i.cls === 'model'));
  const result: { group: 'i' | 'm'; key: string; items: Item[] }[] = [];
  const longest = (key: string, keys: Iterable<string>) => {
    let best: string | undefined;
    for (const k of keys) if (k && (key === k || key.startsWith(`${k} `)) && (best === undefined || k.length > best.length)) best = k;
    return best;
  };

  if (kind === 'models' && modelGroups.size === 1) {
    const [key, list] = [...modelGroups][0];
    result.push({ group: 'm', key, items: [...list, ...[...imageGroups.values()].flat()] });
  } else if (kind === 'textures' && modelGroups.size > 0 && imageGroups.size === 1) {
    const [key, list] = [...imageGroups][0];
    result.push({ group: 'i', key, items: [...list, ...[...modelGroups.values()].flat()] });
  } else {
    const models = new Map([...modelGroups].map(([k, l]) => [k, [...l]]));
    for (const [key, list] of imageGroups) {
      if (kind === 'textures' && models.has(key)) { list.push(...models.get(key)!); models.delete(key); }
      const owner = kind === 'models' ? longest(key, models.keys()) : undefined;
      if (owner !== undefined) models.get(owner)!.push(...list);
      else result.push({ group: 'i', key, items: list });
    }
    for (const [key, list] of models) result.push({ group: 'm', key, items: list });
  }
  for (const s of items.filter((i) => i.cls === 'substance')) {
    const g = result.find((r) => r.key === s.key);
    if (g) g.items.push(s); else result.push({ group: 'i', key: s.key, items: [s] });
  }
  for (const s of items.filter((i) => i.cls === 'support')) {
    const owner = result.length === 1 ? result[0] : result.find((r) => r.key === longest(s.key, result.map((x) => x.key)));
    owner?.items.push(s);
  }

  return result.map((r) => build(libId, kind, home, r.group, r.key, r.items));
}

function build(lib: string, kind: LibKind, home: string, grp: 'i' | 'm', key: string, items: Item[]): Asset {
  const imgs = items.filter((i) => i.cls === 'image');
  const hasRoles = imgs.some((i) => i.role);
  const isHdri = grp === 'i' && !hasRoles && imgs.some((i) => i.f.ext === 'hdr' || i.f.ext === 'exr');
  const hasBase = imgs.some((i) => i.role === 'basecolor');
  for (const i of items) {
    let role: FileRole;
    if (i.cls === 'model') role = grp === 'm' ? 'model' : 'support';
    else if (i.cls === 'support') role = 'support';
    else if (i.cls === 'substance') role = 'model';
    else if (i.role) role = i.role;
    else if (i.preview) role = 'preview';
    else if (grp === 'm') role = i.key === key ? 'preview' : 'image';
    else if (isHdri) role = i.f.ext === 'hdr' || i.f.ext === 'exr' ? 'environment' : 'preview';
    else if (hasRoles) role = hasBase ? 'preview' : 'basecolor';
    else role = 'image';
    i.f.role = role;
    if (i.res) i.f.res = i.res;
  }
  const mapRoles = new Set(imgs.filter((i) => i.role).map((i) => i.role));
  if (grp === 'i' && !hasBase && hasRoles && imgs.some((i) => i.f.role === 'basecolor')) mapRoles.add('basecolor');
  const type: AssetType = grp === 'm' ? 'model' : isHdri ? 'hdri' : mapRoles.size >= 2 ? 'pbr' : imgs.length === 0 ? 'substance' : 'texture';
  const primary = items.find((i) => i.f.role === 'model') ?? items.find((i) => i.f.role === 'basecolor') ?? items[0];
  const files = items.map((i) => ({ ...i.f, base: i.base })).sort((a, b) => a.name.localeCompare(b.name));
  return {
    id: assetId(lib, home, grp, key), lib, kind, type,
    name: primary.base.trim() || stemOf(primary.f.name),
    folder: home, home, ownFolder: false, group: grp, key, files,
    sig: sha(files.map((f) => `${f.name}|${f.size}|${Math.round(f.mtime)}`).sort().join('\n')),
    fp: sha(files.map((f) => `${f.name}|${f.size}`).sort().join('\n')),
  };
}

export const metaIdOf = (home: string, grp: string, key: string) => sha(`${home}|${grp}|${key}`.toLowerCase());
export const assetId = (lib: string, home: string, grp: string, key: string) => sha(`${lib}|${metaIdOf(home, grp, key)}`);
