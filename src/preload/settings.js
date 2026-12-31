'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('preferences', {
  request: (key, value) => ipcRenderer.invoke('nod:preferences', key, value),
});
