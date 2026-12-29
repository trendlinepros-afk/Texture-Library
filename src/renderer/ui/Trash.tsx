import { Folder, Image, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { TrashItem } from '../../shared/types';
import { attempt, set, tl, useStore } from '../store';

export function Trash() {
  const [items, setItems] = useState<TrashItem[] | null>(null);
  const libraries = useStore((s) => s.libraries);
  const load = () => attempt(tl.invoke('trash:list')).then((r) => setItems(r ?? []));
  useEffect(() => { void load(); }, []);
  const purge = (list: TrashItem[]) => set({ dialog: { type: 'confirm', title: list.length === 1 ? `Permanently delete "${list[0].name}"?` : `Permanently delete ${list.length} items?`, text: 'This frees the space on the share. It can\'t be undone, for anyone.', action: 'Delete permanently', submit: async () => { try { for (const i of list) await tl.invoke('trash:purge', i.lib, i.id); } finally { await load(); } } } });
  return (
    <section className="panel trash">
      <div className="bar"><h2>Trash</h2><div className="grow" />{!!items?.length && <button className="btn danger" onClick={() => purge(items)}><Trash2 size={15} />Empty trash</button>}</div>
      <p className="muted">Deleted assets are kept on the network share, so anyone using this library can restore them.</p>
      <div className="scroll">
        {items?.map((i) => (
          <div key={i.lib + i.id} className="trash-row">
            {i.type === 'folder' ? <Folder size={18} /> : <Image size={18} />}
            <div><b>{i.name}</b><small>{libraries.find((l) => l.id === i.lib)?.name} / {i.originalPath}</small></div>
            <small>Deleted by {i.deletedBy}, {new Date(i.deletedAt).toLocaleString()}</small>
            <button className="btn" onClick={() => void attempt(tl.invoke('trash:restore', i.lib, i.id), `"${i.name}" restored`).then(load)}><RotateCcw size={14} />Restore</button>
            <button className="btn danger" title="Delete permanently" aria-label="Delete permanently" onClick={() => purge([i])}><Trash2 size={14} /></button>
          </div>
        ))}
        {items && !items.length && <div className="empty"><h3>The trash is empty</h3></div>}
      </div>
    </section>
  );
}
