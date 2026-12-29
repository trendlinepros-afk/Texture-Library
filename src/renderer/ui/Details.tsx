import { ChevronDown, ExternalLink, FolderOpen, FolderInput, Maximize2, Pencil, Plus, Rotate3d, Trash2, Copy } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { ASSET_TYPE_LABEL, type AssetDetail, type AssetFile, type FileRole, MAP_ROLES, type Note, ROLE_LABEL } from '../../shared/types';
import { attempt, deleteAssets, exportAssets, loadSnapshot, moveAssetsTo, renameAsset, report, set, tl, useStore } from '../store';
import { Thumb } from './Grid';
import { Viewer, can3D, fileUrl } from './Viewer';

export const bytes = (n: number) => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`; };
const NOT_IMAGE = new Set(['support', 'model']);

/** Full details, re-read whenever the asset changes here or on another computer. */
export function useDetail(id: string | undefined) {
  const lite = useStore((s) => s.assets.find((a) => a.id === id));
  const [d, setD] = useState<AssetDetail | null>(null);
  useEffect(() => {
    if (!id) { setD(null); return; }
    let on = true;
    tl.invoke('asset:get', id).then((x) => { if (on) setD(x); }, () => {});
    return () => { on = false; };
  }, [id, lite]);
  return d?.id === id ? d : null;
}

export function Details() {
  const selected = useStore((s) => s.selected);
  const d = useDetail(selected.length === 1 ? selected[0] : undefined);
  if (selected.length > 1) return (
    <aside className="panel details">
      <h2>{selected.length} assets selected</h2>
      <button className="btn full" onClick={() => moveAssetsTo(selected)}><FolderInput size={15} />Move to...</button>
      <button className="btn full" onClick={() => void exportAssets(selected)}><Copy size={15} />Copy to a project folder...</button>
      <button className="btn full danger" onClick={() => deleteAssets(selected)}><Trash2 size={15} />Delete</button>
    </aside>
  );
  if (!d) return <aside className="panel details"><div className="empty"><h3>Nothing selected</h3><p>Click an asset to see its maps, notes and tags. Drag it into your 3D software to use it.</p></div></aside>;
  return <One key={d.id} d={d} />;
}

function One({ d }: { d: AssetDetail }) {
  const image = d.files.filter((f) => !NOT_IMAGE.has(f.role));
  return (
    <aside className="panel details">
      <div className="title"><h2 title={d.name}>{d.name}</h2><button className="icon" title="Rename (F2)" onClick={() => renameAsset(d.id)}><Pencil size={15} /></button></div>
      <p className="muted sub">{ASSET_TYPE_LABEL[d.type]} • {d.exts.map((e) => e.toUpperCase()).join(', ')}</p>
      <Stage d={d} images={image} />
      <div className="quick">
        <button className="btn" title="Show in Explorer" onClick={() => void attempt(tl.invoke('shell:reveal', d.lib, d.files[0].rel))}><FolderOpen size={15} />Show</button>
        <button className="btn" title="Move to another folder" onClick={() => moveAssetsTo([d.id])}><FolderInput size={15} />Move</button>
        <button className="btn" title="Copy to a project folder" onClick={() => void exportAssets([d.id])}><Copy size={15} />Copy to</button>
        <button className="btn danger" title="Delete" aria-label="Delete" onClick={() => deleteAssets([d.id])}><Trash2 size={15} /></button>
      </div>
      <Fold title={`Notes (${d.notes.length})`} open><Notes d={d} /></Fold>
      <Fold title="Tags" open><Tags d={d} /></Fold>
      <Fold title={`Files (${d.files.length})`}><Files d={d} /></Fold>
      <Fold title="Properties">
        <dl>
          <dt>Type</dt><dd>{ASSET_TYPE_LABEL[d.type]}</dd>
          {d.res.length > 0 && <><dt>Resolution</dt><dd>{d.res.join(', ')}</dd></>}
          <dt>Size</dt><dd>{bytes(d.size)}</dd>
          <dt>Modified</dt><dd>{new Date(d.modified).toLocaleString()}</dd>
          <dt>Folder</dt><dd className="path">{d.absPath}</dd>
        </dl>
      </Fold>
    </aside>
  );
}

/** The big preview with a strip of maps below it, like a product page. */
export function Stage({ d, images, large }: { d: AssetDetail; images: AssetFile[]; large?: boolean }) {
  const [view, setView] = useState<string>(large && can3D(d) ? '3d' : 'thumb');
  const file = images.find((f) => f.rel === view);
  return (
    <div className={large ? 'stage large' : 'stage'}>
      <div className="big">
        {view === '3d' ? <Viewer asset={d} /> : file ? <Picture key={file.rel} src={`${fileUrl(d.lib, file.rel)}?s=${large ? 2048 : 1024}&v=${file.mtime}`} label={ROLE_LABEL[file.role]} /> : <div className={`thumb ${d.type}`}><Thumb a={d} /></div>}
        {!large && <button className="icon expand" title="Large preview" onClick={() => set({ dialog: { type: 'viewer', id: d.id } })}><Maximize2 size={15} /></button>}
      </div>
      <div className="strip">
        <button className={view === 'thumb' ? 'on' : ''} title="Preview" onClick={() => setView('thumb')}><img src={`tl://thumb/${d.id}?${d.sig}`} alt="Preview" /></button>
        {can3D(d) && <button className={view === '3d' ? 'on' : ''} title="3D view" onClick={() => setView('3d')}><b>3D</b><Rotate3d size={16} /></button>}
        {images.slice(0, 40).map((f) => <button key={f.rel} className={view === f.rel ? 'on' : ''} title={`${ROLE_LABEL[f.role]}: ${f.name}`} onClick={() => setView(f.rel)}><Mini src={`${fileUrl(d.lib, f.rel)}?s=96&v=${f.mtime}`} text={f.ext} /></button>)}
      </div>
    </div>
  );
}
function Picture({ src, label }: { src: string; label: string }) {
  const [s, setS] = useState<'wait' | 'ok' | 'bad'>('wait');
  return <div className="picture">{s !== 'bad' && <img src={src} alt={label} onLoad={() => setS('ok')} onError={() => setS('bad')} />}<span className={s === 'wait' ? 'overlay pulse' : s === 'bad' ? 'overlay' : 'cap'}>{s === 'bad' ? 'No preview for this file format' : s === 'wait' ? 'Loading...' : label}</span></div>;
}
function Mini({ src, text }: { src: string; text: string }) {
  const [bad, setBad] = useState(false);
  return bad ? <small>.{text}</small> : <img src={src} alt="" loading="lazy" onError={() => setBad(true)} />;
}

