import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Settings } from '../shared/types';

export class SettingsStore {
  value: Settings;
  private file: string;
  constructor(dir: string) {
    this.file = path.join(dir, 'settings.json');
    const defaults: Settings = { libraries: [], theme: 'system', userName: os.userInfo().username || os.hostname(), mcpEnabled: true, mcpPort: 47800 };
    let saved: Partial<Settings> = {};
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* first start */ }
    this.value = { ...defaults, ...saved };
  }
  update(patch: Partial<Settings>) {
    this.value = { ...this.value, ...patch };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.value, null, 2));
    fs.renameSync(`${this.file}.tmp`, this.file);
    return this.value;
  }
}
