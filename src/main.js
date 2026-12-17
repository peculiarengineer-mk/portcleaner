const { app, BrowserWindow, ipcMain, dialog, Menu, Tray, nativeImage, shell, nativeTheme, globalShortcut, screen } = require('electron');
const path = require('path');
const PortManager = require('./utils/portManager');
const { matchesProcessName, parseValidPort } = require('./utils/portManager');
const { setDockVisible } = require('./utils/dock');
const { createTrayIcon, createStatusIcon } = require('./utils/trayIcon');

// Set app name early for macOS menu
app.setName('PortCleaner');

const portManager = new PortManager();
let mainWindow = null;
let popoverWindow = null;
let tray = null;
let trayContextMenu = null;
let activePortCount = 0;
let preferencesWindow = null;

const DEFAULT_PREFERENCES = {
  launchAtStartup: false,
  startMinimized: true,
  autoRefreshEnabled: true,
  refreshInterval: 5000,
  theme: 'system',
  showPortIcons: false,
  compactMode: false,
  confirmStop: true,
  warnProtected: true,
  showNotifications: true,
  soundAlerts: false,
  maxPorts: 1000,
  enableVirtualization: true,
  showHidden: false,
  debugMode: false,
};

let store;
try {
  const Store = require('electron-store');
  store = Store.default ? new Store.default() : new Store();
} catch (e) {
  console.log('electron-store not available, using in-memory storage');
  // Fallback to in-memory storage
  const memoryStore = {};
  store = {
    get: (key, defaultValue) =>
      Object.prototype.hasOwnProperty.call(memoryStore, key) ? memoryStore[key] : defaultValue,
    set: (key, value) => { memoryStore[key] = value; },
    has: (key) => Object.prototype.hasOwnProperty.call(memoryStore, key),
    delete: (key) => { delete memoryStore[key]; }
  };
}

// Helper function to set dock icon
function setDockIcon() {
  if (process.platform === 'darwin' && app.dock) {
    const { nativeImage } = require('electron');
    const iconPath = path.join(__dirname, 'assets', 'icon.png');
    if (require('fs').existsSync(iconPath)) {
      try {
        const image = nativeImage.createFromPath(iconPath);
        if (!image.isEmpty()) {
          app.dock.setIcon(image);
        }
      } catch (err) {
        console.log('Could not set dock icon:', err.message);
      }
    }
  }
}

// Set app icon for share menu and other system integrations
function setAppIcon() {
  if (process.platform === 'darwin') {
    // For macOS, set the icon that will be used in share sheets and other system UI
    const iconPath = path.join(__dirname, 'assets', 'icon.png');
    if (require('fs').existsSync(iconPath)) {
      try {
        const image = nativeImage.createFromPath(iconPath);
        if (!image.isEmpty()) {
          // This sets the icon for share menu and other system integrations
          app.setName('PortCleaner');
          // Set the app's about panel icon
          app.setAboutPanelOptions({
            applicationName: 'PortCleaner',
            applicationVersion: app.getVersion(),
            copyright: '© 2025 PortCleaner\nSupport: me@minorkeith.com',
            version: app.getVersion(),
            iconPath: iconPath
          });
        }
      } catch (err) {
        console.log('Could not set app icon:', err.message);
      }
    }
  }
}

// Critical system processes that should not be killed
const PROTECTED_PROCESSES = [
  // System critical processes
  'kernel_task', 'launchd', 'systemd', 'init',
  'WindowServer', 'loginwindow', 'csrss.exe', 
  'winlogon.exe', 'services.exe', 'lsass.exe',
  'svchost.exe', 'explorer.exe', 'finder',
  
  // Database services
  'postgres', 'postgresql', 'mysql', 'mysqld', 
  'mongod', 'mongodb', 'redis-server', 'redis',
  
  // Development services
  'docker', 'dockerd', 'containerd',
  'nginx', 'apache', 'httpd'
];

// Critical ports that need extra warning
const CRITICAL_PORTS = {
  22: 'SSH',
  80: 'HTTP',
  443: 'HTTPS',
  3306: 'MySQL',
  5432: 'PostgreSQL',
  27017: 'MongoDB',
  6379: 'Redis'
};

