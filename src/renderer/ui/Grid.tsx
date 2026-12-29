import { ArrowDown, ArrowUp, Box, Check, ChevronDown, FileImage, FolderPlus, Globe, Plus, Search, StickyNote, Upload } from 'lucide-react';
import { type ReactNode, memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ASSET_TYPE_LABEL, type AssetLite } from '../../shared/types';
import { type MenuItem, type Sort, attempt, currentPlace, deleteAssets, exportAssets, get, importInto, kindOf, moveAssetsTo, newFolder, renameAsset, set, tl, useStore, visible } from '../store';
import { useDrop } from './Sidebar';

const GAP = 12, META = 52;

export function Grid() {
  const s = useDeferredValue(useStore());
  const list = useMemo(() => visible(s), [s.assets, s.section, s.place, s.query, s.folderQuery, s.types, s.exts, s.tag, s.sort, s.desc]);
  const scope = useMemo(() => s.assets.filter((a) => a.kind === s.section), [s.assets, s.section]);
  const exts = useMemo(() => [...new Set(scope.flatMap((a) => a.exts))].sort(), [scope]);
  const types = useMemo(() => [...new Set(scope.map((a) => a.type))], [scope]);
  const selected = useStore((x) => x.selected);
  const card = useStore((x) => x.card);
  const live = useStore();
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ w: 0, h: 0, top: 0 });
  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => setView({ w: el.clientWidth - 7, h: el.clientHeight, top: el.scrollTop });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { box.current?.scrollTo(0, 0); }, [s.section, s.place, s.query, s.folderQuery]);

  const cols = Math.max(1, Math.floor((view.w + GAP) / (card + GAP)));
  const w = (view.w - GAP * (cols - 1)) / cols, h = w + META + GAP;
  const first = Math.max(0, Math.floor(view.top / h) - 1) * cols;
  const last = Math.min(list.length, (Math.ceil((view.top + view.h) / h) + 1) * cols);
  const sel = useMemo(() => new Set(selected), [selected]);
  const { over, handlers } = useDrop(currentPlace(), true);

  const click = (a: AssetLite, e: React.MouseEvent) => {
    if (e.shiftKey && live.anchor) {
      const i = list.findIndex((x) => x.id === live.anchor), j = list.findIndex((x) => x.id === a.id);
      if (i >= 0) { set({ selected: list.slice(Math.min(i, j), Math.max(i, j) + 1).map((x) => x.id) }); return; }
    }
    if (e.ctrlKey || e.metaKey) set({ selected: sel.has(a.id) ? selected.filter((x) => x !== a.id) : [...selected, a.id], anchor: a.id });
    else set({ selected: [a.id], anchor: a.id });
  };
  const menu = (a: AssetLite, e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    const ids = sel.has(a.id) ? selected : [a.id];
    if (!sel.has(a.id)) set({ selected: [a.id], anchor: a.id });
    const one: MenuItem[] = ids.length > 1 ? [] : [
      { label: 'Open large preview', run: () => set({ dialog: { type: 'viewer', id: a.id } }) },
      { label: 'Show in Explorer', run: () => void attempt(tl.invoke('asset:get', a.id).then((d) => { if (d) return tl.invoke('shell:reveal', d.lib, d.files[0].rel); })) },
      { label: 'Rename...', hint: 'F2', run: () => renameAsset(a.id) },
    ];
    set({ menu: { x: e.clientX, y: e.clientY, items: [...one, { label: 'Move to...', run: () => moveAssetsTo(ids) }, { label: 'Copy to a project folder...', run: () => void exportAssets(ids) }, { label: ids.length > 1 ? `Delete ${ids.length} assets` : 'Delete', hint: 'Del', danger: true, separator: true, run: () => deleteAssets(ids) }] } });
  };
  const filtered = s.types.length > 0 || s.exts.length > 0 || !!s.tag || !!s.folderQuery || !!s.query;
  const lib = s.place && s.libraries.find((l) => l.id === s.place!.lib);

  return (
    <section className={over ? 'panel grid over' : 'panel grid'} {...handlers}>
      <div className="bar">
        <div className="crumbs">
          <button onClick={() => set({ place: null, query: '' })}>All</button>
          {s.query ? <> / <span>Search results</span></> : s.place && s.place.folder === '' ? <> / <span>{lib?.name}</span></> : s.place?.folder.split('/').map((p, i, all) => <span key={i}> / <button onClick={() => set({ place: { lib: s.place!.lib, folder: all.slice(0, i + 1).join('/') } })}>{p}</button></span>)}
        </div>
        <label className="search"><Search size={15} /><input placeholder={s.place ? 'Search folder' : 'Filter this view'} value={live.folderQuery} onChange={(e) => set({ folderQuery: e.target.value })} /></label>
      </div>
      <div className="bar">
        <Menu label={s.types.length ? `Type (${s.types.length})` : 'Type'}>
          {types.map((t) => <Toggle key={t} on={live.types.includes(t)} onClick={() => set({ types: flip(live.types, t) })}>{ASSET_TYPE_LABEL[t]}</Toggle>)}
        </Menu>
        <Menu label={s.exts.length ? `Extension (${s.exts.length})` : 'Extension'}>
          {exts.map((t) => <Toggle key={t} on={live.exts.includes(t)} onClick={() => set({ exts: flip(live.exts, t) })}>{t.toUpperCase()}</Toggle>)}
        </Menu>
        {s.tag && <button className="btn" onClick={() => set({ tag: null })}>Tag: {s.tag} ×</button>}
        <span className="muted count">{list.length.toLocaleString()} {list.length === 1 ? 'asset' : 'assets'}{selected.length > 1 && `, ${selected.length} selected`}</span>
        <div className="grow" />
        <input type="range" min={130} max={340} value={card} title="Thumbnail size" aria-label="Thumbnail size" onChange={(e) => { set({ card: +e.target.value }); localStorage.setItem('card', e.target.value); }} />
        <Menu right label={<><button className="icon" title="Reverse order" onClick={(e) => { e.stopPropagation(); set({ desc: !live.desc }); }}>{live.desc ? <ArrowDown size={14} /> : <ArrowUp size={14} />}</button>{{ modified: 'Modified', name: 'Name', size: 'Size', type: 'Type' }[s.sort]}</>}>
          {(['modified', 'name', 'size', 'type'] as Sort[]).map((o) => <Toggle key={o} on={live.sort === o} onClick={() => set({ sort: o, desc: o === 'modified' || o === 'size' })}>{{ modified: 'Modified', name: 'Name', size: 'Size', type: 'Type' }[o]}</Toggle>)}
        </Menu>
        <AddMenu />
      </div>
      <div className="scroll" ref={box} onScroll={(e) => { const top = e.currentTarget.scrollTop; setView((v) => ({ ...v, top })); }} onClick={(e) => { if (!(e.target as HTMLElement).closest('.card')) set({ selected: [] }); }}>
        <div style={{ height: Math.ceil(list.length / cols) * h, position: 'relative' }}>
          {view.w > 0 && list.slice(first, last).map((a, i) => {
            const n = first + i;
            return <Card key={a.id} a={a} on={sel.has(a.id)} x={(n % cols) * (w + GAP)} y={Math.floor(n / cols) * h} w={w} click={click} menu={menu} />;
          })}
        </div>
        {!list.length && <Empty filtered={filtered} />}
      </div>
    </section>
  );
}

