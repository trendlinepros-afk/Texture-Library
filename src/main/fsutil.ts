import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export class UserError extends Error {}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const exists = (p: string) => fs.access(p).then(() => true, () => false);

/** Limits how many async jobs run at once; network shares get slower, not faster, past a point. */
export function limiter(max: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= max) await new Promise<void>((r) => waiting.push(r));
    else active++;
    try { return await fn(); } finally {
      const next = waiting.shift();
      if (next) next(); else active--;
    }
  };
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;
export function validName(input: string): string {
  const name = input.trim();
  if (!name) throw new UserError('Please enter a name.');
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(name)) throw new UserError('Names can\'t contain any of these characters: < > : " / \\ | ? *');
  if (RESERVED.test(name)) throw new UserError(`"${name}" is a reserved name in Windows.`);
  if (/[.]$/.test(name) || name.startsWith('.')) throw new UserError('Names can\'t start or end with a dot.');
  if (name.length > 150) throw new UserError('That name is too long.');
  return name;
}

const TRANSIENT = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY']);
async function retry<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      if (i >= 4 || !TRANSIENT.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
      await sleep(120 * (i + 1));
    }
  }
}

async function moveOne(from: string, to: string) {
  try { await retry(() => fs.rename(from, to)); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    // The "folder" is really another volume mounted inside the share: copy first, only then remove the source.
    await fs.cp(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    await fs.rm(from, { recursive: true });
  }
}

/** Moves every pair, or none: anything already moved is put back if a later one fails. */
export async function moveAll(pairs: [from: string, to: string][]) {
  for (const [from, to] of pairs) {
    if (from.toLowerCase() !== to.toLowerCase() && (await exists(to))) throw new UserError(`"${path.basename(to)}" already exists in that folder.`);
  }
  const done: [string, string][] = [];
  try {
    for (const [from, to] of pairs) {
      if (from === to) continue;
      await fs.mkdir(path.dirname(to), { recursive: true });
      await moveOne(from, to);
      done.push([from, to]);
    }
  } catch (e) {
    for (const [from, to] of done.reverse()) await moveOne(to, from).catch(() => {});
    throw e;
  }
}

export async function copyNew(from: string, to: string) {
  await fs.mkdir(path.dirname(to), { recursive: true });
  if (await exists(to)) throw new UserError(`"${path.basename(to)}" already exists in that folder.`);
  try {
    if ((await fs.stat(from)).isDirectory()) await fs.cp(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    else await fs.copyFile(from, to, constants.COPYFILE_EXCL);
  } catch (e) {
    // `to` did not exist a moment ago, so whatever is there now is our own partial copy.
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') await fs.rm(to, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

export async function writeAtomic(file: string, data: string | Uint8Array) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    await fs.writeFile(tmp, data);
    await retry(() => fs.rename(tmp, file));
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

export async function readJson<T>(file: string): Promise<T | null> {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) as T; } catch { return null; }
}

export function friendly(e: unknown): string {
  if (e instanceof UserError) return e.message;
  const err = e as NodeJS.ErrnoException;
  switch (err?.code) {
    case 'ENOENT': return 'The file or folder is no longer there. It may have been changed on another computer - press Refresh.';
    case 'EBUSY': return 'A file is in use by another program or computer. Close it and try again.';
    case 'EPERM': case 'EACCES': return 'Windows refused access. Either a file is open somewhere, or you don\'t have write permission on this share.';
    case 'EROFS': return 'This location is read-only.';
    case 'ENOSPC': return 'There is not enough free space on the drive.';
    case 'EEXIST': return 'Something with that name already exists there.';
    case 'ENETUNREACH': case 'EHOSTUNREACH': case 'ETIMEDOUT': case 'EIO': case 'UNKNOWN': return 'The network share could not be reached.';
    default: return err?.message ?? String(e);
  }
}
