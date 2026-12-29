import { FolderClosed, Monitor, Moon, Plus, Sparkles, Sun, Trash2, X } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { type LibKind, MAP_ROLES, type McpInfo, type NewAssetFile, ROLE_LABEL } from '../../shared/types';
import { analyzeRole } from '../roles';
import { type Dialog, type Place, attempt, loadSnapshot, msg, set, tl, toast, useStore } from '../store';
import { UpdateButton } from '../App';
import { Stage, useDetail } from './Details';
import { PathField } from './Setup';
import { type Node, buildTree } from './Sidebar';

const close = () => set({ dialog: null });

export function Dialogs() {
  const d = useStore((s) => s.dialog);
  const toasts = useStore((s) => s.toasts);
  return (
    <>
      {d && <Shell key={d.type} wide={d.type === 'viewer' ? 'huge' : d.type === 'settings' || d.type === 'newAsset' ? 'wide' : ''}><Body d={d} /></Shell>}
      <ContextMenu />
      <div className="toasts" aria-live="polite">{toasts.map((t) => <p key={t.id} className={t.error ? 'error' : ''}>{t.text}</p>)}</div>
    </>
  );
}

function Shell({ children, wide }: { children: ReactNode; wide: string }) {
  return <div className="shade" onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }}><div role="dialog" aria-modal="true" className={`dialog ${wide}`}><button className="icon close" title="Close" aria-label="Close" onClick={close}><X size={17} /></button>{children}</div></div>;
}

function Body({ d }: { d: Dialog }) {
  switch (d.type) {
    case 'create': return <div className="soon"><Sparkles size={34} strokeWidth={1.4} /><h2>Coming Soon</h2><p className="muted">Creating textures and other assets will happen here.</p><button className="btn primary" autoFocus onClick={close}>OK</button></div>;
    case 'prompt': return <Prompt d={d} />;
    case 'confirm': return <Confirm d={d} />;
    case 'moveTo': return <MoveTo d={d} />;
    case 'newAsset': return <NewAsset place={d.place} kind={d.kind} />;
    case 'viewer': return <Large id={d.id} />;
    case 'settings': return <SettingsPage />;
  }
}

/** Keeps a dialog open with the reason when an action fails. */
function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError('');
    const mine = document.querySelector('.dialog');
    try { await fn(); if (document.querySelector('.dialog') === mine) close(); } catch (e) { setError(msg(e)); setBusy(false); }
  };
  return { busy, error: error && <p className="error" role="alert">{error}</p>, run };
}

function Prompt({ d }: { d: Extract<Dialog, { type: 'prompt' }> }) {
  const [v, setV] = useState(d.value);
  const { busy, error, run } = useSubmit();
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  return <form onSubmit={(e) => { e.preventDefault(); void run(() => d.submit(v)); }}><h2>{d.title}</h2><label className="field">{d.label}<input ref={ref} value={v} onChange={(e) => setV(e.target.value)} /></label>{error}<Buttons busy={busy} action={d.action} disabled={!v.trim()} /></form>;
}
function Confirm({ d }: { d: Extract<Dialog, { type: 'confirm' }> }) {
  const { busy, error, run } = useSubmit();
  return <form onSubmit={(e) => { e.preventDefault(); void run(d.submit); }}><h2>{d.title}</h2><p className="muted">{d.text}</p>{error}<Buttons busy={busy} action={d.action} danger focus /></form>;
}
const Buttons = ({ busy, action, disabled, danger, focus }: { busy: boolean; action: string; disabled?: boolean; danger?: boolean; focus?: boolean }) => <div className="buttons"><button type="button" className="btn" onClick={close}>Cancel</button><button autoFocus={focus} className={danger ? 'btn danger solid' : 'btn primary'} disabled={busy || disabled}>{busy ? 'Working...' : action}</button></div>;

function MoveTo({ d }: { d: Extract<Dialog, { type: 'moveTo' }> }) {
  const lib = useStore((s) => s.libraries.find((l) => l.id === d.lib));
  const [q, setQ] = useState('');
  const [to, setTo] = useState<string | null>(null);
  const { busy, error, run } = useSubmit();
  const rows = useMemo(() => {
    const out: { n: Node; depth: number }[] = [];
    const walk = (n: Node, depth: number) => { if (d.exclude && n.rel === d.exclude) return; out.push({ n, depth }); n.children.forEach((c) => walk(c, depth + 1)); };
    walk(buildTree(lib?.folders ?? [], new Map()), 0);
    return out.filter(({ n }) => !q || n.rel.toLowerCase().includes(q.toLowerCase()));
  }, [lib, q, d.exclude]);
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (to !== null) void run(() => d.submit(to)); }}>
      <h2>{d.title}</h2>
      <input className="solo" autoFocus placeholder="Find a folder" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="picker">{rows.map(({ n, depth }) => <button type="button" key={n.rel} className={to === n.rel ? 'on' : ''} style={{ paddingLeft: 10 + (q ? 0 : depth * 16) }} onClick={() => setTo(n.rel)} onDoubleClick={() => void run(() => d.submit(n.rel))}><FolderClosed size={15} />{n.rel === '' ? `${lib?.name} (top level)` : q ? n.rel : n.name}</button>)}</div>
      {error}<Buttons busy={busy} action="Move" disabled={to === null} />
    </form>
  );
}

