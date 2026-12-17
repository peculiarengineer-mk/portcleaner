const { contextBridge, ipcRenderer } = require('electron');

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
contextBridge.exposeInMainWorld('api', {
  getPortInfo: (port) => ipcRenderer.invoke('get-port-info', port),
  stopProcess: (pid, processName, port, forceStop = false, skipDialog = false) => ipcRenderer.invoke('stop-process', pid, processName, port, forceStop, skipDialog),
  killProcess: (pid, processName, port, forceKill = false, skipDialog = false) => ipcRenderer.invoke('stop-process', pid, processName, port, forceKill, skipDialog), // Alias for compatibility
  getAllPorts: () => ipcRenderer.invoke('get-all-ports'),
  checkSystemRequirements: () => ipcRenderer.invoke('check-system-requirements'),
  openPortUrl: (port) => ipcRenderer.invoke('open-port-url', port),
  openMainWindow: () => ipcRenderer.invoke('open-main-window'),
  hidePopover: () => ipcRenderer.invoke('hide-popover'),
  
  // Notification support
  showNotification: (title, body, type = 'info') => ipcRenderer.invoke('show-notification', title, body, type),
  isWindowFocused: () => ipcRenderer.invoke('is-window-focused')
});

// Keep the electron version API for backward compatibility
contextBridge.exposeInMainWorld('electronAPI', {
  getVersion: () => process.versions.electron,
  checkSystemRequirements: () => ipcRenderer.invoke('check-system-requirements'),
  
  // Menu command handlers
  receive: (channel, func) => {
    const validChannels = ['focus-search', 'refresh-ports', 'toggle-theme', 'ports-updated', 'preferences-updated', 'popover-opened'];
    if (validChannels.includes(channel)) {
      ipcRenderer.on(channel, (event, ...args) => func(...args));
    }
  },
  
  // Preferences handlers
  openPreferences: () => ipcRenderer.invoke('open-preferences'),
  getPreferences: () => ipcRenderer.invoke('get-preferences'),
  savePreferences: (prefs) => ipcRenderer.invoke('save-preferences', prefs),
  resetPreferences: () => ipcRenderer.invoke('reset-preferences'),
  exportSettings: () => ipcRenderer.invoke('export-settings'),
  importSettings: () => ipcRenderer.invoke('import-settings')
});