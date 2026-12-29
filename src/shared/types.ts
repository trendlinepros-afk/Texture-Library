export type LibKind = 'textures' | 'models';

export interface LibraryConfig {
  id: string;
  kind: LibKind;
  path: string;
  name: string;
}

export type AssetType = 'pbr' | 'texture' | 'hdri' | 'model' | 'substance';

export const ASSET_TYPE_LABEL: Record<AssetType, string> = {
  pbr: 'PBR Material',
  texture: 'Texture',
  hdri: 'HDRI',
  model: 'Model',
  substance: 'Substance',
};

export const MAP_ROLES = [
  'basecolor', 'normal', 'roughness', 'metalness', 'ao', 'height', 'bump', 'opacity', 'emissive',
  'specular', 'gloss', 'arm', 'translucency', 'sheen', 'clearcoat', 'anisotropy', 'id', 'curvature', 'thickness',
] as const;
export type MapRole = (typeof MAP_ROLES)[number];
export type FileRole = MapRole | 'image' | 'environment' | 'model' | 'preview' | 'support';

export const ROLE_LABEL: Record<FileRole, string> = {
  basecolor: 'Base Color', normal: 'Normal', roughness: 'Roughness', metalness: 'Metalness', ao: 'Ambient Occlusion',
  height: 'Displacement', bump: 'Bump', opacity: 'Opacity', emissive: 'Emissive', specular: 'Specular', gloss: 'Gloss',
  arm: 'AO/Rough/Metal (packed)', translucency: 'Translucency', sheen: 'Sheen', clearcoat: 'Clearcoat',
  anisotropy: 'Anisotropy', id: 'ID Mask', curvature: 'Curvature', thickness: 'Thickness',
  image: 'Image', environment: 'Environment', model: 'Model', preview: 'Preview', support: 'Support file',
};

/** Suffix used when the app writes a new file for a given map. Must be recognised by identify.ts. */
export const ROLE_SUFFIX: Record<MapRole, string> = {
  basecolor: 'BaseColor', normal: 'Normal', roughness: 'Roughness', metalness: 'Metalness', ao: 'AO',
  height: 'Displacement', bump: 'Bump', opacity: 'Opacity', emissive: 'Emissive', specular: 'Specular', gloss: 'Gloss',
  arm: 'ARM', translucency: 'Translucency', sheen: 'Sheen', clearcoat: 'Clearcoat', anisotropy: 'Anisotropy',
  id: 'ID', curvature: 'Curvature', thickness: 'Thickness',
};

export interface AssetFile {
  /** Path relative to the library root, always with forward slashes. */
  rel: string;
  name: string;
  ext: string;
  size: number;
  mtime: number;
  role: FileRole;
  res?: string;
}

export interface Note {
  id: string;
  author: string;
  text: string;
  createdAt: number;
  editedAt?: number;
}

/** Compact record used for the grid, search and filters. */
export interface AssetLite {
  id: string;
  lib: string;
  kind: LibKind;
  type: AssetType;
  name: string;
  /** Category folder the asset is shown in (relative, '' = library root). */
  folder: string;
  exts: string[];
  res: string[];
  fileCount: number;
  size: number;
  modified: number;
  sig: string;
  tags: string[];
  noteCount: number;
}

export interface AssetDetail extends AssetLite {
  /** Directory on disk that holds the files. */
  home: string;
  ownFolder: boolean;
  absPath: string;
  files: AssetFile[];
  notes: Note[];
}

export interface LibraryState extends LibraryConfig {
  online: boolean;
  scanning: boolean;
  scanned: number;
  lastScan: number;
  error?: string;
  folders: string[];
}

export interface Snapshot {
  libraries: LibraryState[];
  assets: AssetLite[];
}

export interface TrashItem {
  id: string;
  lib: string;
  name: string;
  type: 'asset' | 'folder' | 'file';
  originalPath: string;
  deletedAt: number;
  deletedBy: string;
}

export type ThemeSetting = 'system' | 'light' | 'dark';

export interface Settings {
  libraries: LibraryConfig[];
  theme: ThemeSetting;
  userName: string;
  mcpEnabled: boolean;
  mcpPort: number;
}

export interface UpdateState {
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'none' | 'error' | 'dev';
  version?: string;
  percent?: number;
  message?: string;
  checkedAt?: number;
}

export interface McpInfo {
  running: boolean;
  url: string;
  token: string;
  error?: string;
  claudeDesktopConfig: string;
  claudeCodeCommand: string;
}

export interface NewAssetFile { path: string; role: MapRole | 'keep' }

export interface BatchResult {
  ok: string[];
  errors: { name: string; error: string }[];
}

/** Everything the renderer can ask the main process to do. */
export interface Api {
  'settings:get': () => Settings;
  'settings:update': (patch: Partial<Pick<Settings, 'theme' | 'userName' | 'mcpEnabled' | 'mcpPort'>>) => Settings;
  'libraries:set': (libs: { kind: LibKind; path: string }[]) => Settings;
  'dialog:folder': (title: string) => string | null;
  'dialog:files': (kind: LibKind) => string[];
  'app:info': () => { version: string; platform: string; packaged: boolean };
  'library:snapshot': () => Snapshot;
  'library:refresh': () => void;
  'asset:get': (id: string) => AssetDetail | null;
  'asset:rename': (id: string, name: string) => string;
  'asset:move': (ids: string[], lib: string, folder: string) => BatchResult;
  'asset:delete': (ids: string[]) => BatchResult;
  'asset:tags': (id: string, tags: string[]) => void;
  'asset:role': (id: string, rel: string, role: FileRole | null) => void;
  'asset:addFiles': (id: string, paths: string[]) => BatchResult;
  'asset:deleteFile': (id: string, rel: string) => void;
  'asset:create': (lib: string, folder: string, name: string, files: NewAssetFile[]) => string;
  'asset:import': (lib: string, folder: string, paths: string[]) => BatchResult;
  'asset:export': (id: string, dest: string) => string;
  'note:add': (id: string, text: string) => void;
  'note:edit': (id: string, noteId: string, text: string) => void;
  'note:delete': (id: string, noteId: string) => void;
  'folder:create': (lib: string, parent: string, name: string) => string;
  'folder:rename': (lib: string, folder: string, name: string) => string;
  'folder:move': (lib: string, folder: string, newParent: string) => string;
  'folder:delete': (lib: string, folder: string) => void;
  'drop:resolve': (paths: string[]) => { assetIds: string[]; external: string[] };
  'trash:list': () => TrashItem[];
  'trash:restore': (lib: string, id: string) => void;
  'trash:purge': (lib: string, id: string) => void;
  'shell:reveal': (lib: string, rel: string) => void;
  'shell:open': (lib: string, rel: string) => void;
  'clipboard:write': (text: string) => void;
  'update:get': () => UpdateState;
  'update:check': () => UpdateState;
  'update:install': () => void;
  'mcp:info': () => McpInfo;
  'mcp:connectDesktop': () => string;
}

export interface Events {
  'library:changed': void;
  'library:progress': { lib: string; scanned: number; scanning: boolean };
  'update:state': UpdateState;
  'settings:changed': Settings;
}
