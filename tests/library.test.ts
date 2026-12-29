import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LibraryService, libraryId } from '../src/main/library';

let tmp: string, root: string, lib: string, svc: LibraryService;
const put = async (rel: string, data = rel) => { const p = path.join(root, rel); await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, data); };
const has = (rel: string) => fs.access(path.join(root, rel)).then(() => true, () => false);
const names = (s = svc) => s.snapshot().assets.map((a) => `${a.folder}|${a.name}`).sort();
const id = (name: string, s = svc) => s.snapshot().assets.find((a) => a.name === name)!.id;
const open = async (user: string) => {
  const s = new LibraryService({ dataDir: path.join(tmp, user), userName: () => user });
  await s.setLibraries([{ id: lib, kind: 'textures', path: root, name: 'Textures' }]);
  await s.scanAll();
  return s;
};

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'tl-'));
  root = path.join(tmp, 'share');
  lib = libraryId('textures', root);
  await put('Bricks/Red01/Red01_2K_Color.png'); await put('Bricks/Red01/Red01_2K_Normal.png');
  await put('Loose/oak_diff.png'); await put('Loose/oak_nor.png'); await put('Loose/pine_diff.png'); await put('Loose/pine_nor.png');
  await put('Photos/rust.jpg');
  svc = await open('PC1');
});
afterEach(async () => { await fs.rm(tmp, { recursive: true, force: true }); });

describe('library operations change the real files', () => {
  it('scans', () => expect(names()).toEqual(['Bricks|Red01', 'Loose|oak', 'Loose|pine', 'Photos|rust']));

  it('creates, renames, moves and deletes folders', async () => {
    await svc.addNote(id('oak'), 'keep me');
    await svc.createFolder(lib, '', 'Wood');
    expect(await has('Wood')).toBe(true);
    expect(await svc.moveFolder(lib, 'Loose', 'Wood')).toBe('Wood/Loose');
    expect(await svc.renameFolder(lib, 'Wood/Loose', 'Raw')).toBe('Wood/Raw');
    expect(await has('Wood/Raw/oak_diff.png')).toBe(true);
    expect((await svc.detail(id('oak')))!.notes[0].text).toBe('keep me');
    await svc.deleteFolder(lib, 'Wood');
    expect(await has('Wood')).toBe(false);
    expect(names()).toEqual(['Bricks|Red01', 'Photos|rust']);
    const [t] = await svc.listTrash();
    await svc.restoreTrash(lib, t.id);
    expect(await has('Wood/Raw/oak_diff.png')).toBe(true);
    expect((await svc.detail(id('oak')))!.notes).toHaveLength(1);
    await expect(svc.moveFolder(lib, 'Wood', 'Wood/Raw')).rejects.toThrow(/itself/);
    await expect(svc.createFolder(lib, '', 'wood/x')).rejects.toThrow();
    await expect(svc.createFolder(lib, '..', 'x')).rejects.toThrow();
  });

  it('moves flat and folder assets with their notes', async () => {
    await svc.addNote(id('oak'), 'n1'); await svc.setTags(id('Red01'), ['red', 'Red', ' ']);
    await svc.createFolder(lib, '', 'New');
    const r = await svc.moveAssets([id('oak'), id('Red01')], lib, 'New');
    expect(r.errors).toEqual([]);
    expect(await has('New/oak_nor.png')).toBe(true); expect(await has('Loose/oak_nor.png')).toBe(false);
    expect(await has('New/Red01/Red01_2K_Color.png')).toBe(true); expect(await has('Bricks/Red01')).toBe(false);
    expect((await svc.detail(id('oak')))!.notes).toHaveLength(1);
    expect(svc.detailNow(id('Red01')).tags).toEqual(['red']);
    expect(svc.snapshot().libraries[0].folders).toContain('Bricks');
  });

  it('refuses to overwrite', async () => {
    await put('Photos/oak_diff.png'); await svc.scanAll();
    const oak = svc.snapshot().assets.find((a) => a.name === 'oak' && a.folder === 'Loose')!.id;
    const r = await svc.moveAssets([oak], lib, 'Photos');
    expect(r.errors).toHaveLength(1);
    expect(await has('Loose/oak_diff.png')).toBe(true); expect(await has('Loose/oak_nor.png')).toBe(true);
  });

  it('renames files and folder together', async () => {
    await svc.addNote(id('Red01'), 'x');
    await svc.renameAsset(id('Red01'), 'Crimson Brick');
    expect(await has('Bricks/Crimson Brick/Crimson Brick_2K_Color.png')).toBe(true);
    expect((await svc.detail(id('Crimson Brick')))!.notes).toHaveLength(1);
    await svc.renameAsset(id('pine'), 'spruce');
    expect(await has('Loose/spruce_nor.png')).toBe(true);
    await expect(svc.renameAsset(id('spruce'), 'oak')).rejects.toThrow(/exists/);
    await expect(svc.renameAsset(id('spruce'), 'a:b')).rejects.toThrow();
  });

  it('does not rename textures another file refers to', async () => {
    await put('Bricks/Poly/poly.blend'); await put('Bricks/Poly/textures/poly_diff.png'); await put('Bricks/Poly/textures/poly_nor.png'); await svc.scanAll();
    await svc.renameAsset(id('poly'), 'Fancy');
    expect(await has('Bricks/Fancy/textures/poly_diff.png')).toBe(true);
    expect(names()).toContain('Bricks|Fancy');
  });

  it('deletes to the shared trash, restores and purges', async () => {
    await svc.deleteAssets([id('oak'), id('Red01')]);
    expect(await has('Loose/oak_diff.png')).toBe(false); expect(await has('Loose/pine_diff.png')).toBe(true);
    const t = await svc.listTrash();
    expect(t).toHaveLength(2);
    await svc.restoreTrash(lib, t.find((x) => x.name === 'oak')!.id);
    await svc.purgeTrash(lib, t.find((x) => x.name === 'Red01')!.id);
    expect(names()).toContain('Loose|oak'); expect(await svc.listTrash()).toEqual([]);
    await expect(svc.purgeTrash(lib, '../meta')).rejects.toThrow();
  });

  it('creates, extends, imports and exports', async () => {
    const src = path.join(tmp, 'dl'); await fs.mkdir(src);
    for (const n of ['a.png', 'b.png', 'c.jpg', 'x.txt']) await fs.writeFile(path.join(src, n), n);
    const nid = await svc.createAsset(lib, 'Bricks', 'My Wall', [{ path: path.join(src, 'a.png'), role: 'basecolor' }, { path: path.join(src, 'b.png'), role: 'normal' }]);
    expect(await has('Bricks/My Wall/My Wall_BaseColor.png')).toBe(true);
    expect(svc.detailNow(nid)).toMatchObject({ name: 'My Wall', type: 'pbr', folder: 'Bricks' });
    const imp = await svc.importPaths(lib, 'Photos', [path.join(src, 'c.jpg'), path.join(src, 'x.txt')]);
    expect(imp.ok).toEqual(['c.jpg']); expect(imp.errors).toHaveLength(1);
    const out = path.join(tmp, 'project');
    const e1 = await svc.exportAsset(nid, out, { roles: ['normal'] });
    expect(e1.files).toHaveLength(1);
    expect((await svc.exportAsset(nid, out)).folder).toMatch(/\(2\)$/);
    await svc.setRole(nid, 'Bricks/My Wall/My Wall_Normal.png', 'roughness');
    expect(svc.detailNow(nid).files.map((f) => f.role).sort()).toEqual(['basecolor', 'roughness']);
    await svc.deleteFile(nid, 'Bricks/My Wall/My Wall_Normal.png');
    expect(names()).toContain('Bricks|My Wall');
  });
});

