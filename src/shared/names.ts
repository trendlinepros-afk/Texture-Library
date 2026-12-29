/** Works out what a texture file is from its name alone. */
import type { MapRole } from './types';

const ROLE_WORDS: Record<MapRole, string[]> = {
  basecolor: ['basecolor', 'basecolour', 'base color', 'base colour', 'base col', 'albedo', 'alb', 'diffuse', 'diff', 'dif', 'col', 'color', 'colour', 'base', 'albedotransparency', 'diffusecolor', 'diffuse color'],
  normal: ['normal', 'normals', 'norm', 'nrm', 'nor', 'nml', 'nrml', 'nrm16', 'normalgl', 'normaldx', 'normalogl', 'normalopengl', 'normaldirectx', 'normal gl', 'normal dx', 'normal ogl', 'normal opengl', 'normal directx', 'nor gl', 'nor dx', 'norm gl', 'norm dx', 'nrm gl', 'nrm dx', 'normal map', 'normalmap', 'ddna'],
  roughness: ['roughness', 'rough', 'rgh', 'rough map'],
  metalness: ['metalness', 'metallic', 'metal', 'met', 'mtl', 'metallness', 'mtlns', 'metalic'],
  ao: ['ao', 'ambientocclusion', 'ambient occlusion', 'occlusion', 'occ', 'ambientocc', 'mixed ao'],
  height: ['height', 'displacement', 'disp', 'dis', 'heightmap', 'height map', 'disp16', 'parallax', 'depth'],
  bump: ['bump', 'bumpmap', 'bump16', 'bmp'],
  opacity: ['opacity', 'alpha', 'alphamasked', 'transparency', 'mask', 'cutout', 'opac'],
  emissive: ['emissive', 'emission', 'emit', 'emis', 'emiss', 'selfillum'],
  specular: ['specular', 'spec', 'refl', 'reflection', 'reflectivity', 'specularlevel', 'spec ior'],
  gloss: ['gloss', 'glossiness', 'glossy', 'smoothness'],
  arm: ['arm', 'orm', 'rma', 'mra', 'occlusionroughnessmetallic', 'metallicroughness', 'metallicsmoothness', 'maskmap'],
  translucency: ['translucency', 'translucent', 'transmission', 'sss', 'scattering', 'subsurface'],
  sheen: ['sheen', 'fuzz'],
  clearcoat: ['clearcoat', 'coat'],
  anisotropy: ['anisotropy', 'aniso', 'anisotropic'],
  id: ['id', 'idmap', 'colorid', 'matid', 'idmask'],
  curvature: ['curvature', 'curv', 'cavity'],
  thickness: ['thickness'],
};
const ROLE_LOOKUP = new Map<string, MapRole>();
for (const [role, words] of Object.entries(ROLE_WORDS)) for (const w of words) ROLE_LOOKUP.set(w, role as MapRole);

/** Words that are just as likely to describe the material ("rusty metal.jpg") when there is no sibling map. */
const WEAK = new Set(['metal', 'metallic', 'met', 'rough', 'gloss', 'glossy', 'col', 'color', 'colour', 'base', 'dis', 'depth', 'mask', 'id', 'bump', 'coat', 'fuzz', 'reflection', 'translucent', 'subsurface', 'cavity', 'thickness', 'alpha', 'arm', 'spec', 'specular', 'transparency', 'height', 'emission', 'scattering', 'parallax', 'cutout', 'occlusion', 'reflectivity']);
export const LETTERS: Record<string, MapRole> = { d: 'basecolor', c: 'basecolor', b: 'basecolor', n: 'normal', r: 'roughness', m: 'metalness', h: 'height', s: 'specular', e: 'emissive', g: 'gloss' };

export const RES = /^(\d{1,2}k|(512|1024|2048|4096|8192|16384)(x(512|1024|2048|4096|8192|16384))?(px)?)$/i;
const FORMAT = /^(png|jpe?g|exr|tiff?|tga|webp|hdr)$/i;
const VARIANT = /^(lod\d+|var\d+|(8|16|32)bits?|srgb)$/i;
const PREVIEW = /^(preview|thumb|thumbnail|render|sphere|cover)$/i;
const UDIM = /^10\d\d$/;
const CAMEL = /(?<=[a-z0-9])(BaseColou?r|Albedo|Diffuse|NormalGL|NormalDX|NormalMap|Normal|Roughness|Metalness|Metallic|AmbientOcclusion|Displacement|Height|Opacity|Emissive|Specular|Glossiness)$/;

const normalizeRes = (t: string) => {
  const m = /^(\d+)k$/i.exec(t);
  if (m) return `${m[1]}K`;
  const n = parseInt(t, 10);
  return n >= 1024 ? `${Math.round(n / 1024)}K` : `${n}px`;
};

export const normKey = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export interface Stem { base: string; key: string; role?: MapRole; weak: boolean; preview: boolean; res?: string }

export function analyzeStem(stem: string): Stem {
  const tokens = [...stem.matchAll(/[^_\-\s.+()[\]]+/g)].map((m) => ({ t: m[0].toLowerCase(), raw: m[0], start: m.index, end: m.index + m[0].length }));
  let role: MapRole | undefined, weak = false, preview = false, res: string | undefined;
  let i = tokens.length - 1;
  let end = -1;
  while (i >= 0) {
    const { t, raw, start } = tokens[i];
    if (RES.test(t)) { res ??= normalizeRes(t); i--; continue; }
    if (i > 0 && (FORMAT.test(t) || VARIANT.test(t))) { i--; continue; }
    if (!role && !preview && PREVIEW.test(t)) { preview = true; i--; continue; }
    if (UDIM.test(t) && i > 0 && (role || ROLE_LOOKUP.has(tokens[i - 1].t))) { i--; continue; }
    if (!role) {
      const pair = i > 0 ? ROLE_LOOKUP.get(`${tokens[i - 1].t} ${t}`) : undefined;
      if (pair) { role = pair; i -= 2; continue; }
      // Poliigon: Name_COL_2K_METALNESS.png - the last word is the workflow, not the map.
      if ((t === 'metalness' || t === 'specular') && i > 1 && RES.test(tokens[i - 1].t)) {
        let j = i - 2;
        while (j > 0 && VARIANT.test(tokens[j].t)) j--;
        if (ROLE_LOOKUP.has(tokens[j].t)) { i--; continue; }
      }
      const single = ROLE_LOOKUP.get(t);
      if (single) { role = single; weak = WEAK.has(t); i--; continue; }
      const camel = CAMEL.exec(raw);
      if (camel) { role = ROLE_LOOKUP.get(camel[1].toLowerCase()); if (role) { end = start + camel.index; break; } }
    }
    break;
  }
  if (end < 0) end = i >= 0 ? tokens[i].end : 0;
  let base = stem.slice(0, end);
  if (!base && !role && !preview) base = stem;
  return { base, key: normKey(base), role, weak, preview, res };
}