function createWindow() {
  // Determine icon path based on platform
  let iconPath;
  if (process.platform === 'darwin') {
    // For macOS, use PNG for window icon (icns is for app bundle)
    iconPath = path.join(__dirname, 'assets', 'icon.png');
  } else if (process.platform === 'win32') {
    iconPath = path.join(__dirname, 'assets', 'icon.ico');
  } else {
    iconPath = path.join(__dirname, 'assets', 'icon256.png');
  }
  
  // Only set icon if file exists
  const windowConfig = {
    width: 800,
    height: 600,
    minWidth: 640,
    minHeight: 420,
    title: 'PortCleaner',
    show: false, // Start hidden
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false  // Security: keep this false
    }
  };

  // Frameless inset titlebar on macOS — the header is the drag region
  if (process.platform === 'darwin') {
    windowConfig.titleBarStyle = 'hiddenInset';
    windowConfig.trafficLightPosition = { x: 16, y: 16 };
  }
  
  // Add icon if it exists
  if (require('fs').existsSync(iconPath)) {
    windowConfig.icon = iconPath;
  }
  
  mainWindow = new BrowserWindow(windowConfig);

  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  // mainWindow.webContents.openDevTools(); // Developer console disabled for production
  
  // Window stays hidden until user explicitly opens it from tray
  
  // Handle window minimize to tray
  mainWindow.on('minimize', (event) => {
    event.preventDefault();
    mainWindow.hide();
  });
  
  // Handle window close to tray (instead of quitting)
  mainWindow.on('close', (event) => {
    if (!app.isQuitting) {
      event.preventDefault();
      mainWindow.hide();
      // Hide dock icon when window is closed (macOS)
      setDockVisible(app, false);
      updateTrayMenu(); // Update menu label
    }
  });
}

