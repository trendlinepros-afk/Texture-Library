import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('tl', {
  invoke: async (channel: string, ...args: unknown[]) => {
    const r = await ipcRenderer.invoke('api', channel, args);
    if ('error' in r) throw new Error(r.error);
    return r.value;
  },
  on: (event: string, cb: (payload: unknown) => void) => {
    const h = (_e: unknown, name: string, payload: unknown) => { if (name === event) cb(payload); };
    ipcRenderer.on('event', h);
    return () => { ipcRenderer.off('event', h); };
  },
  pathForFile: (f: File) => webUtils.getPathForFile(f),
  startDrag: (what: unknown) => ipcRenderer.send('drag:start', what),
  render: {
    ready: () => ipcRenderer.send('render:ready'),
    onJob: (cb: (job: unknown) => void) => { ipcRenderer.on('render:job', (_e, j) => cb(j)); },
    done: (r: unknown) => ipcRenderer.send('render:done', r),
  },
});