function NewAsset({ place, kind }: { place: Place; kind: LibKind }) {
  const [name, setName] = useState('');
  const [files, setFiles] = useState<NewAssetFile[]>([]);
  const { busy, error, run } = useSubmit();
  const libName = useStore((s) => s.libraries.find((l) => l.id === place.lib)?.name);
  const add = (paths: string[]) => {
    setFiles((f) => [...f, ...paths.filter((p) => !f.some((x) => x.path === p)).map((p) => ({ path: p, role: kind === 'models' ? ('keep' as const) : analyzeRole(p) }))]);
    if (!name && paths[0]) setName(suggest(paths[0]));
  };
  return (
    <form onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); e.stopPropagation(); add([...e.dataTransfer.files].map((f) => tl.pathForFile(f)).filter(Boolean)); }}
      onSubmit={(e) => { e.preventDefault(); void run(async () => { const id = await tl.invoke('asset:create', place.lib, place.folder, name, files); await loadSnapshot(); if (id) set({ selected: [id] }); }); }}>
      <h2>{kind === 'models' ? 'New 3D model' : 'New texture'}</h2>
      <p className="muted">Creates a folder in {[libName, place.folder].filter(Boolean).join('/')} and copies the files into it.{kind === 'textures' && ' Files are named after the texture and their map type.'}</p>
      <label className="field">Name<input value={name} autoFocus onChange={(e) => setName(e.target.value)} placeholder={kind === 'models' ? 'Linden Chair' : 'Worn Cobblestone'} /></label>
      <div className="new-files">
        {files.map((f) => (
          <div key={f.path}><span title={f.path}>{f.path.split(/[\\/]/).pop()}</span>
            <select aria-label="Map type" value={f.role} onChange={(e) => setFiles(files.map((x) => (x === f ? { ...x, role: e.target.value as NewAssetFile['role'] } : x)))}><option value="keep">Keep file name</option>{MAP_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select>
            <button type="button" className="icon" title="Remove" onClick={() => setFiles(files.filter((x) => x !== f))}><Trash2 size={14} /></button></div>
        ))}
        <button type="button" className="btn full" onClick={() => void attempt(tl.invoke('dialog:files', kind)).then((p) => p && add(p))}><Plus size={15} />Choose files, or drop them here</button>
      </div>
      {error}<Buttons busy={busy} action="Create" disabled={!name.trim() || !files.length} />
    </form>
  );
}
const suggest = (p: string) => p.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '').replace(/[_\-\s]+(\d{1,2}k|basecolor|albedo|diffuse|diff|color|col|normal|nor|roughness|rough|metalness|ao|height|displacement|disp)\b.*$/i, '');

function Large({ id }: { id: string }) {
  const d = useDetail(id);
  if (!d) return <div className="empty"><p>Loading...</p></div>;
  return <><h2>{d.name}</h2><Stage d={d} images={d.files.filter((f) => f.role !== 'support' && f.role !== 'model')} large /></>;
}