function createPopoverWindow() {
  popoverWindow = new BrowserWindow({
    width: 360,
    height: 470,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#141310' : '#efece6',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  popoverWindow.loadFile(path.join(__dirname, 'popover.html'));

  // Apple HIG transient dismiss: hide on blur unless DevTools are open
  popoverWindow.on('blur', () => {
    if (popoverWindow && !popoverWindow.webContents.isDevToolsOpened()) {
      popoverWindow.hide();
    }
  });

  popoverWindow.on('closed', () => {
    popoverWindow = null;
  });
}

function positionPopoverWindow() {
  if (!popoverWindow || !tray) return;

  const trayBounds = tray.getBounds();
  const windowBounds = popoverWindow.getBounds();
  const display = screen.getDisplayNearestPoint({ x: trayBounds.x, y: trayBounds.y });
  const workArea = display.workArea;

  // Center horizontally under the tray icon and clamp inside workArea
  let x = Math.round(trayBounds.x + (trayBounds.width / 2) - (windowBounds.width / 2));
  const minX = workArea.x + 4;
  const maxX = workArea.x + workArea.width - windowBounds.width - 4;
  if (maxX >= minX) {
    x = Math.min(Math.max(x, minX), maxX);
  } else {
    x = workArea.x;
  }

  // Position below menu bar on macOS / top tray, or above taskbar if tray is at bottom
  const isTrayAtBottom = trayBounds.y > workArea.y + workArea.height / 2;
  let y;
  if (isTrayAtBottom) {
    y = Math.round(trayBounds.y - windowBounds.height - 4);
  } else {
    y = Math.round(Math.max(trayBounds.y + trayBounds.height + 4, workArea.y + 4));
  }

  const minY = workArea.y;
  const maxY = workArea.y + workArea.height - windowBounds.height;
  if (maxY >= minY) {
    y = Math.min(Math.max(y, minY), maxY);
  } else {
    y = workArea.y;
  }

  popoverWindow.setPosition(x, y, false);
}

function togglePopover() {
  if (!popoverWindow) {
    createPopoverWindow();
  }
  if (popoverWindow.isVisible()) {
    popoverWindow.hide();
  } else {
    positionPopoverWindow();
    popoverWindow.show();
    popoverWindow.focus();
    popoverWindow.webContents.send('popover-opened');
  }
}

// Create system tray
function createTray() {
  try {
    console.log('Creating tray icon...');
    const icon = createTrayIcon(process.platform === 'darwin');
    
    if (!icon || icon.isEmpty()) {
      console.error('Failed to create tray icon - icon is empty');
      return;
    }
    
    tray = new Tray(icon);
    
    if (!tray) {
      console.error('Failed to create tray object');
      return;
    }
    
    console.log('Tray created successfully');
    
    updateTrayMenu();
    
    // Set tooltip
    tray.setToolTip(`PortCleaner - Click to open`);
  
    // Left-click opens the fast popover
    tray.on('click', () => {
      togglePopover();
    });

    // Right-click opens the context menu (essential on macOS where setContextMenu intercepts left-click)
    tray.on('right-click', () => {
      if (trayContextMenu) {
        tray.popUpContextMenu(trayContextMenu);
      }
    });
  } catch (error) {
    console.error('Error creating tray:', error);
  }
}

// Update tray menu
function updateTrayMenu() {
  const contextMenu = Menu.buildFromTemplate([
    { 
      label: 'PortCleaner',
      enabled: false
    },
    { type: 'separator' },
    { 
      label: mainWindow?.isVisible() ? 'Hide Window' : 'Show Window', 
      accelerator: 'CommandOrControl+Shift+P',
      click: () => {
        if (!mainWindow) {
          createWindow();
        } else if (mainWindow.isVisible()) {
          mainWindow.hide();
          // Hide dock icon when window is hidden (macOS)
          setDockVisible(app, false);
        } else {
          mainWindow.show();
          mainWindow.focus();
          // Show dock icon when window is visible for better UX (macOS)
          setDockVisible(app, true, { onShow: setDockIcon });
        }
        updateTrayMenu(); // Update menu label
      }
    },
    { 
      label: 'Quick Scan Ports', 
      accelerator: 'CommandOrControl+Shift+S',
      click: async () => {
        await quickScanPorts();
        // Show window with results
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
          // Show dock icon when showing results (macOS)
          setDockVisible(app, true, { onShow: setDockIcon });
        }
        updateTrayMenu(); // Update menu label
      }
    },
    { type: 'separator' },
    {
      label: `Active Ports: ${activePortCount}`,
      enabled: false
    },
    { type: 'separator' },
    {
      label: 'Preferences...',
      accelerator: 'CommandOrControl+,',
      click: () => {
        showPreferences();
      }
    },
    { type: 'separator' },
    { 
      label: 'Quit PortCleaner', 
      accelerator: 'CommandOrControl+Q',
      click: () => {
        app.isQuitting = true;
        app.quit();
      }
    }
  ]);
  
  trayContextMenu = contextMenu;
  if (process.platform !== 'darwin') {
    tray?.setContextMenu(trayContextMenu);
  }
}

// Quick scan function
async function quickScanPorts() {
  try {
    const result = await portManager.getAllPorts();
    const ports = Array.isArray(result)
      ? result
      : (result && Array.isArray(result.ports) ? result.ports : []);
    activePortCount = ports.length;
    
    // Update tray tooltip and menu
    tray?.setToolTip(`PortCleaner - ${activePortCount} active ports`);
    updateTrayMenu();
    
    // Show notification
    const { Notification } = require('electron');
    if (Notification.isSupported()) {
      const notification = new Notification({
        title: 'Port Scan Complete',
        body: `Found ${activePortCount} active ports`,
        icon: createTrayIcon()
      });
      
      notification.on('click', () => {
        mainWindow?.show();
      });
      
      notification.show();
    }
    
    // Send update to renderer if window is open
    if (mainWindow && mainWindow.isVisible()) {
      mainWindow.webContents.send('ports-updated', ports);
    }
    
    return ports;
  } catch (error) {
    console.error('Quick scan error:', error);
    return [];
  }
}

// Create application menu
function createApplicationMenu() {
  const isMac = process.platform === 'darwin';
  
  const template = [
    // App menu (macOS only)
    ...(isMac ? [{
      label: 'PortCleaner',
      submenu: [
        { 
          label: 'About PortCleaner',
          click: () => showAboutDialog()
        },
        { type: 'separator' },
        {
          label: 'Preferences...',
          accelerator: 'CmdOrCtrl+,',
          click: () => showPreferences()
        },
        { type: 'separator' },
        {
          label: 'Services',
          role: 'services',
          submenu: []
        },
        { type: 'separator' },
        {
          label: 'Hide PortCleaner',
          accelerator: 'CmdOrCtrl+H',
          role: 'hide'
        },
        {
          label: 'Hide Others',
          accelerator: 'CmdOrCtrl+Shift+H',
          role: 'hideOthers'
        },
        {
          label: 'Show All',
          role: 'unhide'
        },
        { type: 'separator' },
        {
          label: 'Quit PortCleaner',
          accelerator: 'CmdOrCtrl+Q',
          click: () => {
            app.isQuitting = true;
            app.quit();
          }
        }
      ]
    }] : []),
    
    // File menu
    {
      label: 'File',
      submenu: [
        {
          label: 'Refresh Ports',
          accelerator: 'CmdOrCtrl+R',
          click: () => {
            mainWindow?.webContents.send('refresh-ports');
          }
        },
        {
          label: 'Export Ports...',
          accelerator: 'CmdOrCtrl+E',
          enabled: false, // Future feature
          click: () => {
            // TODO: Implement export functionality
          }
        },
        { type: 'separator' },
        ...(isMac ? [] : [
          {
            label: 'Preferences...',
            accelerator: 'CmdOrCtrl+,',
            click: () => showPreferences()
          },
          { type: 'separator' },
          {
            label: 'Exit',
            click: () => {
              app.isQuitting = true;
              app.quit();
            }
          }
        ])
      ]
    },
    
    // Edit menu
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', role: 'undo' },
        { label: 'Redo', accelerator: 'Shift+CmdOrCtrl+Z', role: 'redo' },
        { type: 'separator' },
        { label: 'Cut', accelerator: 'CmdOrCtrl+X', role: 'cut' },
        { label: 'Copy', accelerator: 'CmdOrCtrl+C', role: 'copy' },
        { label: 'Paste', accelerator: 'CmdOrCtrl+V', role: 'paste' },
        { label: 'Select All', accelerator: 'CmdOrCtrl+A', role: 'selectAll' },
        { type: 'separator' },
        {
          label: 'Find...',
          accelerator: 'CmdOrCtrl+F',
          click: () => {
            mainWindow?.webContents.send('focus-search');
          }
        }
      ]
    },
    
    // View menu
    {
      label: 'View',
      submenu: [
        {
          label: 'Toggle Theme',
          accelerator: 'CmdOrCtrl+T',
          click: () => {
            mainWindow?.webContents.send('toggle-theme');
          }
        },
        { type: 'separator' },
        { label: 'Reload', accelerator: 'CmdOrCtrl+Shift+R', role: 'reload' },
        { label: 'Force Reload', accelerator: 'CmdOrCtrl+Shift+F', role: 'forceReload' },
        { label: 'Toggle Developer Tools', accelerator: 'F12', role: 'toggleDevTools' },
        { type: 'separator' },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', role: 'resetZoom' },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', role: 'zoomIn' },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', role: 'zoomOut' },
        { type: 'separator' },
        { label: 'Toggle Fullscreen', accelerator: 'F11', role: 'togglefullscreen' }
      ]
    },
    
    // Window menu
    {
      label: 'Window',
      submenu: [
        { label: 'Minimize', accelerator: 'CmdOrCtrl+M', role: 'minimize' },
        { label: 'Close', accelerator: 'CmdOrCtrl+W', role: 'close' },
        ...(isMac ? [
          { type: 'separator' },
          { label: 'Bring All to Front', role: 'front' },
          { type: 'separator' },
          { label: 'PortCleaner', accelerator: 'CmdOrCtrl+1', 
            click: () => {
              mainWindow?.show();
              mainWindow?.focus();
            }
          }
        ] : [])
      ]
    },
    
    // Help menu
    {
      label: 'Help',
      role: 'help',
      submenu: [
        {
          label: 'Documentation',
          click: () => {
            shell.openExternal('https://github.com/CHMGhost/portcleaner#readme');
          }
        },
        {
          label: 'Report Issue',
          click: () => {
            shell.openExternal('https://github.com/CHMGhost/portcleaner/issues');
          }
        },
        { type: 'separator' },
        {
          label: 'Keyboard Shortcuts',
          click: () => showKeyboardShortcuts()
        },
        { type: 'separator' },
        ...(isMac ? [] : [
          {
            label: 'About PortCleaner',
            click: () => showAboutDialog()
          }
        ])
      ]
    }
  ];
  
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

