/**
 * Connects Claude Desktop (which starts a program and talks over stdin/stdout) to the running app.
 * Started with the app's own executable in Node mode; opens the app if it is not running yet.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const dataDir = process.env.TL_DATA ?? path.join(process.env.APPDATA ?? '', 'Texture Library');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let launching: Promise<void> | undefined;

async function post(body: string) {
  const { port, token } = JSON.parse(fs.readFileSync(path.join(dataDir, 'mcp.json'), 'utf8'));
  return fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', body, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' } });
}

function launch() {
  launching ??= (async () => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    spawn(process.execPath, [...(process.env.TL_APP_ARGS ? JSON.parse(process.env.TL_APP_ARGS) : []), '--background'], { env, detached: true, stdio: 'ignore' }).unref();
    for (let i = 0; i < 60; i++) { await wait(1000); if (await post('{}').then(() => true, () => false)) return; }
  })().finally(() => { launching = undefined; });
  return launching;
}

async function forward(line: string) {
  let id: unknown = null;
  try {
    id = JSON.parse(line).id ?? null;
    let res: Response;
    try { res = await post(line); } catch { await launch(); res = await post(line); }
    const text = await res.text();
    if (text && id !== null) process.stdout.write(`${JSON.stringify(JSON.parse(text))}\n`);
  } catch (e) {
    if (id !== null) process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: `Texture Library is not reachable. Open the app and check that MCP is turned on in Settings. (${(e as Error).message})` } })}\n`);
  }
}

const pending = new Set<Promise<void>>();
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (l) => { if (!l.trim()) return; const p = forward(l).finally(() => pending.delete(p)); pending.add(p); });
rl.on('close', () => { void Promise.allSettled([...pending]).then(() => process.exit(0)); });
