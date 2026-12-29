import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { build as vite } from 'vite';

const root = path.join(import.meta.dirname, '..');
process.chdir(root);
const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', outdir: 'dist/main', outExtension: { '.js': '.cjs' }, external: ['electron', 'sharp', 'electron-updater'], logLevel: 'warning', minify: true, keepNames: true };
await fs.rm('dist', { recursive: true, force: true });
await Promise.all([
  build({ ...common, entryPoints: ['src/main/main.ts', 'src/main/convert-worker.ts', 'src/preload/preload.ts', 'src/bridge/mcp-bridge.ts'].map((f) => ({ in: f, out: path.basename(f, '.ts') })) }),
  vite({ configFile: 'src/renderer/vite.config.mts', logLevel: 'warn' }),
]);
const libs = 'node_modules/three/examples/jsm/libs';
await fs.cp(`${libs}/basis`, 'dist/renderer/basis', { recursive: true });
await fs.cp(`${libs}/draco`, 'dist/renderer/draco', { recursive: true, filter: (s) => !s.endsWith('gltf') });
