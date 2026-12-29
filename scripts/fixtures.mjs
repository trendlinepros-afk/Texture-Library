/** Makes a small but varied library to try the app with: node scripts/fixtures.mjs <folder> */
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

export async function makeFixtures(root) {
  const T = path.join(root, 'Textures'), M = path.join(root, 'Models');
  const S = 256;
  const put = async (f, data) => { await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, data); };
  // Brick pattern: returns [height 0..1, brick id]
  const brick = (x, y, bw, bh) => { const r = Math.floor(y / bh), xx = (x + (r % 2) * bw / 2) % S; const mx = Math.min(xx % bw, bw - (xx % bw)), my = Math.min(y % bh, bh - (y % bh)); return [Math.min(1, Math.min(mx, my) / 4), r * 31 + Math.floor(xx / bw) * 17]; };
  const map = async (fn, ch, file, fmt = 'png') => { const b = Buffer.alloc(S * S * ch); for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) fn(x, y).forEach((v, c) => { b[(y * S + x) * ch + c] = Math.max(0, Math.min(255, v)); }); const img = sharp(b, { raw: { width: S, height: S, channels: ch } }); await put(file, await img[fmt]().toBuffer()); };
  const noise = (x, y) => { const n = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453; return n - Math.floor(n); };
  const set = async (names, [r, g, b], bw, bh, fmt) => {
    const at = (x, y) => brick((x + S) % S, (y + S) % S, bw, bh);
    await map((x, y) => { const [h, id] = at(x, y), k = (0.55 + 0.45 * h) * (0.8 + 0.4 * noise(id, 3)) * (0.92 + 0.16 * noise(x, y)); return [r * k, g * k, b * k]; }, 3, names.color, fmt);
    await map((x, y) => { const dx = at(x + 1, y)[0] - at(x - 1, y)[0], dy = at(x, y + 1)[0] - at(x, y - 1)[0]; return [128 - dx * 110, 128 + dy * 110, 235]; }, 3, names.normal);
    await map((x, y) => { const v = 235 - at(x, y)[0] * 110; return [v, v, v]; }, 3, names.rough);
  };
  const amb = (n, c, bw, bh, dir) => set({ color: `${T}/${dir}/${n}_2K/${n}_2K-JPG_Color.jpg`, normal: `${T}/${dir}/${n}_2K/${n}_2K-JPG_NormalGL.png`, rough: `${T}/${dir}/${n}_2K/${n}_2K-JPG_Roughness.png` }, c, bw, bh, 'jpeg');
  await Promise.all([
    amb('Bricks058', [178, 92, 66], 64, 32, 'Bricks'), amb('Bricks074', [205, 180, 140], 64, 32, 'Bricks'), amb('PavingStones012', [120, 122, 128], 64, 64, 'Stone/Paving'), amb('Tiles093', [70, 130, 135], 32, 32, 'Tiles'),
    set({ color: `${T}/Wood/oak_planks_diff_1k.png`, normal: `${T}/Wood/oak_planks_nor_gl_1k.png`, rough: `${T}/Wood/oak_planks_rough_1k.png` }, [170, 120, 75], 256, 42, 'png'),
    set({ color: `${T}/Wood/walnut_diff_1k.png`, normal: `${T}/Wood/walnut_nor_gl_1k.png`, rough: `${T}/Wood/walnut_rough_1k.png` }, [92, 60, 42], 128, 32, 'png'),
    map((x, y) => [120 + 60 * noise(x >> 2, y >> 2), 70 + 40 * noise(x >> 3, y), 40], 3, `${T}/Photos/rusty_metal.jpg`, 'jpeg'),
  ]);
  // TGA, uncompressed 24 bit
  const tga = Buffer.alloc(18 + 64 * 64 * 3); tga[2] = 2; tga.writeUInt16LE(64, 12); tga.writeUInt16LE(64, 14); tga[16] = 24;
  for (let i = 0; i < 64 * 64; i++) { const c = ((i >> 3) + (i >> 9)) & 1; tga[18 + i * 3] = c ? 40 : 200; tga[19 + i * 3] = c ? 60 : 200; tga[20 + i * 3] = c ? 200 : 210; }
  await put(`${T}/Photos/checker.tga`, tga);
  // BMP
  const bmp = Buffer.alloc(54 + 32 * 32 * 3); bmp.write('BM'); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14); bmp.writeInt32LE(32, 18); bmp.writeInt32LE(32, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(24, 28);
  for (let i = 0; i < 32 * 32; i++) { bmp[54 + i * 3] = 200; bmp[55 + i * 3] = (i % 32) * 8; bmp[56 + i * 3] = 30; }
  await put(`${T}/Photos/gradient.bmp`, bmp);
  // DDS, DXT1 with solid coloured blocks
  const dds = Buffer.alloc(128 + 16 * 16 * 8); dds.write('DDS '); [124, 0x1007, 64, 64, 0, 0, 1].forEach((v, i) => dds.writeUInt32LE(v, 4 + i * 4)); dds.writeUInt32LE(32, 76); dds.writeUInt32LE(4, 80); dds.write('DXT1', 84); dds.writeUInt32LE(0x1000, 108);
  for (let i = 0; i < 256; i++) { dds.writeUInt16LE(((i % 16) * 2) << 11 | (Math.floor(i / 16) * 4) << 5 | 8, 128 + i * 8); }
  await put(`${T}/Photos/blocks.dds`, dds);
  // Radiance HDR sky with a bright sun, uncompressed
  const W = 256, H = 128, px = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sun = Math.exp(-((x - 180) ** 2 + (y - 35) ** 2) / 30) * 60, up = 1 - y / H;
    const c = y < H / 2 ? [0.25 + 0.4 * (1 - up) + sun, 0.45 + 0.4 * (1 - up) + sun, 1 + sun] : [0.18, 0.22, 0.08].map((v) => v * (0.8 + 0.4 * noise(x, y)));
    const m = Math.max(...c), e = Math.ceil(Math.log2(m)), k = 256 / 2 ** e; c.forEach((v, i) => { px[(y * W + x) * 4 + i] = Math.min(255, v * k); }); px[(y * W + x) * 4 + 3] = e + 128;
  }
  await put(`${T}/HDRIs/meadow_2k.hdr`, Buffer.concat([Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${H} +X ${W}\n`), px]));
  await put(`${T}/Photos/broken.png`, 'not an image');
  // Models: an OBJ with an artist's absolute texture path, a glTF with outside files, an STL
  const box = (o, x0, y0, z0, x1, y1, z1) => { const b = o.v.length; for (const y of [y0, y1]) for (const [x, z] of [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]) o.v.push([x, y, z]); for (const q of [[3, 2, 6, 7], [1, 0, 4, 5], [0, 3, 7, 4], [2, 1, 5, 6], [7, 6, 5, 4], [0, 1, 2, 3]]) o.f.push(q.map((i) => i + b)); };
  const chair = { v: [], f: [] }; box(chair, -1, 1, -1, 1, 1.15, 1); box(chair, -1, 1.7, -1, 1, 2.9, -0.88); for (const [x, z] of [[-1, -1], [.88, -1], [-1, .88], [.88, .88]]) box(chair, x, 0, z, x + .12, x < 9 && z < 0 ? 2.9 : 1, z + .12);
  await put(`${M}/Furniture/Simple Chair/SimpleChair.obj`, `mtllib SimpleChair.mtl\nusemtl wood\n${chair.v.map((v) => `v ${v.join(' ')}`).join('\n')}\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\n${chair.f.map((q) => `f ${q.map((i, k) => `${i + 1}/${k + 1}`).join(' ')}`).join('\n')}\n`);
  await put(`${M}/Furniture/Simple Chair/SimpleChair.mtl`, 'newmtl wood\nKd 1 1 1\nmap_Kd C:\\Users\\artist\\Desktop\\chair_wood_diffuse.png\n');
  await fs.mkdir(`${M}/Furniture/Simple Chair/textures`, { recursive: true });
  await fs.copyFile(`${T}/Wood/oak_planks_diff_1k.png`, `${M}/Furniture/Simple Chair/textures/chair_wood_diffuse.png`);
  const table = { v: [], f: [] }; box(table, -1.5, 1, -1, 1.5, 1.12, 1); for (const [x, z] of [[-1.4, -.9], [1.25, -.9], [-1.4, .75], [1.25, .75]]) box(table, x, 0, z, x + .15, 1, z + .15);
  const tri = table.f.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]), pos = Buffer.from(new Float32Array(tri.flatMap((i) => table.v[i])).buffer);
  await put(`${M}/Furniture/Side Table/scene.bin`, pos);
  const mm = [0, 1].map((k) => [0, 1, 2].map((a) => Math[k ? 'max' : 'min'](...table.v.map((v) => v[a]))));
  await put(`${M}/Furniture/Side Table/scene.gltf`, JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.35, 0.5, 0.45, 1], metallicFactor: 0, roughnessFactor: 0.5 } }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }], buffers: [{ uri: 'scene.bin', byteLength: pos.length }], bufferViews: [{ buffer: 0, byteLength: pos.length }], accessors: [{ bufferView: 0, componentType: 5126, count: tri.length, type: 'VEC3', min: mm[0], max: mm[1] }] }));
  let stl = 'solid p\n'; for (const [a, b, c] of [[[0, 0, 0], [2, 0, 0], [1, 1, 2]], [[2, 0, 0], [2, 2, 0], [1, 1, 2]], [[2, 2, 0], [0, 2, 0], [1, 1, 2]], [[0, 2, 0], [0, 0, 0], [1, 1, 2]]]) stl += `facet normal 0 0 0\nouter loop\n${[a, b, c].map((v) => `vertex ${v.join(' ')}`).join('\n')}\nendloop\nendfacet\n`;
  await put(`${M}/Props/pyramid.stl`, `${stl}endsolid p\n`);
  return { textures: path.normalize(T), models: path.normalize(M) };
}
if (process.argv[1]?.endsWith('fixtures.mjs')) console.log(await makeFixtures(process.argv[2]));