describe('several computers', () => {
  it('share notes, and merge concurrent ones', async () => {
    const pc2 = await open('PC2');
    await Promise.all([1, 2, 3, 4].flatMap((n) => [svc.addNote(id('oak'), `a${n}`), pc2.addNote(id('oak', pc2), `b${n}`)]));
    expect((await svc.detail(id('oak')))!.notes).toHaveLength(8);
    expect((await pc2.detail(id('oak', pc2)))!.notes.map((n) => n.author)).toContain('PC1');
  });
  it('see each other\'s moves, and notes follow files moved in Explorer', async () => {
    const pc2 = await open('PC2');
    await svc.addNote(id('rust'), 'note');
    await fs.mkdir(path.join(root, 'Elsewhere'));
    await fs.rename(path.join(root, 'Photos/rust.jpg'), path.join(root, 'Elsewhere/rust.jpg'));
    const stale = await pc2.moveAssets([id('rust', pc2)], lib, 'Loose');
    expect(stale.errors[0].error).toMatch(/Refresh/);
    await pc2.scanAll();
    expect(names(pc2)).toContain('Elsewhere|rust');
    expect((await pc2.detail(id('rust', pc2)))!.notes[0].text).toBe('note');
  });
  it('keeps showing the library while the share is offline', async () => {
    await fs.rename(root, `${root}-off`);
    await svc.scanAll();
    expect(svc.snapshot().libraries[0].online).toBe(false);
    expect(names()).toHaveLength(4);
    await fs.rename(`${root}-off`, root);
    await svc.scanAll();
    expect(svc.snapshot().libraries[0].online).toBe(true);
  });
  it('changes made during a scan survive it', async () => {
    const scan = svc.scanAll();
    await svc.createFolder(lib, '', 'During');
    await svc.moveAssets([id('oak')], lib, 'During');
    await scan;
    expect(names()).toContain('During|oak'); expect(names()).not.toContain('Loose|oak');
  });
});
