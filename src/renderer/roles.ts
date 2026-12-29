import type { NewAssetFile } from '../shared/types';
import { analyzeStem } from '../shared/names';
/** Best guess for a file picked in "New texture"; the user can change it. */
export function analyzeRole(path: string): NewAssetFile['role'] {
  const name = path.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '');
  const s = analyzeStem(name);
  return s.role ?? (s.preview ? 'keep' : 'basecolor');
}
