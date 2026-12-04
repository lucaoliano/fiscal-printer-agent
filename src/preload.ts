import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type AgentApi } from './ipc';

// Solo queste funzioni raggiungono il processo principale; la finestra non ha altro accesso a Electron o a Node.
const api: AgentApi = {
  getState: () => ipcRenderer.invoke(IPC.getState),
  save: (request) => ipcRenderer.invoke(IPC.save, request),
  regenerateToken: () => ipcRenderer.invoke(IPC.regenerateToken),
  check: () => ipcRenderer.invoke(IPC.check),
  listPorts: () => ipcRenderer.invoke(IPC.listPorts),
  testPrint: () => ipcRenderer.invoke(IPC.testPrint),
  rtStatus: () => ipcRenderer.invoke(IPC.rtStatus),
  importFile: () => ipcRenderer.invoke(IPC.importFile),
};

contextBridge.exposeInMainWorld('agent', api);