// Show About dialog
function showAboutDialog() {
  const version = app.getVersion();
  const electronVersion = process.versions.electron;
  const nodeVersion = process.versions.node;
  
  // Use the app's about panel on macOS for native feel
  if (process.platform === 'darwin') {
    app.showAboutPanel();
  } else {
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'About PortCleaner',
      message: 'PortCleaner',
      detail: `Version: ${version}\n` +
              `A modern port management utility for developers.\n\n` +
              `Engine: v${electronVersion}\n` +
              `Node: ${nodeVersion}\n\n` +
              `© 2025 PortCleaner. All rights reserved.\n` +
              `Support: me@minorkeith.com`,
      buttons: ['OK'],
      icon: nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon256.png'))
    });
  }
}

// Show Preferences window
function showPreferences() {
  if (preferencesWindow) {
    preferencesWindow.focus();
    return;
  }
  
  preferencesWindow = new BrowserWindow({
    width: 600,
    height: 400,
    parent: mainWindow,
    modal: false,
    show: false,
    title: 'Preferences',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1a1a1a' : '#f5f5f5',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  
  // Load preferences HTML (to be created)
  preferencesWindow.loadFile(path.join(__dirname, 'preferences.html'));
  
  preferencesWindow.once('ready-to-show', () => {
    preferencesWindow.show();
  });
  
  preferencesWindow.on('closed', () => {
    preferencesWindow = null;
  });
}

// Show keyboard shortcuts
function showKeyboardShortcuts() {
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'Keyboard Shortcuts',
    message: 'Keyboard Shortcuts',
    detail: `Main Shortcuts:\n` +
            `⌘F / Ctrl+F - Focus search\n` +
            `⌘R / Ctrl+R - Refresh ports\n` +
            `⌘T / Ctrl+T - Toggle theme\n` +
            `⌘, / Ctrl+, - Open preferences\n` +
            `⌘Q / Ctrl+Q - Quit application\n\n` +
            `Port Actions:\n` +
            `Enter - Stop selected port\n` +
            `/ - Quick search\n` +
            `Escape - Clear search\n` +
            `A - Toggle auto-refresh`,
    buttons: ['OK']
  });
}



