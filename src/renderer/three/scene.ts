import * as THREE from 'three';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import { DDSLoader } from 'three/examples/jsm/loaders/DDSLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { USDLoader } from 'three/examples/jsm/loaders/USDLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { RenderFile } from '../../shared/render';

const BLANK = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const IMAGE = /^(png|jpe?g|jfif|tiff?|tga|bmp|webp|gif|avif|exr|hdr|psd|psb|svg)$/;
const stem = (n: string) => n.replace(/\.[^.]+$/, '');

export function makeRenderer(canvas: HTMLCanvasElement) {
  const r = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  r.toneMapping = THREE.NeutralToneMapping;
  return r;
}

export function makeScene(renderer: THREE.WebGLRenderer) {
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.6;
  pmrem.dispose();
  const key = new THREE.DirectionalLight(0xffffff, 1.5);
  key.position.set(-3, 4, 5);
  scene.add(key);
  return scene;
}

export function dispose(root: THREE.Object3D) {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    for (const mat of m.material ? [m.material].flat() : []) {
      for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
      mat.dispose();
    }
  });
}

async function ddsOrKtx(f: RenderFile, renderer: THREE.WebGLRenderer): Promise<THREE.Texture> {
  if (f.ext === 'dds') return new DDSLoader().loadAsync(f.url);
  const l = new KTX2Loader().setTranscoderPath('tl://app/basis/').detectSupport(renderer);
  try { return await l.loadAsync(f.url); } finally { l.dispose(); }
}

