import { describe, expect, it } from 'vitest';
import { type Tree, analyzeStem, identify, stemOf } from '../src/main/identify';
import type { LibKind } from '../src/shared/types';

function tree(paths: string[]): Tree {
  const t: Tree = new Map([['', { files: [], dirs: [] }]]);
  for (const p of paths) {
    const parts = p.split('/');
    const file = parts.pop()!;
    let cur = '';
    for (const d of parts) {
      const next = cur ? `${cur}/${d}` : d;
      if (!t.has(next)) { t.set(next, { files: [], dirs: [] }); t.get(cur)!.dirs.push(d); }
      cur = next;
    }
    if (file) t.get(cur)!.files.push({ name: file, size: 1, mtime: 1 });
  }
  return t;
}
const run = (paths: string[], kind: LibKind = 'textures', categories: string[] = []) =>
  identify('lib', kind, tree(paths), { categories: new Set(categories), assetFolders: new Set() });
const role = (n: string) => { const s = analyzeStem(stemOf(n)); return [s.key, s.role, s.res]; };

describe('file names from common sites', () => {
  it.each([
    ['Bricks001_2K-JPG_Color.jpg', 'bricks001', 'basecolor', '2K'],
    ['Bricks001_2K-JPG_NormalGL.jpg', 'bricks001', 'normal', '2K'],
    ['Bricks001_2K-JPG_AmbientOcclusion.jpg', 'bricks001', 'ao', '2K'],
    ['brick_wall_001_diff_4k.jpg', 'brick wall 001', 'basecolor', '4K'],
    ['brick_wall_001_nor_gl_4k.exr', 'brick wall 001', 'normal', '4K'],
    ['rough_wood_arm_1k.jpg', 'rough wood', 'arm', '1K'],
    ['BricksWhite001_COL_VAR1_2K_METALNESS.png', 'brickswhite001', 'basecolor', '2K'],
    ['BricksWhite001_METALNESS_2K_METALNESS.png', 'brickswhite001', 'metalness', '2K'],
    ['Oak Floor_2K_Base_Color.png', 'oak floor', 'basecolor', '2K'],
    ['tcfgdjp_4K_Normal_LOD0.jpg', 'tcfgdjp', 'normal', '4K'],
    ['Marble_BaseColor.1001.exr', 'marble', 'basecolor', undefined],
    ['BrickAlbedo.png', 'brick', 'basecolor', undefined],
    ['wall_4096x4096_Roughness.png', 'wall', 'roughness', '4K'],
  ])('%s', (n, key, r, res) => expect(role(n)).toEqual([key, r, res]));
});

describe('grouping', () => {
  it('hides per-asset folders and shows the set in its category', () => {
    const { assets, folders } = run(['Bricks/Bricks001_2K/Bricks001_2K_Color.jpg', 'Bricks/Bricks001_2K/Bricks001_2K_NormalGL.jpg', 'Bricks/Bricks001_2K/Bricks001.png']);
    expect(folders).toEqual(['Bricks']);
    expect(assets).toHaveLength(1);
    expect(assets[0]).toMatchObject({ name: 'Bricks001', type: 'pbr', folder: 'Bricks', ownFolder: true });
    expect(assets[0].files.find((f) => f.name === 'Bricks001.png')!.role).toBe('preview');
  });
  it('splits several sets in one folder', () => {
    const { assets } = run(['Mix/a_wood_diff.png', 'Mix/a_wood_rough.png', 'Mix/b_stone_diff.png', 'Mix/b_stone_nor.png', 'Mix/plain.png']);
    expect(assets.map((a) => [a.name, a.type]).sort()).toEqual([['a_wood', 'pbr'], ['b_stone', 'pbr'], ['plain', 'texture']]);
    expect(assets.every((a) => !a.ownFolder)).toBe(true);
  });
  it('keeps photos whose name ends in a map word whole', () => {
    const { assets } = run(['Photos/rusty_metal.jpg', 'Photos/painted_metal_2k.jpg', 'Photos/Metal.jpg']);
    expect(assets.map((a) => a.name).sort()).toEqual(['Metal', 'painted_metal', 'rusty_metal']);
    expect(assets.every((a) => a.type === 'texture')).toBe(true);
  });
  it('merges resolution folders', () => {
    const { assets, folders } = run(['Wood/2K/oak_diff.png', 'Wood/2K/oak_nor.png', 'Wood/4K/oak_diff.png', 'Wood/4K/oak_nor.png', 'Wood/4K/pine_diff.png']);
    expect(folders).toEqual(['Wood']);
    expect(assets.map((a) => a.name).sort()).toEqual(['oak', 'pine']);
  });
  it('handles Polyhaven downloads (blend + textures folder)', () => {
    const { assets, folders } = run(['Poly/brick_4_2k.blend/brick_4_2k.blend', 'Poly/brick_4_2k.blend/textures/brick_4_diff_2k.jpg', 'Poly/brick_4_2k.blend/textures/brick_4_nor_gl_2k.exr']);
    expect(folders).toEqual(['Poly']);
    expect(assets).toHaveLength(1);
    expect(assets[0]).toMatchObject({ name: 'brick_4', type: 'pbr' });
  });
  it('recognises HDRIs with previews', () => {
    const { assets } = run(['Skies/sunset_4k.exr', 'Skies/sunset.jpg', 'Skies/night_2k.hdr']);
    expect(assets.map((a) => [a.name, a.type])).toEqual([['sunset', 'hdri'], ['night', 'hdri']]);
  });
  it('accepts single letter suffixes only as a set', () => {
    const { assets } = run(['x/wall_d.tga', 'x/wall_n.tga', 'x/plan_b.png']);
    expect(assets.map((a) => [a.name, a.type]).sort()).toEqual([['plan_b', 'texture'], ['wall', 'pbr']]);
  });
  it('respects folders the user created, and category folders with a single set', () => {
    expect(run(['Bricks/Bricks_Color.png', 'Bricks/Bricks_Normal.png'], 'textures', ['bricks']).folders).toEqual(['Bricks']);
    expect(run(['Wood/wood_floor_diff.png', 'Wood/wood_floor_nor.png']).folders).toEqual(['Wood']);
  });
  it('generic file names use the folder name', () => {
    expect(run(['Old Wall 05/BaseColor.png', 'Old Wall 05/Normal.png']).assets[0]).toMatchObject({ name: 'Old Wall 05', type: 'pbr', folder: '' });
  });
});

describe('models', () => {
  it('takes in textures and formats', () => {
    const { assets, folders } = run(['Chairs/Linden Chair/LindenChair.fbx', 'Chairs/Linden Chair/LindenChair.obj', 'Chairs/Linden Chair/LindenChair.mtl', 'Chairs/Linden Chair/textures/wood_diff.png'], 'models');
    expect(assets).toHaveLength(1);
    expect(assets[0].files).toHaveLength(4);
    expect(folders).toContain('Chairs');
  });
  it('handles sketchfab style folders and flat folders', () => {
    expect(run(['Cars/My Car/scene.gltf', 'Cars/My Car/scene.bin', 'Cars/My Car/textures/body_baseColor.png'], 'models').assets[0]).toMatchObject({ name: 'My Car', ownFolder: true, folder: 'Cars' });
    const flat = run(['Props/lamp.fbx', 'Props/lamp_diffuse.png', 'Props/sofa.glb', 'Props/sofa.png'], 'models').assets;
    expect(flat.map((a) => [a.name, a.files.length, a.type])).toEqual([['lamp', 2, 'model'], ['sofa', 2, 'model']]);
  });
});
