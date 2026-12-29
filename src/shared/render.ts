/** Messages between the main process and the hidden window that renders thumbnails. */
export interface RenderFile { url: string; name: string; ext: string; role: string }
export type RenderJob =
  | { id: number; type: 'sphere'; files: RenderFile[]; size: number }
  | { id: number; type: 'model'; files: RenderFile[]; size: number }
  | { id: number; type: 'compressed'; files: RenderFile[]; size: number };
export interface RenderResult { id: number; ok?: Uint8Array; error?: string }

export const VIEWABLE_MODELS = ['fbx', 'obj', 'gltf', 'glb', 'stl', 'ply', 'dae', '3ds', '3mf', 'usdz', 'usda', 'usdc', 'usd'];
/** Loaded as they are; everything else goes through the converter. */
export const GPU_ONLY = ['dds', 'ktx2'];
