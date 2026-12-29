import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { AssetDetail } from '../../shared/types';
import { VIEWABLE_MODELS, type RenderFile } from '../../shared/render';
import { CAMERA_DIR, SPHERE_REPEAT, buildMaterial, dispose, frame, loadMap, loadModel, makeRenderer, makeScene } from '../three/scene';
import { msg } from '../store';

export const fileUrl = (lib: string, rel: string) => `tl://lib/${lib}/${rel.split('/').map(encodeURIComponent).join('/')}`;
const toRender = (a: AssetDetail): RenderFile[] => a.files.map((f) => ({ url: fileUrl(a.lib, f.rel), name: f.name, ext: f.ext, role: f.role }));

export function can3D(a: AssetDetail) {
  if (a.type === 'model') return a.files.some((f) => f.role === 'model' && VIEWABLE_MODELS.includes(f.ext));
  if (a.type === 'hdri') return a.files.some((f) => f.role === 'environment');
  return a.type === 'pbr' || a.type === 'texture';
}

type Shape = 'sphere' | 'cube' | 'plane';

export function Viewer({ asset }: { asset: AssetDetail }) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: true });
  const [shape, setShape] = useState<Shape>('sphere');
  const [tiles, setTiles] = useState(1.5);
  const live = useRef<{ show: (s: Shape, t: number) => void } | null>(null);
  const flat = asset.type === 'pbr' || asset.type === 'texture';

  useEffect(() => {
    const el = host.current!;
    const canvas = document.createElement('canvas');
    el.append(canvas);
    let stop = false, dirty = true;
    const renderer = makeRenderer(canvas);
    renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    const scene = makeScene(renderer);
    const camera = new THREE.PerspectiveCamera(32, 1, 0.01, 200);
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.addEventListener('change', () => { dirty = true; });
    const ro = new ResizeObserver(() => { const { clientWidth: w, clientHeight: h } = el; if (!w || !h) return; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); dirty = true; });
    ro.observe(el);
    const loop = () => { if (stop) return; requestAnimationFrame(loop); controls.update(); if (dirty) { dirty = false; renderer.render(scene, camera); } };
    loop();
    setState({ busy: true });

    const load = async () => {
      const files = toRender(asset);
      if (asset.type === 'model') {
        const main = VIEWABLE_MODELS.map((e) => files.find((f) => f.role === 'model' && f.ext === e)).find(Boolean)!;
        const obj = await loadModel([main, ...files.filter((f) => f !== main)], renderer, 2048);
        if (stop) { dispose(obj); return; }
        camera.position.copy(CAMERA_DIR).multiplyScalar(frame(obj, 32));
        scene.add(obj);
      } else if (asset.type === 'hdri') {
        const t = await loadMap(files.find((f) => f.role === 'environment')!, renderer, 4096);
        if (stop) { t.dispose(); return; }
        t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
        renderer.toneMapping = THREE.NoToneMapping;
        scene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 64, 48).scale(-1, 1, 1), new THREE.MeshBasicMaterial({ map: t })));
        camera.fov = 70; camera.updateProjectionMatrix(); camera.position.set(0.1, 0, 0);
        controls.enableZoom = false; controls.enablePan = false; controls.rotateSpeed = -0.4;
      } else {
        const mapped = asset.type === 'pbr' ? files : files.map((f) => (f.role === 'image' ? { ...f, role: 'basecolor' } : f));
        const repeat = SPHERE_REPEAT.clone();
        const mat = await buildMaterial(mapped, renderer, 2048, repeat);
        if (stop) { mat.dispose(); return; }
        const mesh = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(new THREE.SphereGeometry(1, 128, 96), mat);
        scene.add(mesh);
        live.current = { show: (s, t) => {
          mesh.geometry.dispose();
          mesh.geometry = s === 'sphere' ? new THREE.SphereGeometry(1, 128, 96) : s === 'cube' ? new THREE.BoxGeometry(1.25, 1.25, 1.25) : new THREE.PlaneGeometry(1.9, 1.9);
          mat.side = s === 'plane' || mat.alphaMap ? THREE.DoubleSide : THREE.FrontSide;
          for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.repeat.set(s === 'sphere' ? Math.round(t * 2) : t, t);
          dirty = true;
        } };
        camera.position.set(0.9, 0.5, 3.9);
      }
      controls.update(); dirty = true;
    };
    load().then(() => { if (!stop) setState({ busy: false }); }, (e) => { if (!stop) setState({ busy: false, error: msg(e) }); });
    return () => { stop = true; live.current = null; ro.disconnect(); controls.dispose(); dispose(scene); scene.environment?.dispose(); renderer.dispose(); renderer.forceContextLoss(); canvas.remove(); };
  }, [asset.id, asset.sig]);
  useEffect(() => { live.current?.show(shape, tiles); }, [shape, tiles, state.busy]);

  return (
    <div className="viewer" ref={host}>
      {state.busy && <p className="overlay pulse">Loading 3D view...</p>}
      {state.error && <p className="overlay">Can't show this in 3D: {state.error}</p>}
      {flat && !state.busy && !state.error && (
        <div className="shapes">
          {(['sphere', 'cube', 'plane'] as Shape[]).map((s) => <button key={s} className={shape === s ? 'on' : ''} onClick={() => setShape(s)}>{s[0].toUpperCase() + s.slice(1)}</button>)}
          <input type="range" min={0.5} max={5} step={0.5} value={tiles} title="Tiling" aria-label="Tiling" onChange={(e) => setTiles(+e.target.value)} />
        </div>
      )}
    </div>
  );
}
