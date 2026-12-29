import { Box, FolderOpen, Image } from 'lucide-react';
import { useState } from 'react';
import type { LibKind } from '../../shared/types';
import { attempt, loadSnapshot, msg, tl } from '../store';

/** First start: both libraries have to be chosen before the app opens. */
export function Setup() {
  const [paths, setPaths] = useState<Record<LibKind, string>>({ textures: '', models: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setError('');
    try { await tl.invoke('libraries:set', [{ kind: 'textures', path: paths.textures }, { kind: 'models', path: paths.models }]); await loadSnapshot(); } catch (e) { setError(msg(e)); setBusy(false); }
  };
  return (
    <>
      <header className="top"><div className="logo"><img src="./icon.png" alt="" /><span>Texture Library</span></div></header>
      <form className="setup" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <h1>Where are your assets?</h1>
        <p className="muted">Choose both folders to begin. Network shares and local folders work. On your other computers, pick the same two shares and everyone sees the same library.</p>
        <PathField kind="textures" value={paths.textures} onChange={(v) => setPaths({ ...paths, textures: v })} />
        <PathField kind="models" value={paths.models} onChange={(v) => setPaths({ ...paths, models: v })} />
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn primary big-btn" disabled={busy || !paths.textures.trim() || !paths.models.trim()}>{busy ? 'Opening...' : 'Open library'}</button>
      </form>
    </>
  );
}

export function PathField({ kind, value, onChange }: { kind: LibKind; value: string; onChange: (v: string) => void }) {
  const label = kind === 'textures' ? 'Texture library' : '3D model library';
  const Icon = kind === 'textures' ? Image : Box;
  const browse = async () => { const p = await attempt(tl.invoke('dialog:folder', `Choose the ${label.toLowerCase()} folder`)); if (p) onChange(p); };
  return (
    <div className="path-field">
      <label><span><Icon size={16} />{label}</span><input value={value} spellCheck={false} placeholder={kind === 'textures' ? '\\\\server\\assets\\Textures' : '\\\\server\\assets\\Models'} onChange={(e) => onChange(e.target.value)} /></label>
      <button type="button" className="btn" onClick={() => void browse()}><FolderOpen size={15} />Browse...</button>
    </div>
  );
}