const flip = (l: string[], v: string) => (l.includes(v) ? l.filter((x) => x !== v) : [...l, v]);

const Card = memo(function Card({ a, on, x, y, w, click, menu }: { a: AssetLite; on: boolean; x: number; y: number; w: number; click: (a: AssetLite, e: React.MouseEvent) => void; menu: (a: AssetLite, e: React.MouseEvent) => void }) {
  return (
    <div className={on ? 'card on' : 'card'} data-name={a.name} style={{ transform: `translate(${x}px, ${y}px)`, width: w, height: w + META }} tabIndex={0} draggable
      onClick={(e) => click(a, e)} onContextMenu={(e) => menu(a, e)} onDoubleClick={() => set({ dialog: { type: 'viewer', id: a.id } })}
      onKeyDown={(e) => { if (e.key === 'Enter') set({ dialog: { type: 'viewer', id: a.id } }); if (e.key === ' ') { e.preventDefault(); set({ selected: [a.id], anchor: a.id }); } }}
      onDragStart={(e) => { e.preventDefault(); const cur = get().selected; const ids = cur.includes(a.id) ? cur : [a.id]; if (!cur.includes(a.id)) set({ selected: ids, anchor: a.id }); tl.startDrag({ ids }); }}>
      <div className={`thumb ${a.type}`}><Thumb a={a} />{a.noteCount > 0 && <em title={`${a.noteCount} note${a.noteCount === 1 ? '' : 's'}`}><StickyNote size={13} /></em>}</div>
      <b title={a.name}>{a.name}</b>
      <small>{ASSET_TYPE_LABEL[a.type]} • {a.exts.slice(0, 3).map((e) => e.toUpperCase()).join(', ')}{a.res.length > 0 && ` • ${a.res[a.res.length - 1]}`}</small>
    </div>
  );
});

