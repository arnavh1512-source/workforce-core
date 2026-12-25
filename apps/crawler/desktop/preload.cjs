// The only door between our pages and the app. No Node, no files: a few named messages.
const { contextBridge, ipcRenderer } = require('electron');

const SEND = ['place', 'show', 'held', 'menu', 'panel', 'open', 'save', 'broken', 'light', 'menuExtra'];
const HEAR = ['env', 'settings', 'act'];
contextBridge.exposeInMainWorld('desk', {
  send: (name, value) => { if (SEND.includes(name)) ipcRenderer.send(name, value); },
  on: (name, fn) => { if (HEAR.includes(name)) ipcRenderer.on(name, (_e, value) => fn(value)); },
  start: () => ipcRenderer.invoke('start'),
});
