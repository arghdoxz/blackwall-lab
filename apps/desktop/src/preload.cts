// Sandboxed preload (CommonJS). Exposes exactly three fixed IPC calls; nothing else.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('blackwallDesktop', {
  getInfo: (): Promise<unknown> => ipcRenderer.invoke('blackwall:get-info'),
  openDataFolder: (): Promise<unknown> => ipcRenderer.invoke('blackwall:open-data-folder'),
  quit: (): Promise<unknown> => ipcRenderer.invoke('blackwall:quit'),
});