export const Thumb = ({ a }: { a: AssetLite }) => <ThumbImage key={a.sig} a={a} />;
function ThumbImage({ a }: { a: AssetLite }) {
  const [state, setState] = useState<'wait' | 'ok' | 'bad'>('wait');
  const Icon = a.type === 'model' ? Box : a.type === 'hdri' ? Globe : FileImage;
  return <>{state !== 'bad' && <img src={`tl://thumb/${a.id}?${a.sig}`} alt="" draggable={false} className={state} onLoad={() => setState('ok')} onError={() => setState('bad')} />}{state !== 'ok' && <span className={state === 'wait' ? 'ph pulse' : 'ph'}><Icon size={34} strokeWidth={1.2} />{state === 'bad' && <small>.{a.exts[0]}</small>}</span>}</>;
}

function AddMenu() {
  const add = async (kind: 'asset' | 'files' | 'folder' | 'newFolder') => {
    const p = currentPlace();
    if (!p) return;
    if (kind === 'newFolder') newFolder(p);
    if (kind === 'asset') set({ dialog: { type: 'newAsset', place: p, kind: kindOf(p.lib), files: [] } });
    if (kind === 'files') { const f = await attempt(tl.invoke('dialog:files', kindOf(p.lib))); if (f?.length) await importInto(p, f); }
    if (kind === 'folder') { const f = await attempt(tl.invoke('dialog:folder', 'Import which folder?')); if (f) await importInto(p, [f]); }
  };
  const model = useStore((s) => s.section) === 'models';
  return (
    <Menu right primary label={<><Plus size={15} />Add</>}>
      <button onClick={() => void add('asset')}><Plus size={15} />{model ? 'New 3D model...' : 'New texture...'}</button>
      <button onClick={() => void add('files')}><Upload size={15} />Import files...</button>
      <button onClick={() => void add('folder')}><Upload size={15} />Import a folder...</button>
      <button onClick={() => void add('newFolder')}><FolderPlus size={15} />New folder...</button>
    </Menu>
  );
}

function Empty({ filtered }: { filtered: boolean }) {
  const scanning = useStore((s) => s.libraries.some((l) => l.kind === s.section && l.scanning && !l.lastScan));
  if (scanning) return <div className="empty"><h3>Reading the library for the first time</h3><p>Large network folders can take a few minutes. After this the app opens instantly.</p></div>;
  if (filtered) return <div className="empty"><h3>Nothing matches</h3><p>Try other words or clear the filters.</p><button className="btn" onClick={() => set({ query: '', folderQuery: '', types: [], exts: [], tag: null })}>Clear search and filters</button></div>;
  return <div className="empty"><h3>This folder is empty</h3><p>Drop files here, or use Add to import them. They are copied into the shared folder.</p></div>;
}

function Menu({ label, children, right, primary }: { label: ReactNode; children: ReactNode; right?: boolean; primary?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Element)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('pointerdown', close); window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className="drop" ref={ref}>
      <div role="button" tabIndex={0} aria-expanded={open} className={primary ? 'btn primary' : 'btn'} onClick={() => setOpen(!open)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(!open); } }}>{label}{!primary && <ChevronDown size={14} />}</div>
      {open && <div className={right ? 'pop right' : 'pop'} onClick={() => primary && setOpen(false)}>{children}</div>}
    </div>
  );
}
const Toggle = ({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) => <button onClick={onClick}><span className="tick">{on && <Check size={14} />}</span>{children}</button>;