function SettingsPage() {
  const settings = useStore((s) => s.settings)!;
  const update = useStore((s) => s.update);
  const [libs, setLibs] = useState(settings.libraries.map(({ kind, path }) => ({ kind, path })));
  const [name, setName] = useState(settings.userName);
  const [info, setInfo] = useState<McpInfo | null>(null);
  const [version, setVersion] = useState('');
  const [error, setError] = useState('');
  const loadMcp = () => void attempt(tl.invoke('mcp:info')).then((i) => i && setInfo(i));
  useEffect(() => { loadMcp(); void tl.invoke('app:info').then((i) => setVersion(i.version)); }, []);
  const changed = JSON.stringify(libs) !== JSON.stringify(settings.libraries.map(({ kind, path }) => ({ kind, path })));
  const saveLibs = async () => { setError(''); try { const s = await tl.invoke('libraries:set', libs.filter((l) => l.path.trim())); setLibs(s.libraries.map(({ kind, path }) => ({ kind, path }))); set({ place: null }); toast('Libraries saved'); } catch (e) { setError(msg(e)); } };
  const copy = (t: string) => void attempt(tl.invoke('clipboard:write', t), 'Copied');
  const themes = [['system', Monitor, 'Same as system'], ['light', Sun, 'Light'], ['dark', Moon, 'Dark']] as const;
  return (
    <div className="settings">
      <h2>Settings</h2>
      <section><h3>Appearance</h3><div className="seg" role="radiogroup" aria-label="Theme">{themes.map(([t, Icon, label]) => <button key={t} role="radio" aria-checked={settings.theme === t} className={settings.theme === t ? 'on' : ''} onClick={() => void attempt(tl.invoke('settings:update', { theme: t }))}><Icon size={15} />{label}</button>)}</div></section>
      <section>
        <h3>Libraries</h3>
        <p className="muted">Scanned when the app starts, every hour, and when you press Refresh. Removing one here never deletes files.</p>
        {libs.map((l, i) => <div key={i} className="lib-row"><PathField kind={l.kind} value={l.path} onChange={(p) => setLibs(libs.map((x, j) => (j === i ? { ...x, path: p } : x)))} />{libs.filter((x) => x.kind === l.kind).length > 1 && <button className="icon" title="Remove from the app" onClick={() => setLibs(libs.filter((_, j) => j !== i))}><Trash2 size={15} /></button>}</div>)}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="line"><button className="btn" onClick={() => setLibs([...libs, { kind: 'textures', path: '' }])}><Plus size={14} />Texture folder</button><button className="btn" onClick={() => setLibs([...libs, { kind: 'models', path: '' }])}><Plus size={14} />3D model folder</button><div className="grow" />{changed && <button className="btn primary" onClick={() => void saveLibs()}>Save libraries</button>}</div>
      </section>
      <section>
        <h3>Your name</h3>
        <label className="field">Shown on notes you write<input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => { if (name.trim() && name !== settings.userName) void attempt(tl.invoke('settings:update', { userName: name }), 'Name saved'); }} /></label>
      </section>
      <section>
        <h3>Claude (MCP)</h3>
        <p className="muted">Lets Claude search, view, sort, tag, annotate and copy assets. Only programs on this computer can connect.</p>
        <label className="check"><input type="checkbox" checked={settings.mcpEnabled} onChange={(e) => void attempt(tl.invoke('settings:update', { mcpEnabled: e.target.checked })).then(loadMcp)} />Allow MCP connections<span className="muted">{info && (info.running ? `Running at ${info.url}` : info.error ?? 'Off')}</span></label>
        {info?.running && <>
          <div className="line"><button className="btn primary" onClick={() => void attempt(tl.invoke('mcp:connectDesktop')).then((r) => r && toast(r))}>Connect Claude Desktop</button><button className="btn" onClick={() => copy(info.claudeDesktopConfig)}>Copy Desktop config</button><button className="btn" onClick={() => copy(info.claudeCodeCommand)}>Copy Claude Code command</button></div>
        </>}
      </section>
      <section><h3>Updates</h3><div className="line"><UpdateButton /><span className="muted">Version {version}. {update.status === 'none' ? 'You have the latest version.' : update.status === 'error' || update.status === 'dev' ? update.message : 'Checked every time the app starts.'}</span></div></section>
    </div>
  );
}

function ContextMenu() {
  const m = useStore((s) => s.menu);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  useEffect(() => {
    if (!m) return;
    const r = ref.current!.getBoundingClientRect();
    setPos({ x: Math.min(m.x, innerWidth - r.width - 8), y: Math.min(m.y, innerHeight - r.height - 8) });
    ref.current!.querySelector('button')?.focus();
    const away = (e: Event) => { if (!ref.current?.contains(e.target as Element)) set({ menu: null }); };
    window.addEventListener('pointerdown', away); window.addEventListener('blur', away); window.addEventListener('wheel', away);
    return () => { window.removeEventListener('pointerdown', away); window.removeEventListener('blur', away); window.removeEventListener('wheel', away); };
  }, [m]);
  if (!m) return null;
  const step = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = [...ref.current!.querySelectorAll('button')], i = all.indexOf(document.activeElement as HTMLButtonElement);
    all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length].focus();
  };
  return <div className="pop ctx" role="menu" ref={ref} style={{ left: pos.x, top: pos.y }} onKeyDown={step}>{m.items.map((i) => <button key={i.label} role="menuitem" className={`${i.danger ? 'danger' : ''}${i.separator ? ' sep' : ''}`} onClick={() => { set({ menu: null }); i.run?.(); }}>{i.label}{i.hint && <kbd>{i.hint}</kbd>}</button>)}</div>;
}
