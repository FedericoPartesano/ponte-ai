const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('tunnet', {
  state: () => ipcRenderer.invoke('state'),
  addConnection: (v) => ipcRenderer.invoke('add-connection', v),
  removeConnection: (id) => ipcRenderer.invoke('remove-connection', id),
  setEnabled: (id, on) => ipcRenderer.invoke('set-enabled', id, on),
  setAutoStart: (on) => ipcRenderer.invoke('set-auto-start', on),
  loginClaude: () => ipcRenderer.invoke('login-claude'),
  recheckClaude: () => ipcRenderer.invoke('recheck-claude'),
  traffic: () => ipcRenderer.invoke('traffic'),
  clearTraffic: () => ipcRenderer.invoke('traffic-clear'),
  onTraffic: (cb) => ipcRenderer.on('traffic', (_e, v) => cb(v)),
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
});
