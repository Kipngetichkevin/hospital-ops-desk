'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desk', {
  get: () => ipcRenderer.invoke('settings:get'),
  save: v => ipcRenderer.invoke('settings:save', v),
  folder: () => ipcRenderer.invoke('settings:folder'),
  backup: () => ipcRenderer.invoke('settings:backup')
});
