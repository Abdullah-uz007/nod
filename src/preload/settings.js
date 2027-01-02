'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('preferences', {
  onFocus: callback => ipcRenderer.on('nod:focus', (_, enabled) => callback(enabled)),
  request: (key, value) => ipcRenderer.invoke('nod:preferences', key, value),
});
