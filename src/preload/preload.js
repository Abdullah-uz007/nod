'use strict';

// The only bridge between the card UI and the app. The page gets these functions and
// nothing else: no Node, no Electron, no file system.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nod', {
  onState(callback) {
    ipcRenderer.on('nod:state', (_event, state) => callback(state));
  },
  onOwnSound(callback) {
    ipcRenderer.on('nod:own-sound', (_event, bytes) => callback(bytes));
  },
  onTrySound(callback) {
    ipcRenderer.on('nod:try-sound', (_event, value) => callback(value));
  },
  soundResult(id, result) {
    ipcRenderer.send('nod:sound-result', { id, result });
  },
  onOutcome(callback) {
    ipcRenderer.on('nod:outcome', (_event, outcome) => callback(outcome));
  },
  onToast(callback) {
    ipcRenderer.on('nod:toast', (_event, toast) => callback(toast));
  },
  onVisible(callback) {
    ipcRenderer.on('nod:visible', (_event, visible) => callback(Boolean(visible)));
  },
  onKeyboard(callback) {
    ipcRenderer.on('nod:keyboard', () => callback());
  },
  onAway(callback) {
    ipcRenderer.on('nod:away', (_event, away) => callback(Boolean(away)));
  },
  decide(id, action, extra) {
    ipcRenderer.send('nod:decide', { id: String(id), action: String(action), extra });
  },
  writing(id) {
    ipcRenderer.send('nod:writing', id === null ? null : String(id));
  },
  close(id) {
    ipcRenderer.send('nod:close', String(id));
  },
  openChat(id) {
    ipcRenderer.send('nod:open', String(id));
  },
  resume() {
    ipcRenderer.send('nod:resume');
  },
  shown(id) {
    ipcRenderer.send('nod:shown', String(id));
  },
  dragIsland(phase) { ipcRenderer.send('nod:island-drag', phase); },
  settings() { ipcRenderer.send('nod:settings'); },
  reportSize({ width, height, idle }) {
    ipcRenderer.send('nod:size', {
      width: Math.round(Number(width) || 0), height: Math.round(Number(height) || 0), idle: idle === true,
    });
  },
  ready() {
    ipcRenderer.send('nod:ready');
  },
});
