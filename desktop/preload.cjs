// Sandboxed preload: it may only require('electron'). Exposes exactly ONE global,
// window.worldwatcherDesktop, in the shape of Client/src/desktop/shellApi.ts (DesktopShell).
// Every call is a narrow IPC message; the page never gets ipcRenderer itself.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

/** version + capabilities, answered synchronously by main (null from a foreign origin). */
const info = ipcRenderer.sendSync('shell:info');

if (info) {
  contextBridge.exposeInMainWorld('worldwatcherDesktop', {
    version: info.version,
    capabilities: info.capabilities,
    saveFile: (data, options) => ipcRenderer.invoke('shell:saveFile', data, options),
    saveUrl: (url, options) => ipcRenderer.invoke('shell:saveUrl', String(url), options),
    pickFolder: (title) => ipcRenderer.invoke('shell:pickFolder', title),
    wonderdraftAssets: () => ipcRenderer.invoke('shell:wonderdraftAssets'),
    backendStatus: () => ipcRenderer.invoke('shell:backendStatus'),
    automation: {
      // The ipcMain handlers for these three are registered by desktop/automation (startAutomation).
      getSettings: () => ipcRenderer.invoke('automation:getSettings'),
      setEnabled: (enabled) => ipcRenderer.invoke('automation:setEnabled', !!enabled),
      resetToken: () => ipcRenderer.invoke('automation:resetToken'),
      onRequest: (handler) => {
        const listener = (_event, req) => handler(req);
        ipcRenderer.on('automation:request', listener);
        return () => ipcRenderer.removeListener('automation:request', listener);
      },
      respond: (res) => ipcRenderer.send('automation:response', res),
      emit: (event) => ipcRenderer.send('automation:event', event),
    },
  });
}