export async function loadMap(f: RenderFile, renderer: THREE.WebGLRenderer, size: number, invert = false): Promise<THREE.Texture> {
  let t: THREE.Texture;
  if (f.ext === 'dds' || f.ext === 'ktx2') t = await ddsOrKtx(f, renderer);
  else {
    t = await new THREE.TextureLoader().loadAsync(`${f.url}?s=${size}`);
    if (invert) {
      const img = t.image as HTMLImageElement, c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const g = c.getContext('2d')!;
      g.filter = 'invert(1)'; g.drawImage(img, 0, 0);
      t.dispose(); t = new THREE.CanvasTexture(c);
    }
  }
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

const res = (n: string) => { const m = /(\d{1,2})k(?![a-z0-9])/i.exec(n); return m ? +m[1] : 1; };

/** Builds a PBR material from map files. Missing maps are simply left out. */
export async function buildMaterial(files: RenderFile[], renderer: THREE.WebGLRenderer, size: number, repeat?: THREE.Vector2) {
  const m = new THREE.MeshPhysicalMaterial({ roughness: 0.7, metalness: 0 });
  const pick = (role: string) => files.filter((f) => f.role === role).sort((a, b) => res(a.name) - res(b.name) || a.name.length - b.name.length);
  const load = async (role: string, invert = false) => {
    const all = pick(role);
    // Prefer OpenGL normals over DirectX ones when a set ships both.
    const f = role === 'normal' ? (all.find((x) => !/d(irect)?x/i.test(x.name)) ?? all[0]) : all[0];
    if (!f) return undefined;
    try {
      const t = await loadMap(f, renderer, size, invert);
      if (role === 'basecolor' || role === 'emissive') t.colorSpace = THREE.SRGBColorSpace;
      if (repeat) t.repeat.copy(repeat);
      if (role === 'normal' && /d(irect)?x/i.test(f.name)) m.normalScale.set(1, -1);
      return t;
    } catch { return undefined; }
  };
  const [map, normal, rough, gloss, metal, ao, arm, height, bump, opacity, emissive] = await Promise.all(
    ['basecolor', 'normal', 'roughness', 'gloss', 'metalness', 'ao', 'arm', 'height', 'bump', 'opacity', 'emissive'].map((r) => load(r, r === 'gloss')));
  if (!map && !normal && !rough && !arm && !height && !bump && !metal && !ao) throw new Error('No usable maps');
  if (map) m.map = map; else m.color.set(0xb8b8b8);
  if (normal) m.normalMap = normal;
  else if (bump ?? height) { m.bumpMap = (bump ?? height)!; m.bumpScale = 2; }
  const r = rough ?? gloss ?? arm;
  if (r) { m.roughnessMap = r; m.roughness = 1; }
  const met = metal ?? arm;
  if (met) { m.metalnessMap = met; m.metalness = 1; }
  const occ = ao ?? arm;
  if (occ) m.aoMap = occ;
  if (opacity) { m.alphaMap = opacity; m.alphaTest = 0.4; m.side = THREE.DoubleSide; }
  if (emissive) { m.emissiveMap = emissive; m.emissive.set(0xffffff); }
  return m;
}

export async function loadModel(files: RenderFile[], renderer: THREE.WebGLRenderer, size: number): Promise<THREE.Object3D> {
  const [main, ...others] = files;
  const byName = new Map(others.map((f) => [f.name.toLowerCase(), f]));
  const byStem = new Map(others.filter((f) => IMAGE.test(f.ext)).map((f) => [stem(f.name).toLowerCase(), f]));
  const byUrl = new Map(others.map((f) => [f.url, f]));
  const manager = new THREE.LoadingManager();
  let total = 0, loaded = 0;
  manager.onStart = (_u, l, t) => { loaded = l; total = t; };
  manager.onProgress = (_u, l, t) => { loaded = l; total = t; };
  // Models often store absolute paths from the artist's computer; find the file by its name instead.
  manager.setURLModifier((url) => {
    if (url === main.url || /^(blob:|data:|tl:\/\/app\/)/.test(url)) return url;
    let name = url.split(/[\\/]/).pop()!.split('?')[0];
    try { name = decodeURIComponent(name); } catch { /* a literal % in the name */ }
    name = name.toLowerCase();
    const f = byUrl.get(url) ?? byName.get(name) ?? byStem.get(stem(name));
    if (!f) return /\.(bin|mtl)$/.test(name) ? url : BLANK;
    return IMAGE.test(f.ext) ? `${f.url}?s=${size}` : f.url;
  });
  manager.addHandler(/\.(tga|tiff?|psd|bmp|exr|hdr|webp)$/i, new THREE.TextureLoader(manager));
  manager.addHandler(/\.dds$/i, new DDSLoader(manager));

  let root: THREE.Object3D;
  const plain = (g: THREE.BufferGeometry) => {
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const colors = !!g.getAttribute('color');
    return new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: colors ? 0xffffff : 0xb4b7bb, vertexColors: colors, roughness: 0.55 }));
  };
  switch (main.ext) {
    case 'gltf': case 'glb': {
      const draco = new DRACOLoader().setDecoderPath('tl://app/draco/');
      const ktx = new KTX2Loader().setTranscoderPath('tl://app/basis/').detectSupport(renderer);
      try { root = (await new GLTFLoader(manager).setDRACOLoader(draco).setKTX2Loader(ktx).setMeshoptDecoder(MeshoptDecoder).loadAsync(main.url)).scene; } finally { draco.dispose(); ktx.dispose(); }
      break;
    }
    case 'fbx': root = await new FBXLoader(manager).loadAsync(main.url); break;
    case 'obj': {
      const l = new OBJLoader(manager);
      const mtls = others.filter((f) => f.ext === 'mtl');
      const mtl = mtls.find((f) => stem(f.name).toLowerCase() === stem(main.name).toLowerCase()) ?? (mtls.length === 1 ? mtls[0] : undefined);
      if (mtl) { try { const m = await new MTLLoader(manager).loadAsync(mtl.url); m.preload(); l.setMaterials(m); } catch { /* grey is better than nothing */ } }
      root = await l.loadAsync(main.url);
      break;
    }
    case 'stl': root = plain(await new STLLoader(manager).loadAsync(main.url)); root.rotation.x = -Math.PI / 2; break;
    case 'ply': root = plain(await new PLYLoader(manager).loadAsync(main.url)); break;
    case 'dae': { const c = await new ColladaLoader(manager).loadAsync(main.url); if (!c) throw new Error('Empty file'); root = c.scene; break; }
    case '3ds': root = await new TDSLoader(manager).loadAsync(main.url); root.rotation.x = -Math.PI / 2; break;
    case '3mf': root = await new ThreeMFLoader(manager).loadAsync(main.url); root.rotation.x = -Math.PI / 2; break;
    case 'usd': case 'usda': case 'usdc': case 'usdz': root = await new USDLoader(manager).loadAsync(main.url); break;
    default: throw new Error('This format can\'t be displayed');
  }
  for (let i = 0, idle = 0; i < 600 && idle < 2; i++) { idle = loaded >= total ? idle + 1 : 0; await new Promise((r) => setTimeout(r, 40)); }

  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
  if (!meshes.length) throw new Error('The file contains no geometry');
  const converted = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  const standard = (m: THREE.Material): THREE.MeshStandardMaterial => {
    if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial) return m as THREE.MeshStandardMaterial;
    let s = converted.get(m);
    if (!s) {
      const p = m as THREE.MeshPhongMaterial;
      s = new THREE.MeshStandardMaterial({ name: p.name, color: p.color ?? new THREE.Color(0xb4b7bb), map: p.map ?? null, normalMap: p.normalMap ?? null, bumpMap: p.bumpMap ?? null, alphaMap: p.alphaMap ?? null, emissiveMap: p.emissiveMap ?? null, opacity: p.opacity > 0 ? p.opacity : 1, transparent: p.transparent && p.opacity > 0, side: p.side, vertexColors: p.vertexColors, roughness: 0.6 });
      if (p.emissive) s.emissive.copy(p.emissive);
      converted.set(m, s);
    }
    return s;
  };
  for (const m of meshes) m.material = Array.isArray(m.material) ? m.material.map(standard) : standard(m.material);
  // One texture set and no (or half) assigned maps: fill in what the file itself didn't reference.
  const maps = others.filter((f) => f.role === 'basecolor');
  if (new Set(maps.map((f) => stem(f.name).replace(/[_-]?\d+k/i, ''))).size === 1 && meshes.every((m) => m.geometry.getAttribute('uv'))) {
    const mat = await buildMaterial(others, renderer, size).catch(() => null);
    if (mat) for (const m of meshes) for (const s of [m.material].flat() as THREE.MeshStandardMaterial[]) {
      if (!s.map && mat.map) { s.map = mat.map; s.color.set(0xffffff); }
      s.normalMap ??= mat.normalMap;
      if (!s.roughnessMap && mat.roughnessMap) { s.roughnessMap = mat.roughnessMap; s.roughness = 1; }
      if (!s.metalnessMap && mat.metalnessMap) { s.metalnessMap = mat.metalnessMap; s.metalness = 1; }
      s.needsUpdate = true;
    }
  }
  const wrap = new THREE.Group();
  wrap.add(root);
  return wrap;
}