// Set app icon early for share menu
setAppIcon();

app.whenReady().then(async () => {
  console.log('App is ready, creating tray and window...');
  
  // Update app launch stats
  const stats = store.get('usageStats', {});
  stats.appLaunches = (stats.appLaunches || 0) + 1;
  store.set('usageStats', stats);
  store.set('sessionStart', Date.now());
  
  // Set initial dock icon and app icon again
  setDockIcon();
  setAppIcon();
  
  // Create application menu
  createApplicationMenu();
  
  // Create tray first so app has menu bar presence immediately
  createTray();
  createWindow();
  createPopoverWindow();

  // Register global shortcut to toggle popover
  try {
    globalShortcut.register('CommandOrControl+Shift+P', () => {
      togglePopover();
    });
  } catch (err) {
    console.error('Failed to register global shortcut:', err);
  }

  // Set protected processes on the manager-level guard
  portManager.setProtectedProcesses(PROTECTED_PROCESSES);

  // Show window based on preferences
  const prefs = store.get('preferences', {});
  const isFirstRun = !store.has('hasSeenApp');
  
  setTimeout(() => {
    if (mainWindow && !mainWindow.isVisible()) {
      if (isFirstRun) {
        store.set('hasSeenApp', true);
        console.log('Showing main window for first run...');
        mainWindow.show();
        mainWindow.focus();
      } else if (!prefs.startMinimized) {
        console.log('Showing main window (startMinimized is false)...');
        mainWindow.show();
        mainWindow.focus();
      }
    }
  }, 500);
  
  // Hide dock for menu-bar app behavior (no permanent Dock icon)
  setDockVisible(app, false);
  
  // Do an initial quick scan after a short delay
  setTimeout(() => {
    quickScanPorts();
  }, 2000);
});

// Don't quit when all windows are closed (keep running in tray)
app.on('window-all-closed', (event) => {
  // Prevent the app from quitting
  event.preventDefault();
});

