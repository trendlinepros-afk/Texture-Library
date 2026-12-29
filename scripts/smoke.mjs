/**
 * Drives the real app from first start to MCP and checks the files on disk after every step.
 *   node scripts/smoke.mjs                        the development build
 *   node scripts/smoke.mjs "C:\\...\\App.exe"       an installed or unpacked build
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { createRequire } from 'node:module';
import { _electron } from 'playwright-core';
import { makeFixtures } from './fixtures.mjs';

const repo = path.join(import.meta.dirname, '..');
const exe = process.argv[2];
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'tl-smoke-'));
const shots = path.join(repo, '.smoke');
await fs.mkdir(shots, { recursive: true });
const { textures, models } = await makeFixtures(tmp);
const data = path.join(tmp, 'data');
const has = (...p) => fs.access(path.join(...p)).then(() => true, () => false);
const step = async (name, fn) => { const t = Date.now(); try { await fn(); console.log(`ok   ${name} (${Date.now() - t} ms)`); } catch (e) { console.log(`FAIL ${name}`); await page?.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {}); console.log(await page?.evaluate(() => `${innerWidth}x${innerHeight}\n${document.body.innerText}`).catch(() => '')); throw e; } };
const linux = process.platform === 'linux' ? ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [];
const env = { ...process.env, TL_DATA: data };
delete env.NODE_OPTIONS;
const launch = () => _electron.launch({ executablePath: exe ?? createRequire(import.meta.url)('electron'), args: [...(exe ? [] : [repo]), ...linux], env, timeout: 40000, colorScheme: null });
let app, page;
const open = async () => { app = await launch(); page = await app.firstWindow({ timeout: 15000 }); page.setDefaultTimeout(12000); await page.setViewportSize({ width: 1440, height: 900 }); page.on('pageerror', (e) => console.log('pageerror', e.message)); page.on('console', (m) => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) console.log('console', m.text()); }); };
const shot = (n) => page.screenshot({ path: path.join(shots, `${n}.png`) });
const card = (n) => page.locator(`.card[data-name="${n}"]`);
const folder = (n) => page.locator(`.row[data-folder="${n}"]`);
const picks = (list) => app.evaluate(({ dialog }, l) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: l }); }, list);
const submit = () => page.locator('.dialog .buttons button').last().click();
const gone = () => page.locator('.dialog').waitFor({ state: 'detached' });

try {
  await step('first start asks for both libraries', async () => {
    await open();
    await page.getByText('Where are your assets?').waitFor();
    const go = page.getByRole('button', { name: 'Open library' });
    const [t, m] = [page.locator('.path-field input').nth(0), page.locator('.path-field input').nth(1)];
    await picks([textures]); await page.getByRole('button', { name: 'Browse...' }).first().click();
    await page.waitForFunction((v) => document.querySelector('.path-field input').value === v, textures);
    assert.equal(await go.isDisabled(), true);
    await m.fill(textures); await go.click();
    await page.getByText(/own folder/).waitFor();
    await shot('1-setup');
    await t.fill(textures); await m.fill(models); await go.click();
    // The grid only builds the cards in view; small ones make every asset fit, whatever the order.
    await page.getByLabel('Thumbnail size').fill('130');
    await card('Bricks058').waitFor();
  });
  await step('thumbnails for every kind of texture', async () => {
    await page.waitForFunction(() => document.querySelectorAll('.card').length >= 12 && ![...document.querySelectorAll('.card .thumb img')].some((i) => i.className === 'wait'), null, { timeout: 90000 });
    const bad = await page.locator('.card:has(.ph small)').evaluateAll((l) => l.map((e) => e.dataset.name));
    assert.deepEqual(bad, ['broken']);
    assert.equal(await page.locator('.card').count(), 12);
    await card('Bricks058').click();
    await page.locator('.details h2').getByText('Bricks058').waitFor();
    await shot('2-textures');
  });
  await step('create, rename and move folders', async () => {
    await page.getByTitle('New folder').click(); await page.locator('.dialog input').fill('Sorted'); await submit(); await gone();
    assert(await has(textures, 'Sorted'));
    await folder('Sorted').click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Rename...' }).click(); await page.locator('.dialog input').fill('Clean'); await submit(); await gone();
    assert(await has(textures, 'Clean')); assert(!(await has(textures, 'Sorted')));
    await folder('Tiles').click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Move to...' }).click(); await page.locator('.picker button', { hasText: 'Clean' }).click(); await submit(); await gone();
    assert(await has(textures, 'Clean', 'Tiles', 'Tiles093_2K'));
  });
  await step('drag files between folders', async () => {
    // The OS part of a drag can't be scripted; this delivers the same drop event the system would.
    await page.getByRole('button', { name: 'All Textures' }).click();
    const r = await page.evaluate(async (p) => window.tl.invoke('drop:resolve', p), [path.join(textures, 'Wood', 'walnut_diff_1k.png'), path.join(tmp, 'elsewhere.png')]);
    assert.equal(r.assetIds.length, 1); assert.equal(r.external.length, 1);
    await card('walnut').click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Move to...' }).click(); await page.locator('.picker button', { hasText: 'Clean' }).click(); await submit(); await gone();
    for (const m of ['diff', 'nor_gl', 'rough']) { assert(await has(textures, 'Clean', `walnut_${m}_1k.png`)); assert(!(await has(textures, 'Wood', `walnut_${m}_1k.png`))); }
  });
  await step('rename, tag and annotate an asset', async () => {
    await card('Bricks058').click(); await page.keyboard.press('F2'); await page.locator('.dialog input').fill('Old Red Brick'); await submit(); await gone();
    assert(await has(textures, 'Bricks', 'Old Red Brick', 'Old Red Brick_2K-JPG_Color.jpg'));
    await page.getByLabel('New note').fill('Tile at 2 m. Used in the lobby.'); await page.getByRole('button', { name: 'Add note' }).click();
    await page.locator('.note p', { hasText: 'lobby' }).waitFor();
    await page.getByRole('textbox', { name: 'Add tag' }).fill('brick'); await page.keyboard.press('Enter'); await page.locator('.tags span', { hasText: 'brick' }).waitFor();
    assert.equal((await fs.readdir(path.join(textures, '.texturelibrary', 'meta'))).some((f) => f.endsWith('.lock')), false);
  });
  await step('create a texture from files', async () => {
    await folder('Clean').click();
    const src = path.join(textures, 'Photos', 'rusty_metal.jpg'), n = path.join(textures, 'Wood', 'oak_planks_nor_gl_1k.png');
    await picks([src, n]);
    await page.getByRole('button', { name: 'Add', exact: true }).click(); await page.getByRole('button', { name: 'New texture...' }).click();
    await page.getByRole('button', { name: /Choose files/ }).click(); await page.locator('.new-files select').nth(1).waitFor();
    await page.locator('.new-files select').first().selectOption('basecolor');
    await page.getByLabel('Name').fill('Rust Sheet'); await shot('3-new-texture'); await submit(); await gone();
    assert(await has(textures, 'Clean', 'Rust Sheet', 'Rust Sheet_BaseColor.jpg')); assert(await has(textures, 'Clean', 'Rust Sheet', 'Rust Sheet_Normal.png'));
    await card('Rust Sheet').waitFor();
  });
  await step('delete and restore', async () => {
    await card('Rust Sheet').click(); await page.keyboard.press('Delete'); await submit(); await gone();
    assert(!(await has(textures, 'Clean', 'Rust Sheet')));
    await page.getByRole('button', { name: 'Trash' }).click(); await page.locator('.trash-row', { hasText: 'Rust Sheet' }).waitFor(); await shot('4-trash');
    await page.getByRole('button', { name: 'Restore' }).click(); await page.getByText('The trash is empty').waitFor();
    assert(await has(textures, 'Clean', 'Rust Sheet', 'Rust Sheet_Normal.png'));
  });
  await step('search and filters', async () => {
    await page.getByRole('button', { name: 'Textures', exact: true }).click();
    await page.locator('#search').fill('brick'); await page.waitForFunction(() => document.querySelectorAll('.card').length === 2);
    await page.locator('#search').fill(''); await page.getByRole('button', { name: 'Type', exact: true }).click(); await page.locator('.pop button', { hasText: 'HDRI' }).click(); await page.waitForFunction(() => document.querySelectorAll('.card').length === 1);
    await page.locator('.pop button', { hasText: 'HDRI' }).click(); await page.keyboard.press('Escape');
  });
  /** Waits until the 3D view has drawn something over at least this share of its area. */
  const draws = async (share) => {
    await page.locator('.viewer canvas').waitFor();
    await page.waitForFunction((min) => {
      if (document.querySelector('.viewer .overlay')) return false;
      const o = document.createElement('canvas'); o.width = o.height = 64;
      const g = o.getContext('2d'); g.drawImage(document.querySelector('.viewer canvas'), 0, 0, 64, 64);
      const d = g.getImageData(0, 0, 64, 64).data;
      let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 128) n++;
      return n / 4096 > min;
    }, share, { timeout: 40000, polling: 300 });
  };
  await step('3D view of a material and an HDRI', async () => {
    await card('Old Red Brick').dblclick(); await draws(0.1); await shot('5-material-3d'); await page.keyboard.press('Escape');
    await card('meadow').dblclick(); await draws(0.95); await shot('6-hdri'); await page.keyboard.press('Escape');
  });
  await step('3D models', async () => {
    await page.getByRole('button', { name: '3D Models', exact: true }).click(); await card('SimpleChair').waitFor();
    await page.waitForFunction(() => document.querySelectorAll('.card .thumb img.ok').length === 3, null, { timeout: 60000 });
    await card('SimpleChair').click(); await page.getByTitle('3D view').click(); await draws(0.05); await shot('7-models');
    await card('Side Table').click(); await page.getByTitle('3D view').click(); await draws(0.05);
  });
  await step('changes made elsewhere show up after Refresh', async () => {
    await fs.mkdir(path.join(models, 'New Stuff')); await fs.copyFile(path.join(models, 'Props', 'pyramid.stl'), path.join(models, 'New Stuff', 'spike_a.stl'));
    await page.getByRole('button', { name: 'Refresh' }).click(); await card('spike_a').waitFor();
  });
  await step('Create says Coming Soon', async () => { await page.getByRole('button', { name: 'Create', exact: true }).click(); await page.getByRole('heading', { name: 'Coming Soon' }).waitFor(); await shot('8-create'); await page.keyboard.press('Escape'); });
  await step('light, dark and system themes', async () => {
    await page.getByRole('button', { name: 'Settings' }).click();
    const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await page.getByRole('radio', { name: 'Dark' }).click(); await page.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches); const dark = await bg();
    await page.getByRole('radio', { name: 'Light' }).click(); await page.waitForFunction(() => matchMedia('(prefers-color-scheme: light)').matches); assert.notEqual(await bg(), dark); await page.waitForTimeout(200); await shot('9-settings-light');
    await page.keyboard.press('Escape'); await page.getByRole('button', { name: 'Textures', exact: true }).click(); await card('Old Red Brick').click(); await page.locator('.note').waitFor(); await page.waitForTimeout(600); await shot('10-light');
    await page.getByRole('button', { name: 'Settings' }).click(); await page.getByRole('radio', { name: 'Same as system' }).click(); await page.waitForTimeout(200);
    assert.equal(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource), 'system'); await page.keyboard.press('Escape');
  });
  await step('Check for Update', async () => { await page.getByRole('button', { name: /Check for Update|Checking|Downloading|Restart to update/ }).first().waitFor(); });

  // ------------------------------------------------------------ MCP, the way Claude Desktop connects
  const cfg = await page.evaluate(async () => JSON.parse((await window.tl.invoke('mcp:info')).claudeDesktopConfig).mcpServers['texture-library']);
  let bridge, waiting, seq;
  const connect = async () => {
    bridge = spawn(cfg.command, cfg.args, { env: { ...env, ...cfg.env, TL_APP_ARGS: JSON.stringify([...(exe ? [] : [repo]), ...linux]) }, stdio: ['pipe', 'pipe', 'inherit'] });
    waiting = new Map(); seq = 0;
    readline.createInterface({ input: bridge.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); });
    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } });
    bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  };
  const rpc = (method, params) => new Promise((res, rej) => { const id = ++seq; const t = setTimeout(() => rej(new Error(`${method} timed out`)), 70000); waiting.set(id, (m) => { clearTimeout(t); m.error ? rej(new Error(m.error.message)) : res(m.result); }); bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  const call = async (name, args = {}) => { const r = await rpc('tools/call', { name, arguments: args }); if (r.isError) throw new Error(r.content[0].text); return r.content[0].type === 'text' && r.content.length === 1 ? JSON.parse(r.content[0].text) : r.content; };
  await step('MCP: search, view, sort, annotate and export', async () => {
    await connect();
    const { tools } = await rpc('tools/list', {}); assert.equal(tools.length, 19);
    const found = await call('search_assets', { query: 'oak' }); assert.equal(found.total, 1);
    const [, img] = await call('view_asset', { id: found.assets[0].id }); assert.equal(img.type, 'image'); assert(img.data.length > 1000);
    await call('create_folder', { parent: 'Wood', name: 'Planks' });
    const { moved } = await call('move_assets', { ids: [found.assets[0].id], folder: 'Wood/Planks' });
    assert(await has(textures, 'Wood', 'Planks', 'oak_planks_diff_1k.png'));
    await call('add_note', { id: moved[0].id, text: 'Sorted by Claude: good for floors.' }); await call('set_tags', { ids: [moved[0].id], tags: ['Wood', 'floor'] });
    const full = await call('get_asset', { id: moved[0].id }); assert.equal(full.notes[0].author, 'Claude'); assert.deepEqual(full.tags, ['wood', 'floor']);
    const out = await call('export_asset', { id: moved[0].id, destination: path.join(tmp, 'project'), maps: ['basecolor'] }); assert.equal(out.files.length, 1); assert(await has(out.files[0]));
    await assert.rejects(call('create_folder', { parent: '..', name: 'x' }));
    await folder('Wood').click(); await card('oak_planks').click(); await page.locator('.note', { hasText: 'Sorted by Claude' }).waitFor(); await shot('11-claude-note');
  });
  await step('MCP refuses callers without the token', async () => { const { port } = JSON.parse(await fs.readFile(path.join(data, 'mcp.json'), 'utf8')); assert.equal((await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', body: '{}' })).status, 401); });
  await step('everything is still there after a restart', async () => {
    bridge.stdin.end(); await app.close(); await open(); await card('Old Red Brick').waitFor();
    await card('Old Red Brick').click(); await page.locator('.note', { hasText: 'lobby' }).waitFor();
  });
  await step('Claude can start the app by itself', async () => {
    await app.close(); await new Promise((r) => setTimeout(r, 1500));
    await connect(); const s = await call('library_status'); assert.equal(s.length, 2); bridge.stdin.end();
    // Close the instance the bridge started.
    const { execSync } = await import('node:child_process');
    if (process.platform === 'win32') execSync(`taskkill /F /IM "${path.basename(cfg.command)}"`, { stdio: 'ignore' }); else execSync('pkill -f "[e]lectron.*Texture-Library.*--background" || true', { stdio: 'ignore' });
  });
  console.log('\nAll steps passed.');
} catch (e) { console.error(e); process.exitCode = 1; await app?.close().catch(() => {}); }
await new Promise((r) => setTimeout(r, 800));
await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
process.exit();
