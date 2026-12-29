import { ChevronRight, CloudOff, FolderPlus, Layers } from 'lucide-react';
import { type DragEvent, useMemo, useState } from 'react';
import { type Place, deleteFolder, dropFiles, moveFolder, moveFolderTo, newFolder, renameFolder, set, tl, useStore, currentPlace } from '../store';

export interface Node { name: string; rel: string; count: number; children: Node[] }

/** Folder paths to a tree, with the number of assets at or below each one. */
export function buildTree(folders: string[], counts: Map<string, number>): Node {
  const root: Node = { name: '', rel: '', count: counts.get('') ?? 0, children: [] };
  const map = new Map([['', root]]);
  const ensure = (rel: string): Node => {
    const hit = map.get(rel);
    if (hit) return hit;
    const i = rel.lastIndexOf('/');
    const node: Node = { name: rel.slice(i + 1), rel, count: counts.get(rel) ?? 0, children: [] };
    map.set(rel, node);
    ensure(i < 0 ? '' : rel.slice(0, i)).children.push(node);
    return node;
  };
  folders.forEach(ensure);
  const sum = (n: Node): number => { n.children.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })); n.count += n.children.reduce((t, c) => t + sum(c), 0); return n.count; };
  sum(root);
  return root;
}

const FOLDER_MIME = 'application/x-tl-folder';

/** Makes an element accept assets, files from Explorer and folders from the tree. */
export function useDrop(place: Place | null, importOnly = false) {
  const [over, setOver] = useState(false);
  if (!place) return { over: false, handlers: {} };
  return {
    over,
    handlers: {
      onDragOver: (e: DragEvent) => { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = e.dataTransfer.types.includes(FOLDER_MIME) ? 'move' : 'copy'; setOver(true); },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        e.preventDefault(); e.stopPropagation(); setOver(false);
        const f = e.dataTransfer.getData(FOLDER_MIME);
        if (f) { if (importOnly) return; const from = JSON.parse(f) as Place; if (from.lib === place.lib && from.folder !== place.folder) void moveFolder(from, place.folder); } else void dropFiles(place, e.dataTransfer.files, importOnly);
      },
    },
  };
}

export function Sidebar() {
  const section = useStore((s) => s.section);
  const libraries = useStore((s) => s.libraries);
  const assets = useStore((s) => s.assets);
  const place = useStore((s) => s.place);
  const libs = libraries.filter((l) => l.kind === section);
  const trees = useMemo(() => new Map(libraries.map((l) => {
    const c = new Map<string, number>();
    for (const a of assets) if (a.lib === l.id) c.set(a.folder, (c.get(a.folder) ?? 0) + 1);
    return [l.id, buildTree(l.folders, c)];
  })), [libraries, assets]);
  const total = assets.filter((a) => a.kind === section).length;
  const target = currentPlace();
  return (
    <aside className="panel side">
      <h2>{section === 'models' ? '3D Models' : 'Textures'}</h2>
      <button className={place ? 'all' : 'all on'} onClick={() => set({ place: null, query: '', selected: [] })}><Layers size={16} /><span>{section === 'models' ? 'All 3D Models' : 'All Textures'}</span><i>{total.toLocaleString()}</i></button>
      <div className="side-head"><b>Folders</b><button className="icon" title="New folder" disabled={!target} onClick={() => target && newFolder(target)}><FolderPlus size={16} /></button></div>
      <div className="tree">
        {libs.map((l) => {
          const t = trees.get(l.id)!;
          return (
            <div key={l.id}>
              {!l.online && <p className="offline"><CloudOff size={14} />{l.error ?? 'Offline'}</p>}
              {l.online && l.error && <p className="offline">{l.error}</p>}
              {libs.length > 1 ? <Row node={{ ...t, name: l.name }} lib={l.id} depth={0} /> : <>{t.children.map((c) => <Row key={c.rel} node={c} lib={l.id} depth={0} />)}<RootDrop lib={l.id} empty={!t.children.length} /></>}
            </div>
          );
        })}
      </div>
    </aside>
  );
}

function RootDrop({ lib, empty }: { lib: string; empty: boolean }) {
  const { over, handlers } = useDrop({ lib, folder: '' });
  return <div className={over ? 'root-drop over' : 'root-drop'} {...handlers}>{over ? 'Move to the top level' : empty ? 'No folders yet' : ''}</div>;
}

function Row({ node, lib, depth }: { node: Node; lib: string; depth: number }) {
  const place = useStore((s) => s.place);
  const on = place?.lib === lib && place.folder === node.rel;
  const holds = place?.lib === lib && place.folder.startsWith(`${node.rel}/`);
  const [open, setOpen] = useState(holds || (depth === 0 && node.rel === ''));
  const me: Place = { lib, folder: node.rel };
  const { over, handlers } = useDrop(me);
  return (
    <>
      <div role="treeitem" tabIndex={0} data-folder={node.rel} className={`row${on ? ' on' : ''}${over ? ' over' : ''}`} style={{ paddingLeft: 8 + depth * 14 }} {...handlers}
        draggable={node.rel !== ''} onDragStart={(e) => { e.dataTransfer.setData(FOLDER_MIME, JSON.stringify(me)); e.dataTransfer.effectAllowed = 'move'; }}
        onClick={() => set({ place: me, query: '', selected: [] })} onDoubleClick={() => setOpen(!open)}
        onKeyDown={(e) => { if (e.key === 'Enter') set({ place: me, query: '', selected: [] }); if (e.key === 'ArrowRight') setOpen(true); if (e.key === 'ArrowLeft') setOpen(false); }}
        onContextMenu={(e) => {
          e.preventDefault();
          const root = node.rel === '';
          set({ menu: { x: e.clientX, y: e.clientY, items: [
            { label: 'New folder inside...', run: () => newFolder(me) },
            { label: 'Show in Explorer', run: () => void tl.invoke('shell:reveal', lib, node.rel) },
            ...(root ? [] : [{ label: 'Rename...', run: () => renameFolder(me) }, { label: 'Move to...', run: () => moveFolderTo(me) }, { label: 'Delete', danger: true, separator: true, run: () => deleteFolder(me) }]),
          ] } });
        }}>
        <button className={`twist${open ? ' open' : ''}${node.children.length ? '' : ' none'}`} tabIndex={-1} aria-label="Expand" onClick={(e) => { e.stopPropagation(); setOpen(!open); }}><ChevronRight size={15} /></button>
        <span title={node.rel}>{node.name}</span><i>{node.count.toLocaleString()}</i>
      </div>
      {open && node.children.map((c) => <Row key={c.rel} node={c} lib={lib} depth={depth + 1} />)}
    </>
  );
}