app.on('before-quit', () => {
  // Track app quit
  
  // Update total usage time
  const stats = store.get('usageStats', {});
  const sessionStart = store.get('sessionStart', Date.now());
  const sessionDuration = Date.now() - sessionStart;
  stats.totalUsageTime = (stats.totalUsageTime || 0) + sessionDuration;
  store.set('usageStats', stats);
  
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

// Handle IPC calls from renderer
ipcMain.handle('get-port-info', async (event, port) => {
  try {
    const info = await portManager.getPortInfo(port);
    return { success: true, data: info };
  } catch (error) {
    console.error('Error getting port info:', error);
    return { success: false, error: error.message };
  }
});

// Server-side protection validation
function validateProcessProtection(pid, processName, port) {
  const validation = {
    isProtected: false,
    protectionLevel: 'none', // none, warning, critical
    reasons: [],
    canOverride: true
  };
  
  // Check critical system processes (cannot be killed)
  const CRITICAL_SYSTEM_PROCESSES = [
    'kernel_task', 'launchd', 'systemd', 'init', 
    'System', 'Registry', 'smss.exe', 'csrss.exe'
  ];
  
  if (CRITICAL_SYSTEM_PROCESSES.some(proc =>
    matchesProcessName(processName, proc))) {
    validation.isProtected = true;
    validation.protectionLevel = 'critical';
    validation.canOverride = false;
    validation.reasons.push('Core operating system process');
    validation.reasons.push('Killing this will crash your system');
    return validation;
  }
  
  // Check protected services (can be overridden with warnings)
  if (PROTECTED_PROCESSES.some(proc =>
    matchesProcessName(processName, proc))) {
    validation.isProtected = true;
    validation.protectionLevel = 'warning';
    validation.canOverride = true;
    
    // Add specific reasons
    if (['postgres', 'mysql', 'mongod', 'redis'].some(p =>
      matchesProcessName(processName, p))) {
      validation.reasons.push('Database service');
      validation.reasons.push('May cause data corruption');
    } else if (['docker', 'nginx', 'apache'].some(p =>
      matchesProcessName(processName, p))) {
      validation.reasons.push('Critical service');
      validation.reasons.push('Other services depend on this');
    }
  }
  
  // Check system ports (ports < 1024)
  if (port && port < 1024) {
    validation.isProtected = true;
    validation.protectionLevel = validation.protectionLevel === 'critical' ? 'critical' : 'warning';
    validation.reasons.push(`System port (${port})`);
    validation.reasons.push('Requires elevated privileges');
  }
  
  // Check critical service ports
  if (CRITICAL_PORTS[port]) {
    validation.isProtected = true;
    validation.protectionLevel = validation.protectionLevel === 'critical' ? 'critical' : 'warning';
    validation.reasons.push(`${CRITICAL_PORTS[port]} service port`);
  }
  
  validation.message = validation.reasons.join('\n');
  return validation;
}

// Handle stop process request
async function handleStopProcess(pid, processName, port, forceStop = false, skipDialog = false) {
  console.log('Stop process requested:', { pid, processName, port, forceStop, skipDialog });
  try {
    // Server-side protection validation
    const protection = validateProcessProtection(pid, processName, port);
    
    // Block critical processes that cannot be killed
    if (protection.protectionLevel === 'critical' && !protection.canOverride) {
      if (!skipDialog) {
        await dialog.showMessageBox(mainWindow, {
          type: 'error',
          buttons: ['OK'],
          title: 'Cannot Stop Process',
          message: `${processName} cannot be stopped`,
          detail: `This is a critical system process that cannot be stopped:\n\n${protection.message}`
        });
      }
      
      return { 
        success: false, 
        error: 'Process is protected',
        protection: protection
      };
    }
    
    if (protection.isProtected && !forceStop && !skipDialog) {
      // Show confirmation for protected processes
      const result = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: 'Protected Process',
        message: `${processName} is a protected process`,
        detail: protection.message + '\n\nAre you sure you want to stop it?',
        buttons: ['Cancel', 'Stop Process'],
        defaultId: 0,
        cancelId: 0
      });
      
      if (result.response === 0) {
        return { success: false, error: 'User cancelled', cancelled: true };
      }
    }
    
    // Route termination through portManager
    const killResult = await portManager.killProcess(pid, processName, { force: forceStop, allowProtected: true });
    
    // Update usage stats on successful kill
    if (killResult.success) {
      const stats = store.get('usageStats', {});
      stats.processesKilled = (stats.processesKilled || 0) + 1;
      store.set('usageStats', stats);
    }
    
    return killResult;
  } catch (error) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message };
  }
}

ipcMain.handle('stop-process', async (event, pid, processName, port, forceStop = false, skipDialog = false) => {
  return handleStopProcess(pid, processName, port, forceStop, skipDialog);
});

ipcMain.handle('open-main-window', () => {
  popoverWindow?.hide();
  if (!mainWindow) {
    createWindow();
  }
  mainWindow.show();
  mainWindow.focus();
  setDockVisible(app, true, { onShow: setDockIcon });
  updateTrayMenu();
  return { success: true };
});

ipcMain.handle('hide-popover', () => {
  popoverWindow?.hide();
  return { success: true };
});

ipcMain.handle('open-port-url', async (event, port) => {
  const validPort = parseValidPort(port);
  if (!validPort) {
    return { success: false, error: 'Invalid port' };
  }
  try {
    await shell.openExternal('http://localhost:' + validPort);
    return { success: true };
  } catch (error) {
    console.error('Error opening port URL:', error);
    return { success: false, error: error.message };
  }
});



