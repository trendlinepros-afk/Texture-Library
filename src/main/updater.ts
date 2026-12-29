import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import type { UpdateState } from '../shared/types';

export class Updater {
  state: UpdateState = { status: 'idle' };
  constructor(private notify: (s: UpdateState) => void) {
    const u = autoUpdater;
    u.autoDownload = true;
    u.autoInstallOnAppQuit = true;
    u.logger = null;
    u.on('checking-for-update', () => this.set({ status: 'checking' }));
    u.on('update-available', (i) => this.set({ status: 'downloading', version: i.version, percent: 0 }));
    u.on('download-progress', (p) => this.set({ ...this.state, status: 'downloading', percent: Math.round(p.percent) }));
    u.on('update-not-available', () => this.set({ status: 'none', checkedAt: Date.now() }));
    u.on('update-downloaded', (i) => this.set({ status: 'ready', version: i.version }));
    u.on('error', (e) => this.set({ status: 'error', message: /net::|ENOTFOUND|ETIMEDOUT|ECONN/i.test(e.message) ? 'Could not reach the update server. Check the internet connection.' : e.message.split('\n')[0] }));
  }
  private set(s: UpdateState) { this.state = s; this.notify(s); }
  async check() {
    if (!app.isPackaged) { this.set({ status: 'dev', message: 'Updates are only available in the installed app.' }); return this.state; }
    if (['checking', 'downloading', 'ready'].includes(this.state.status)) return this.state;
    await autoUpdater.checkForUpdates().catch(() => {}); // Reported through the error event.
    return this.state;
  }
  install() { if (this.state.status === 'ready') autoUpdater.quitAndInstall(true, true); }
}
