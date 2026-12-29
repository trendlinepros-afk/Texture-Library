/** Hidden window: turns materials and models into thumbnails, away from the visible interface. */
import * as THREE from 'three';
import type { RenderJob, RenderResult } from '../shared/render';
import { CAMERA_DIR, SPHERE_REPEAT, buildMaterial, dispose, drawCompressed, frame, loadModel, makeRenderer, makeScene } from './three/scene';

const bridge = (window as unknown as { tl: { render: { ready(): void; onJob(cb: (j: RenderJob) => void): void; done(r: RenderResult): void } } }).tl.render;
const canvas = document.createElement('canvas');
const renderer = makeRenderer(canvas);
renderer.setPixelRatio(1);
const scene = makeScene(renderer);
const FOV = 28;
const camera = new THREE.PerspectiveCamera(FOV, 1, 0.01, 100);

async function run(job: RenderJob): Promise<Uint8Array> {
  if (job.type === 'compressed') await drawCompressed(renderer, job.files[0], job.size);
  else {
    renderer.setSize(job.size, job.size, false);
    let obj: THREE.Object3D;
    if (job.type === 'sphere') {
      obj = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), await buildMaterial(job.files, renderer, 1024, SPHERE_REPEAT));
      obj.rotation.y = -0.4;
      camera.position.set(0, 0, 1.03 / Math.sin((FOV * Math.PI) / 360));
    } else {
      obj = await loadModel(job.files, renderer, 1024);
      camera.position.copy(CAMERA_DIR).multiplyScalar(frame(obj, FOV) * 0.94);
    }
    camera.lookAt(0, 0, 0);
    scene.add(obj);
    try { renderer.render(scene, camera); } finally { scene.remove(obj); }
    dispose(obj);
  }
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!blob) throw new Error('Could not read the image back');
  return new Uint8Array(await blob.arrayBuffer());
}

bridge.onJob((job) => { run(job).then((ok) => bridge.done({ id: job.id, ok }), (e) => bridge.done({ id: job.id, error: String(e?.message ?? e) })); });
bridge.ready();