ipcMain.handle('get-all-ports', async (event) => {
  try {
    const result = await portManager.getAllPorts();
    
    // Check if it's an error response
    if (result.error) {
      console.error('Port scan error:', result.error);
      return { 
        success: false, 
        error: result.error,
        errorType: result.errorType || 'UNKNOWN_ERROR',
        userMessage: result.userMessage || 'Unable to scan ports',
        data: [] 
      };
    }
    
    // Handle different result formats
    let ports = [];
    let isLimited = false;
    let limitedMessage = null;
    
    if (Array.isArray(result)) {
      // Simple array of ports
      ports = result;
    } else if (result.ports) {
      // Object with ports array
      ports = result.ports;
      isLimited = result.limited || false;
      limitedMessage = result.userMessage;
    } else {
      // Empty result
      ports = [];
    }
    
    // Enrich with CPU/Memory stats only for ports that don't already have them
    const enrichedPorts = await Promise.all(ports.map(async (port) => {
      if (port.cpu !== undefined && port.memory !== undefined) {
        return port;
      }
      const stats = await portManager.getProcessStats(port.pid);
      return {
        ...port,
        cpu: stats.cpu || '0',
        memory: stats.memory || '0 KB'
      };
    }));
    
    // Update tray with port count
    activePortCount = enrichedPorts.length;
    tray?.setToolTip(`PortCleaner - ${activePortCount} active ports`);
    updateTrayMenu();
    
    // Update usage stats
    const stats = store.get('usageStats', {});
    stats.portsScanned = (stats.portsScanned || 0) + enrichedPorts.length;
    stats.lastUsed = Date.now();
    store.set('usageStats', stats);
    
    
    return { 
      success: true, 
      data: enrichedPorts,
      limited: isLimited,
      limitedMessage: limitedMessage
    };
  } catch (error) {
    console.error('Error getting all ports:', error);
    return { 
      success: false, 
      error: error.message,
      errorType: 'UNKNOWN_ERROR',
      userMessage: 'An unexpected error occurred',
      data: [] 
    };
  }
});


// System requirement checks
ipcMain.handle('check-system-requirements', async () => {
  const { exec } = require('child_process');
  const { promisify } = require('util');
  const execAsync = promisify(exec);
  
  const result = {
    hasPermissions: true,
    hasCommands: true, 
    isConnected: true
  };
  
  // Check for required commands
  try {
    if (process.platform === 'win32') {
      await execAsync('where netstat');
    } else {
      await execAsync('which lsof');
    }
  } catch (error) {
    result.hasCommands = false;
  }
  
  // Check for admin/sudo permissions (simplified check)
  try {
    if (process.platform === 'win32') {
      // Windows permission check
      const isAdmin = process.env.USERNAME === 'Administrator';
      result.hasPermissions = isAdmin || true; // Allow non-admin with warning
    } else {
      // Unix permission check - try to read a protected port
      await execAsync('lsof -i:1 2>/dev/null || true');
    }
  } catch (error) {
    // If command fails, we might need permissions
    result.hasPermissions = true; // Allow with limited functionality
  }
  
  // Check network connectivity
  try {
    const { net } = require('electron');
    result.isConnected = net.online;
  } catch (error) {
    result.isConnected = true; // Assume connected if check fails
  }
  
  return result;
});

