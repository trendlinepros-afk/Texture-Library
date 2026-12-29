import { Box, CloudDownload, Image, RefreshCw, Search, Settings as Cog, Sparkles, Trash2, X } from 'lucide-react';
import { useEffect } from 'react';
import { Details } from './ui/Details';
import { Dialogs } from './ui/Dialogs';
import { Grid } from './ui/Grid';
import { Setup } from './ui/Setup';
import { Sidebar } from './ui/Sidebar';
import { Trash } from './ui/Trash';
import { type Section, deleteAssets, get, init, renameAsset, set, tl, toast, useStore, visible } from './store';

export function App() {
  const ready = useStore((s) => s.ready);
  const configured = useStore((s) => !!s.settings?.libraries.length);
  const section = useStore((s) => s.section);
  useEffect(() => { void init(); }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest('input, textarea, select');
      const s = get();
      if (e.key === 'Escape') { if (s.menu) set({ menu: null }); else if (s.dialog) set({ dialog: null }); else if (!typing) set({ selected: [] }); return; }
      if (e.key === 'F5') { e.preventDefault(); void tl.invoke('library:refresh'); return; }
      if (e.ctrlKey && e.key.toLowerCase() === 'f') { e.preventDefault(); document.getElementById('search')?.focus(); return; }
      if (typing || s.dialog || s.section === 'trash') return;
      if (e.key === 'Delete') deleteAssets(s.selected);
      if (e.key === 'F2' && s.selected.length === 1) renameAsset(s.selected[0]);
      if (e.ctrlKey && e.key.toLowerCase() === 'a') { e.preventDefault(); set({ selected: visible(s).map((a) => a.id) }); }
    };
    // Files dropped outside a target must not replace the page.
    const stop = (e: DragEvent) => e.preventDefault();
    window.addEventListener('keydown', key);
    window.addEventListener('dragover', stop); window.addEventListener('drop', stop);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('dragover', stop); window.removeEventListener('drop', stop); };
  }, []);

  if (!ready) return <div className="top" />;
  if (!configured) return <><Setup /><Dialogs /></>;
  return (
    <>
      <TopBar />
      <main className={section === 'trash' ? 'main two' : 'main'}>
        <Rail />
        {section === 'trash' ? <Trash /> : <><Sidebar /><Grid /><Details /></>}
      </main>
      <Dialogs />
    </>
  );
}

function TopBar() {
  const query = useStore((s) => s.query);
  const section = useStore((s) => s.section);
  const scanning = useStore((s) => s.libraries.some((l) => l.scanning));
  const scanned = useStore((s) => s.libraries.reduce((n, l) => n + (l.scanning ? l.scanned : 0), 0));
  const last = useStore((s) => Math.min(...s.libraries.map((l) => l.lastScan)));
  return (
    <header className="top">
      <div className="logo"><img src="./icon.png" alt="" /><span>Texture Library</span></div>
      <label className="search wide">
        <Search size={16} />
        <input id="search" placeholder={section === 'models' ? 'Search all 3D models' : 'Search all textures'} value={query} onChange={(e) => set({ query: e.target.value, ...(section === 'trash' && { section: 'textures' as const }) })} />
        {query && <button className="icon" title="Clear search" onClick={() => set({ query: '' })}><X size={14} /></button>}
      </label>
      <div className="actions">
        {scanning && <span className="muted scan">Scanning{scanned ? ` ${scanned.toLocaleString()} files` : ''}...</span>}
        <UpdateButton />
        <button className="btn" title={last ? `Last scan ${new Date(last).toLocaleString()}` : 'Look for changes now'} disabled={scanning} onClick={() => void tl.invoke('library:refresh')}><RefreshCw size={15} className={scanning ? 'spin' : ''} />Refresh</button>
      </div>
    </header>
  );
}

export function UpdateButton() {
  const u = useStore((s) => s.update);
  const check = async () => {
    const r = await tl.invoke('update:check');
    if (r.status === 'none') toast('You have the latest version.');
    if (r.status === 'error' || r.status === 'dev') toast(r.message ?? 'The update check failed.', r.status === 'error');
  };
  if (u.status === 'ready') return <button className="btn primary" onClick={() => void tl.invoke('update:install')}><CloudDownload size={15} />Restart to update to {u.version}</button>;
  const busy = u.status === 'checking' || u.status === 'downloading';
  return <button className="btn" disabled={busy} onClick={check}><CloudDownload size={15} />{u.status === 'checking' ? 'Checking...' : u.status === 'downloading' ? `Downloading ${u.percent ?? 0}%` : 'Check for Update'}</button>;
}

function Rail() {
  const section = useStore((s) => s.section);
  const go = (s: Section) => set({ section: s, place: null, selected: [], types: [], exts: [], tag: null, folderQuery: '' });
  const item = (s: Section, Icon: typeof Box, label: string) => <button className={section === s ? 'rail-item on' : 'rail-item'} onClick={() => go(s)}><span><Icon size={18} /></span>{label}</button>;
  return (
    <nav className="rail">
      {item('textures', Image, 'Textures')}
      {item('models', Box, '3D Models')}
      <button className="rail-item" onClick={() => set({ dialog: { type: 'create' } })}><span><Sparkles size={18} /></span>Create</button>
      <div className="grow" />
      {item('trash', Trash2, 'Trash')}
      <button className="rail-item" onClick={() => set({ dialog: { type: 'settings' } })}><span><Cog size={18} /></span>Settings</button>
    </nav>
  );
}