/** Centres an object, scales it to a radius of about 1 and returns how far the camera must be to see all of it. */
export function frame(obj: THREE.Object3D, fov: number) {
  obj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(obj, true);
  const size = box.getSize(new THREE.Vector3()).length();
  if (!Number.isFinite(size) || size === 0) throw new Error('The file contains no geometry');
  const k = 2 / size;
  const c = box.getCenter(new THREE.Vector3());
  obj.scale.multiplyScalar(k);
  obj.position.sub(c.multiplyScalar(k));
  return 1 / Math.sin((fov * Math.PI) / 360);
}

export const SPHERE_REPEAT = new THREE.Vector2(3, 1.5);
export const CAMERA_DIR = new THREE.Vector3(0.62, 0.38, 1).normalize();

export async function drawCompressed(renderer: THREE.WebGLRenderer, f: RenderFile, size: number) {
  const t = await ddsOrKtx(f, renderer);
  const img = t.image as { width: number; height: number };
  const k = Math.min(1, size / Math.max(img.width, img.height));
  renderer.setSize(Math.max(1, Math.round(img.width * k)), Math.max(1, Math.round(img.height * k)), false);
  // Shown as stored: no lighting, no colour conversion.
  t.colorSpace = THREE.NoColorSpace;
  const mat = new THREE.ShaderMaterial({ uniforms: { t: { value: t } }, vertexShader: 'varying vec2 v; void main(){ v = vec2(uv.x, 1.0 - uv.y); gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: 'uniform sampler2D t; varying vec2 v; void main(){ gl_FragColor = vec4(texture2D(t, v).rgb, 1.0); }' });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  renderer.render(new THREE.Scene().add(mesh), new THREE.Camera());
  t.dispose(); mat.dispose(); mesh.geometry.dispose();
}
