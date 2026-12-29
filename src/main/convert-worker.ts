/**
 * Decodes any supported image into a small PNG/WebP. Runs in its own process so that a huge or damaged
 * file can never freeze or crash the app itself.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp, { type Sharp } from 'sharp';
import { initializeCanvas, readPsd } from 'ag-psd';
import { FloatType } from 'three';
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { TGALoader } from 'three/examples/jsm/loaders/TGALoader.js';

export interface ConvertJob { id: number; file?: string; data?: Uint8Array; size: number; format: 'webp' | 'png' }
type Port = { on(e: 'message', cb: (m: { data: ConvertJob }) => void): void; postMessage(m: unknown): void };

sharp.cache(false);
sharp.concurrency(2);
initializeCanvas(() => { throw new Error('canvas is not available'); }, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) as ImageData);

const toArrayBuffer = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const raw = (data: Uint8Array | Uint8ClampedArray, width: number, height: number, channels: 1 | 2 | 3 | 4) =>
  sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels }, limitInputPixels: false });

/** Scales down by averaging while tone mapping, which keeps memory use low for 16K HDRIs. */
function hdrToSharp(data: Float32Array, w: number, h: number, ch: number, target: number, flip: boolean, linearData: boolean): Sharp {
  const step = Math.max(1, Math.floor(Math.max(w, h) / (target * 2)));
  const ow = Math.floor(w / step), oh = Math.floor(h / step);
  const sample = (x: number, y: number, c: number) => {
    const v = data[((flip ? h - 1 - y : y) * w + x) * ch + (ch >= 3 ? c : 0)];
    return Number.isFinite(v) ? Math.max(0, v) : 0;
  };
  let exposure = 1;
  if (!linearData) {
    let logSum = 0, n = 0;
    for (let y = 0; y < h; y += step * 4) for (let x = 0; x < w; x += step * 4) {
      logSum += Math.log(1e-4 + 0.2126 * sample(x, y, 0) + 0.7152 * sample(x, y, 1) + 0.0722 * sample(x, y, 2)); n++;
    }
    exposure = Math.min(8, Math.max(0.05, 0.22 / Math.exp(logSum / n)));
  }
  const out = Buffer.alloc(ow * oh * 3);
  for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) for (let c = 0; c < 3; c++) {
    let v = 0;
    const k = Math.min(step, 4);
    for (let i = 0; i < k; i++) v += sample(x * step + Math.floor((i * step) / k), y * step + Math.floor((i * step) / k), c);
    v = (v / k) * exposure;
    if (!linearData) v = Math.min(1, (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14)); // ACES fit
    out[(y * ow + x) * 3 + c] = Math.round(255 * Math.min(1, linearData ? v : Math.pow(v, 1 / 2.2)));
  }
  return raw(out, ow, oh, 3);
}

function bmp(b: Buffer): Sharp {
  const off = b.readUInt32LE(10), hs = b.readUInt32LE(14), w = b.readInt32LE(18), hRaw = b.readInt32LE(22), bits = b.readUInt16LE(28), comp = b.readUInt32LE(30);
  const h = Math.abs(hRaw);
  if (b.toString('latin1', 0, 2) !== 'BM' || ![8, 24, 32].includes(bits) || (comp !== 0 && comp !== 3) || w <= 0 || w * h > 5e8) throw new Error('unsupported BMP');
  const stride = Math.ceil((w * bits) / 32) * 4, out = Buffer.alloc(w * h * 3), pal = 14 + hs;
  for (let y = 0; y < h; y++) {
    const row = off + (hRaw > 0 ? h - 1 - y : y) * stride;
    for (let x = 0; x < w; x++) {
      const p = bits === 8 ? pal + b[row + x] * 4 : row + (x * bits) / 8, o = (y * w + x) * 3;
      out[o] = b[p + 2]; out[o + 1] = b[p + 1]; out[o + 2] = b[p];
    }
  }
  return raw(out, w, h, 3);
}

async function open(job: ConvertJob): Promise<Sharp> {
  if (job.data) return sharp(job.data, { limitInputPixels: false });
  const file = job.file!;
  const ext = path.extname(file).slice(1).toLowerCase();
  if (ext === 'hdr' || ext === 'pic') {
    const t = new HDRLoader().setDataType(FloatType).parse(toArrayBuffer(await fs.readFile(file)));
    return hdrToSharp(t.data as Float32Array, t.width!, t.height!, 4, job.size, false, false);
  }
  if (ext === 'exr') {
    const t = new EXRLoader().setDataType(FloatType).parse(toArrayBuffer(await fs.readFile(file)));
    // Data maps (normal, height) are already 0..1; only real HDR content gets tone mapped.
    const d = t.data as Float32Array;
    const w = t.width!, h = t.height!, channels = d.length / (w * h);
    let max = 0;
    for (let i = 0; i < d.length; i += 97) if (channels < 4 || i % 4 !== 3) max = Math.max(max, d[i]);
    return hdrToSharp(d, w, h, channels, job.size, true, max <= 1.001);
  }
  if (['tga', 'icb', 'vda'].includes(ext)) {
    const t = new TGALoader().parse(toArrayBuffer(await fs.readFile(file))) as unknown as { data: Uint8Array; width: number; height: number };
    return raw(t.data, t.width, t.height, 4);
  }
  if (ext === 'psd' || ext === 'psb') {
    const psd = readPsd(await fs.readFile(file), { skipLayerImageData: true, skipThumbnail: true, useImageData: true });
    const d = psd.imageData;
    if (!d) throw new Error('PSD has no composite image');
    if (d.data instanceof Uint8Array || d.data instanceof Uint8ClampedArray) return raw(d.data, d.width, d.height, 4);
    const src = d.data as unknown as Uint16Array | Float32Array, k = src instanceof Uint16Array ? 1 / 257 : 255;
    return raw(Uint8Array.from(src, (v) => Math.min(255, v * k)), d.width, d.height, 4);
  }
  if (ext === 'bmp' || ext === 'dib') return bmp(await fs.readFile(file));
  const img = sharp(file, { limitInputPixels: false, density: ext === 'svg' ? 200 : undefined, failOn: 'none' });
  const m = await img.metadata();
  if (m.depth === 'float' || m.depth === 'double') return raw(await img.clone().linear(255, 0).toColourspace('srgb').raw({ depth: 'uchar' }).toBuffer(), m.width, m.height, (m.channels ?? 3) as 3);
  // Plain 16 bit greyscale (displacement) must be scaled, not clipped, to 8 bit.
  if (m.space === 'grey16') return img.toColourspace('b-w');
  return img.rotate();
}

export async function convert(job: ConvertJob): Promise<Buffer> {
  let img = (await open(job)).resize(job.size, job.size, { fit: 'inside', withoutEnlargement: true });
  if (job.format === 'webp') return img.webp({ quality: 84 }).toBuffer();
  img = img.png({ compressionLevel: 2 });
  return img.toBuffer();
}

const port = (process as unknown as { parentPort?: Port }).parentPort;
port?.on('message', async ({ data: job }) => {
  try { port.postMessage({ id: job.id, ok: new Uint8Array(await convert(job)) }); } catch (e) { port.postMessage({ id: job.id, error: (e as Error).message }); }
});