ipcMain.handle('request-admin-permissions', async () => {
  try {
    if (process.platform === 'darwin' || process.platform === 'linux') {
      // On macOS/Linux, we'd need to restart with sudo
      const result = await dialog.showMessageBox(mainWindow, {
        type: 'info',
        buttons: ['OK'],
        title: 'Administrator Privileges Required',
        message: 'PortCleaner needs to be run with administrator privileges',
        detail: 'Please restart the application with sudo:\nsudo npm start\n\nOr use the packaged app with admin rights.'
      });
      return { success: false };
    } else if (process.platform === 'win32') {
      // On Windows, request elevation
      const result = await dialog.showMessageBox(mainWindow, {
        type: 'info',
        buttons: ['OK'],
        title: 'Administrator Privileges Required', 
        message: 'Please run PortCleaner as Administrator',
        detail: 'Right-click the application and select "Run as administrator"'
      });
      return { success: false };
    }
  } catch (error) {
    console.error('Permission request error:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('check-connection', async () => {
  try {
    const { net } = require('electron');
    return { connected: net.online };
  } catch (error) {
    return { connected: true }; // Assume connected if check fails
  }
});

ipcMain.handle('check-system-commands', async () => {
  const { exec } = require('child_process');
  const { promisify } = require('util');
  const execAsync = promisify(exec);
  
  try {
    if (process.platform === 'win32') {
      await execAsync('where netstat');
    } else {
      await execAsync('which lsof');
    }
    return { available: true };
  } catch (error) {
    return { available: false };
  }
});

// Preferences handlers
ipcMain.handle('open-preferences', () => {
  showPreferences();
});

ipcMain.handle('get-preferences', () => {
  return { ...DEFAULT_PREFERENCES, ...store.get('preferences', {}) };
});

ipcMain.handle('save-preferences', (event, prefs) => {
  const incoming = prefs && typeof prefs === 'object' && !Array.isArray(prefs) ? prefs : {};
  const merged = { ...store.get('preferences', DEFAULT_PREFERENCES), ...incoming };
  store.set('preferences', merged);
  
  // Apply preferences that need immediate action
  if (merged.launchAtStartup !== undefined) {
    app.setLoginItemSettings({
      openAtLogin: merged.launchAtStartup
    });
  }
  
  // Send preferences update to renderer and popover
  mainWindow?.webContents.send('preferences-updated', merged);
  popoverWindow?.webContents.send('preferences-updated', merged);
  
  return { success: true };
});

ipcMain.handle('reset-preferences', () => {
  store.delete('preferences');
  mainWindow?.webContents.send('preferences-updated', { ...DEFAULT_PREFERENCES });
  popoverWindow?.webContents.send('preferences-updated', { ...DEFAULT_PREFERENCES });
  return { success: true };
});

ipcMain.handle('export-settings', async () => {
  const { dialog } = require('electron');
  const fs = require('fs').promises;
  
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Settings',
    defaultPath: 'portcleaner-settings.json',
    filters: [
      { name: 'JSON', extensions: ['json'] }
    ]
  });
  
  if (!result.canceled) {
    const settings = store.get('preferences', {});
    await fs.writeFile(result.filePath, JSON.stringify(settings, null, 2));
    return { success: true };
  }
  
  return { success: false, canceled: true };
});

ipcMain.handle('import-settings', async () => {
  const { dialog } = require('electron');
  const fs = require('fs').promises;
  
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Import Settings',
    filters: [
      { name: 'JSON', extensions: ['json'] }
    ],
    properties: ['openFile']
  });
  
  if (!result.canceled && result.filePaths.length > 0) {
    try {
      const content = await fs.readFile(result.filePaths[0], 'utf8');
      const settings = JSON.parse(content);
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        return { success: false, error: 'Invalid settings format: expected a JSON object' };
      }
      const merged = { ...DEFAULT_PREFERENCES, ...store.get('preferences', {}), ...settings };
      store.set('preferences', merged);
      
      // Apply settings
      if (merged.launchAtStartup !== undefined) {
        app.setLoginItemSettings({
          openAtLogin: merged.launchAtStartup
        });
      }
      
      // Broadcast updated preferences to renderer and popover
      mainWindow?.webContents.send('preferences-updated', merged);
      popoverWindow?.webContents.send('preferences-updated', merged);
      
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }
  
  return { success: false, canceled: true };
});

// Notification handlers
ipcMain.handle('show-notification', async (event, title, body, type = 'info') => {
  try {
    // Check if notifications are enabled in preferences
    const prefs = store.get('preferences', {});
    if (prefs.showNotifications === false) {
      return { success: false, reason: 'notifications_disabled' };
    }
    
    // Check if Electron notifications are supported
    const { Notification } = require('electron');
    if (!Notification.isSupported()) {
      return { success: false, reason: 'not_supported' };
    }
    
    // Create notification
    const notification = new Notification({
      title: title,
      body: body,
      icon: createTrayIcon(),
      silent: type === 'info' // Don't play sound for info notifications
    });
    
    // Handle notification click - show window
    notification.on('click', () => {
      if (mainWindow) {
        if (!mainWindow.isVisible()) {
          mainWindow.show();
        }
        mainWindow.focus();
        // Show dock icon when bringing window to front (macOS)
        setDockVisible(app, true, { onShow: setDockIcon });
      }
    });
    
    notification.show();
    return { success: true };
  } catch (error) {
    console.error('Error showing notification:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('is-window-focused', () => {
  return mainWindow ? mainWindow.isFocused() : false;
});