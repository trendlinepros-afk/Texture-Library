import fs from 'node:fs/promises';
import zlib from 'node:zlib';

/** Reads the preview Blender embeds near the start of a .blend file. Returns raw RGBA, top row first. */
export async function blendThumbnail(file: string): Promise<{ width: number; height: number; data: Buffer } | null> {
  const fh = await fs.open(file, 'r');
  let head: Buffer;
  try {
    const { buffer, bytesRead } = await fh.read(Buffer.alloc(2 << 20), 0, 2 << 20, 0);
    head = buffer.subarray(0, bytesRead);
  } finally { await fh.close(); }
  if (head[0] === 0x1f && head[1] === 0x8b) head = await inflate(zlib.createGunzip(), head);
  else if (head.readUInt32LE(0) === 0xfd2fb528) head = await inflate(zlib.createZstdDecompress(), head);
  return parse(head);
}

/** The input is cut off on purpose, so take whatever comes out before the stream complains. */
function inflate(s: zlib.Gunzip | zlib.ZstdDecompress, input: Buffer): Promise<Buffer> {
  return new Promise((resolve) => {
    const out: Buffer[] = [];
    let n = 0;
    const done = () => { resolve(Buffer.concat(out)); s.destroy(); };
    s.on('data', (d: Buffer) => { out.push(d); n += d.length; if (n > 1 << 20) done(); });
    s.on('end', done).on('error', done);
    s.end(input);
  });
}

export function parse(b: Buffer) {
  if (b.toString('latin1', 0, 7) !== 'BLENDER') return null;
  // "BLENDER-v405" up to 4.x, "BLENDER17-01v0500" from 5.0 on.
  const large = /\d/.test(String.fromCharCode(b[7]));
  const ptr = b[7] === 0x5f ? 4 : 8;
  let p = large ? parseInt(b.toString('latin1', 7, 9), 10) : 12;
  const headSize = large ? 32 : 16 + ptr;
  for (let i = 0; i < 16 && p + headSize <= b.length; i++) {
    const code = b.toString('latin1', p, p + 4);
    const len = large ? Number(b.readBigInt64LE(p + 16)) : b.readInt32LE(p + 4);
    p += headSize;
    if (code === 'TEST') {
      const width = b.readInt32LE(p), height = b.readInt32LE(p + 4);
      if (width <= 0 || height <= 0 || width > 1024 || height > 1024 || p + 8 + width * height * 4 > b.length) return null;
      const data = Buffer.alloc(width * height * 4);
      for (let y = 0; y < height; y++) b.copy(data, y * width * 4, p + 8 + (height - 1 - y) * width * 4, p + 8 + (height - y) * width * 4);
      return data.some((v) => v) ? { width, height, data } : null;
    }
    if (code === 'ENDB' || len < 0) return null;
    p += len;
  }
  return null;
}
