'use strict';

// The only bridge between the "History & rules" window and the app. The page gets these
// functions and nothing else: no Node, no Electron, no file system.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nodPanel', {
  load: () => ipcRenderer.invoke('panel:load'),
  addRule: (rule) => ipcRenderer.invoke('panel:add-rule', rule),
  removeRule: (id) => ipcRenderer.invoke('panel:remove-rule', String(id)),
  suggest: (entryId, action) => ipcRenderer.invoke('panel:suggest', String(entryId), String(action)),
  clearHistory: () => ipcRenderer.invoke('panel:clear-history'),
  exportHistory: () => ipcRenderer.invoke('panel:export'),
  setHistoryEnabled: (on) => ipcRenderer.invoke('panel:set-history', Boolean(on)),
  reveal: (which) => ipcRenderer.invoke('panel:reveal', which === 'history' ? 'history' : 'rules'),
  onChange(callback) {
    ipcRenderer.on('panel:changed', () => callback());
  },
});
