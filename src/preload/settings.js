'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('preferences', {
  onLive: callback => ipcRenderer.on('nod:live', (_, snapshot) => callback(snapshot)),
  openLive: callback => ipcRenderer.on('nod:open-live', () => callback()),
  onPositionChanged: callback => ipcRenderer.on('nod:position-changed', () => callback()),
  onFocus: callback => ipcRenderer.on('nod:focus', (_, enabled) => callback(enabled)),
  request: (key, value) => ipcRenderer.invoke('nod:preferences', key, value),
});
