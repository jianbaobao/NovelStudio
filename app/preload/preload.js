'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const listeners = new Map();

function on(channel, cb) {
  if (!listeners.has(channel)) {
    const fn = (ev, payload) => cb(payload);
    listeners.set(channel, fn);
    ipcRenderer.on(channel, fn);
  }
  return () => {
    const fn = listeners.get(channel);
    if (fn) { ipcRenderer.removeListener(channel, fn); listeners.delete(channel); }
  };
}

contextBridge.exposeInMainWorld('api', {
  invoke: (channel, payload) => ipcRenderer.invoke(channel, payload),
  getPath: (file) => { try { return webUtils.getPathForFile(file); } catch (e) { return ''; } },
  on: on,
  log: (channel, cb) => on(channel, cb),
});
