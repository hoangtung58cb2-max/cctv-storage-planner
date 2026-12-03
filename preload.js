'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  openProject: () => ipcRenderer.invoke('open-project'),
  saveProject: o => ipcRenderer.invoke('save-project', o),
  exportPdf: o => ipcRenderer.invoke('export-pdf', o),
  exportXlsx: o => ipcRenderer.invoke('export-xlsx', o),
  print: () => ipcRenderer.invoke('print'),
  setDirty: d => ipcRenderer.send('set-dirty', d),
  quit: () => ipcRenderer.send('quit-now'),
  onMenu: cb => ipcRenderer.on('menu', (_e, a) => cb(a)),
  onLoadFile: cb => ipcRenderer.on('load-file', (_e, f) => cb(f)),
  catalogOverrides: () => ipcRenderer.invoke('catalog-overrides'),
  updateCatalog: brands => ipcRenderer.invoke('catalog-update', brands),
  onCatalogProgress: cb => ipcRenderer.on('catalog-progress', (_e, p) => cb(p))
});
