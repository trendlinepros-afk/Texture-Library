/**
 * Notes, tags and overrides. Stored on the share itself (".texturelibrary/meta", one small JSON file per
 * asset) so every computer sees the same data and two people editing different assets never collide.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FileRole, Note } from '../shared/types';
import { META_DIR, metaIdOf, sha } from './identify';
import { limiter, readJson, sleep, writeAtomic } from './fsutil';

export interface AssetRecord {
  type: 'asset';
  home: string;
  group: 'i' | 'm';
  key: string;
  fp: string;
  tags: string[];
  notes: Note[];
  displayName?: string;
  /** Manual map assignments by file name. */
  roles?: Record<string, FileRole>;
}
export interface FolderRecord { type: 'folder'; home: string; mode: 'category' | 'asset' }
export type MetaRecord = AssetRecord | FolderRecord;

export const recordId = (r: MetaRecord) => (r.type === 'asset' ? metaIdOf(r.home, r.group, r.key) : sha(`folder|${r.home}`.toLowerCase()));
const isEmpty = (r: MetaRecord) => r.type === 'asset' && !r.tags.length && !r.notes.length && !r.displayName && !Object.keys(r.roles ?? {}).length;

const validRecord = (r: unknown): r is MetaRecord => {
  const x = r as Partial<AssetRecord> | null;
  if (!x || typeof x.home !== 'string') return false;
  return (x as { type: string }).type === 'folder' || (x.type === 'asset' && typeof x.key === 'string' && Array.isArray(x.tags) && Array.isArray(x.notes));
};

export class MetaStore {
  readonly records = new Map<string, MetaRecord>();
  private dir: string;
  constructor(root: string) { this.dir = path.join(root, META_DIR, 'meta'); }
  private file(id: string) { return path.join(this.dir, `${id}.json`); }

  /** Reads everything from the share. Throws when the folder exists but can't be read, so a blip never looks like "no notes". */
  async load() {
    let names: string[];
    try { names = await fs.readdir(this.dir); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      names = [];
    }
    const limit = limiter(24);
    const seen = new Set<string>();
    await Promise.all(names.filter((n) => /^[0-9a-f]{20}\.json$/.test(n)).map((n) => limit(async () => {
      const id = n.slice(0, -5);
      const r = await readJson<MetaRecord>(this.file(id));
      seen.add(id);
      if (validRecord(r)) this.records.set(id, r);
    })));
    for (const id of [...this.records.keys()]) if (!seen.has(id)) this.records.delete(id);
  }

  async reload(id: string) {
    try {
      const r = JSON.parse(await fs.readFile(this.file(id), 'utf8'));
      if (validRecord(r)) this.records.set(id, r);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT' && await fs.access(this.dir).then(() => true, () => false)) this.records.delete(id);
    }
  }

  private async withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    await fs.mkdir(this.dir, { recursive: true });
    const lock = path.join(this.dir, `${id}.lock`);
    for (let waited = 0; ; waited += 100) {
      try { await (await fs.open(lock, 'wx')).close(); break; } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== 'EEXIST' && !(code === 'EPERM' && waited < 1000)) throw e;
        // Locks are held for milliseconds; one that is still there after 5s was left by a crash.
        if (waited >= 5000) { await fs.rm(lock, { force: true }); waited = 0; }
        await sleep(100);
      }
    }
    try { return await fn(); } finally { await fs.rm(lock, { force: true }).catch(() => {}); }
  }

  /** Read-modify-write against the copy on the share, so changes made on other computers are kept. */
  async update(seed: AssetRecord, change: (r: AssetRecord) => void) {
    const id = recordId(seed);
    await this.withLock(id, async () => {
      const disk = await readJson<MetaRecord>(this.file(id));
      const r: AssetRecord = validRecord(disk) && disk.type === 'asset' ? disk : structuredClone(seed);
      r.fp = seed.fp;
      change(r);
      await this.put(r);
    });
  }

  async put(r: MetaRecord) {
    const id = recordId(r);
    if (isEmpty(r)) return this.remove(id);
    await writeAtomic(this.file(id), JSON.stringify(r, null, 1));
    this.records.set(id, r);
  }

  async remove(id: string) {
    await fs.rm(this.file(id), { force: true });
    this.records.delete(id);
  }

  /** Re-keys a record after its asset moved. */
  async move(oldId: string, r: MetaRecord) {
    await this.put(r);
    if (recordId(r) !== oldId) await this.remove(oldId);
  }
}