function Fold({ title, open: initial = false, children }: { title: string; open?: boolean; children: ReactNode }) {
  const name = title.replace(/ \(.*/, '');
  const [open, setOpen] = useState(() => (localStorage.getItem(`fold:${name}`) ?? (initial ? '1' : '0')) === '1');
  return (
    <section className="fold">
      <button aria-expanded={open} onClick={() => { localStorage.setItem(`fold:${name}`, open ? '0' : '1'); setOpen(!open); }}>{title}<ChevronDown size={15} className={open ? 'up' : ''} /></button>
      {open && <div>{children}</div>}
    </section>
  );
}

function Notes({ d }: { d: AssetDetail }) {
  const [text, setText] = useState('');
  const [edit, setEdit] = useState<Note | null>(null);
  const refresh = () => loadSnapshot();
  const add = async () => { if (!text.trim()) return; try { await tl.invoke('note:add', d.id, text); setText(''); await refresh(); } catch (e) { await attempt(Promise.reject(e)); } };
  return (
    <div className="notes">
      {d.notes.map((n) => edit?.id === n.id ? (
        <div key={n.id} className="note">
          <textarea autoFocus aria-label="Edit note" value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} />
          <div className="note-actions"><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" onClick={() => void attempt(tl.invoke('note:edit', d.id, n.id, edit.text).then(refresh)).then(() => setEdit(null))}>Save</button></div>
        </div>
      ) : (
        <div key={n.id} className="note">
          <header><b>{n.author}</b><time>{new Date(n.createdAt).toLocaleDateString()}{n.editedAt ? ' (edited)' : ''}</time>
            <button className="icon" title="Edit note" onClick={() => setEdit(n)}><Pencil size={12} /></button>
            <button className="icon" title="Delete note" onClick={() => set({ dialog: { type: 'confirm', title: 'Delete this note?', text: n.text.slice(0, 200), action: 'Delete', submit: () => tl.invoke('note:delete', d.id, n.id) } })}><Trash2 size={12} /></button>
          </header>
          <p>{n.text}</p>
        </div>
      ))}
      <textarea placeholder="Write a note for everyone using the library" aria-label="New note" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && e.ctrlKey) void add(); }} />
      <button className="btn primary full" disabled={!text.trim()} onClick={() => void add()}>Add note</button>
    </div>
  );
}

function Tags({ d }: { d: AssetDetail }) {
  const [v, setV] = useState('');
  const save = (t: string[]) => attempt(tl.invoke('asset:tags', d.id, t).then(loadSnapshot));
  return (
    <div className="tags">
      {d.tags.map((t) => <span key={t}><button title={`Show everything tagged "${t}"`} onClick={() => set({ tag: t, place: null, query: '' })}>{t}</button><button aria-label={`Remove tag ${t}`} title="Remove tag" onClick={() => void save(d.tags.filter((x) => x !== t))}>×</button></span>)}
      <input placeholder="Add tag" aria-label="Add tag" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ',') && v.trim()) { e.preventDefault(); void save([...d.tags, ...v.split(',')]); setV(''); } }} />
    </div>
  );
}

function Files({ d }: { d: AssetDetail }) {
  const roles: FileRole[] = d.type === 'model' ? ['model', ...MAP_ROLES, 'image', 'preview', 'support'] : [...MAP_ROLES, 'image', 'environment', 'preview', 'support'];
  const add = async () => { const p = await attempt(tl.invoke('dialog:files', d.kind)); if (p?.length) report(await attempt(tl.invoke('asset:addFiles', d.id, p)), 'added', 'file'); };
  return (
    <div className="files">
      {d.files.map((f) => (
        <div key={f.rel} className="file" draggable onDragStart={(e) => { e.preventDefault(); tl.startDrag({ lib: d.lib, rel: f.rel }); }}>
          <b title={f.rel}>{f.name}</b>
          <div>
            <select aria-label={`Map type of ${f.name}`} title="What this file is used for" value={f.role} onChange={(e) => void attempt(tl.invoke('asset:role', d.id, f.rel, e.target.value as FileRole).then(loadSnapshot))}>{[...new Set([f.role, ...roles])].map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select>
            <small>{bytes(f.size)}</small>
            <button className="icon" title="Open in the default program" onClick={() => void attempt(tl.invoke('shell:open', d.lib, f.rel))}><ExternalLink size={13} /></button>
            <button className="icon" title="Delete this file" onClick={() => set({ dialog: { type: 'confirm', title: `Delete "${f.name}"?`, text: 'Only this file is moved to the Trash; the rest of the asset stays.', action: 'Delete', submit: () => tl.invoke('asset:deleteFile', d.id, f.rel) } })}><Trash2 size={13} /></button>
          </div>
        </div>
      ))}
      <button className="btn full" onClick={() => void add()}><Plus size={15} />Add files...</button>
    </div>
  );
}
