const electron = require('electron');
if (typeof electron === 'string') {
  const { spawn } = require('child_process');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [require('path').resolve(__dirname, '..'), ...process.argv.slice(2)], {
    env,
    detached: true,
    stdio: 'ignore'
  });
  child.unref();
  process.exit(0);
}

const { app, BrowserWindow, Menu, clipboard, shell, dialog, ipcMain, screen, nativeImage } = electron;
const path = require('path');
const { startServer, resetAppState } = require('../src/server');
const { stopAll } = require('../src/manager');
const {
  getHwid,
  verifyLicense,
  checkSavedLicense,
  checkActiveSession,
  clearSavedLicense,
  getSessionInfo
} = require('../src/keyauth');

const { DownloadQueue } = require('../src/downloads');
const { DownloadProvider } = require('./download-provider');
const { ReelDiscovery } = require('./reel-discovery');
const discovery = new ReelDiscovery();
const fs = require('node:fs');
let downloads;
const provider = new DownloadProvider();
const APP_ICON_PATH = path.join(__dirname, '../gui/app-icon.png');
const appIcon = nativeImage.createFromPath(APP_ICON_PATH);

if (process.platform === 'win32') {
  app.setAppUserModelId('com.luminoustech.fbcreatortools');
}

app.on('browser-window-created', (_event, win) => {
  if (process.platform === 'win32' && !appIcon.isEmpty()) win.setIcon(appIcon);
});

app.on('web-contents-created', (_event, contents) => {
  contents.on('context-menu', (_menuEvent, params) => {
    const win = BrowserWindow.fromWebContents(contents);
    if (!win || win.isDestroyed()) return;

    const flags = params.editFlags || {};
    const template = [];

    if (params.isEditable) {
      const hasClipboardText = Boolean(clipboard.readText());
      template.push(
        { label: 'Undo', role: 'undo', accelerator: 'CmdOrCtrl+Z', enabled: !!flags.canUndo },
        { label: 'Redo', role: 'redo', accelerator: 'CmdOrCtrl+Y', enabled: !!flags.canRedo },
        { type: 'separator' },
        { label: 'Cut', role: 'cut', accelerator: 'CmdOrCtrl+X', enabled: !!flags.canCut },
        { label: 'Copy', role: 'copy', accelerator: 'CmdOrCtrl+C', enabled: !!flags.canCopy },
        { label: 'Paste', role: 'paste', accelerator: 'CmdOrCtrl+V', enabled: !!(flags.canPaste || hasClipboardText) },
        { label: 'Delete', role: 'delete', enabled: !!flags.canDelete },
        { type: 'separator' },
        { label: 'Select All', role: 'selectAll', accelerator: 'CmdOrCtrl+A', enabled: flags.canSelectAll !== false }
      );
    } else if (params.selectionText && params.selectionText.trim()) {
      template.push(
        { label: 'Copy', role: 'copy', accelerator: 'CmdOrCtrl+C' },
        { label: 'Select All', role: 'selectAll', accelerator: 'CmdOrCtrl+A' }
      );
    }

    if (template.length > 0) {
      Menu.buildFromTemplate(template).popup({ window: win });
    }
  });
});

let mainWindow = null;
let floatingWindow = null;
let floatingBoundsPos = null;
let serverHandle = null;
const LICENSE_OPTIONAL = true;
let licenseVerified = false;
let lastLicenseError = '';
let licenseHeartbeatTimer = null;

function stopHeartbeat() {
  if (licenseHeartbeatTimer) {
    clearInterval(licenseHeartbeatTimer);
    licenseHeartbeatTimer = null;
  }
}

function startHeartbeat() {
  stopHeartbeat();
  licenseHeartbeatTimer = setInterval(async () => {
    if (!licenseVerified) return;
    const check = await checkActiveSession();
    if (!check.ok) {
      licenseVerified = false;
      lastLicenseError = check.message || 'License revoked or expired.';
      stopHeartbeat();
      try { await stopAll(); } catch {}
      if (serverHandle && serverHandle.server) {
        try { serverHandle.server.close(); } catch {}
        serverHandle = null;
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadFile(path.join(__dirname, '../gui/license.html')).catch(() => {});
      }
    }
  }, 10 * 60 * 1000);
}

async function boot() {
  let folder = path.join(app.getPath('downloads'), 'Luminous Tech');
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'download-settings.json'), 'utf8'));
    if (typeof saved.folder === 'string' && path.isAbsolute(saved.folder)) folder = saved.folder;
  } catch {}
  downloads = new DownloadQueue({ folder, collect: (...args) => discovery.collect(...args), resolve: (...args) => provider.resolve(...args) });
  serverHandle = await startServer(Number(process.env.PORT || 8899));
}

function createWindow() {
  let winWidth = 1090;
  let winHeight = 690;
  try {
    const workArea = screen.getPrimaryDisplay().workAreaSize;
    winWidth = Math.min(workArea.width - 28, Math.max(960, Math.round(workArea.width * 0.71)));
    winHeight = Math.min(workArea.height - 20, Math.max(620, Math.round(workArea.height * 0.85)));
  } catch {}

  mainWindow = new BrowserWindow({
    width: winWidth,
    height: winHeight,
    minWidth: 520,
    minHeight: 420,
    center: true,
    icon: !appIcon.isEmpty() ? appIcon : APP_ICON_PATH,
    backgroundColor: '#090d16',
    ...(process.platform === 'win32' ? {
      titleBarStyle: 'hidden'
    } : {}),
    title: 'Luminous Tech',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  // Instantly display local splash screen (0ms wait, no network!)
  mainWindow.loadFile(path.join(__dirname, '../gui/splash.html')).catch(() => {});

  for (const event of ['maximize', 'unmaximize']) mainWindow.on(event, () => {
    mainWindow.webContents.send('window-state', { maximized: mainWindow.isMaximized() });
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    if (floatingWindow && !floatingWindow.isDestroyed()) {
      try { floatingWindow.close(); } catch {}
    }
    floatingWindow = null;
  });
}

function createOrShowFloatingWindow() {
  if (!licenseVerified || !serverHandle) return false;
  if (floatingWindow && !floatingWindow.isDestroyed()) {
    floatingWindow.setAlwaysOnTop(true, 'floating');
    floatingWindow.showInactive();
    return true;
  }
  const winW = 462;
  const winH = 82;
  let x = floatingBoundsPos?.x;
  let y = floatingBoundsPos?.y;
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    try {
      const wa = screen.getPrimaryDisplay().workArea;
      x = wa.x + Math.round((wa.width - winW) / 2);
      y = wa.y + wa.height - winH - 18;
    } catch {
      x = 500;
      y = 650;
    }
  }
  floatingWindow = new BrowserWindow({
    width: winW,
    height: winH,
    x,
    y,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  floatingWindow.setAlwaysOnTop(true, 'floating');
  floatingWindow.loadURL(`http://127.0.0.1:${serverHandle.port}/floating-pause.html`);
  floatingWindow.on('moved', () => {
    if (!floatingWindow || floatingWindow.isDestroyed()) return;
    const [fx, fy] = floatingWindow.getPosition();
    floatingBoundsPos = { x: fx, y: fy };
  });
  floatingWindow.on('closed', () => { floatingWindow = null; });
  return true;
}

function loadLicenseScreen() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.loadFile(path.join(__dirname, '../gui/license.html')).catch(() => {});
}

let mainAppNavBound = false;
function loadMainApp() {
  if (!licenseVerified) return loadLicenseScreen();
  if (!mainWindow || mainWindow.isDestroyed() || !serverHandle) return;
  const appUrl = `http://127.0.0.1:${serverHandle.port}`;
  mainWindow.loadURL(appUrl);
  if (!mainAppNavBound) {
    mainAppNavBound = true;
    mainWindow.webContents.on('will-navigate', (event, url) => {
      if (url.startsWith('file://') && url.endsWith('/license.html')) return;
      if (new URL(url).origin !== appUrl) event.preventDefault();
    });
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) shell.openExternal(url).catch(() => {});
      return { action: 'deny' };
    });
  }
}

let restartingApp = false;
ipcMain.handle('app-restart', async (event) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
    throw new Error('Untrusted restart request');
  }
  if (restartingApp) return { ok: true, busy: true };
  restartingApp = true;
  try {
    console.log('[App] Full clean reload requested from UI...');
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadFile(path.join(__dirname, '../gui/splash.html')).catch(() => {});
    }
    await resetAppState().catch(() => {});
    try { await downloads?.close(); } catch {}
    if (serverHandle && serverHandle.server) {
      await new Promise((resolve) => {
        try { serverHandle.server.close(() => resolve()); } catch { resolve(); }
        setTimeout(resolve, 1500);
      });
      serverHandle = null;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.webContents.session.clearCache().catch(() => {});
    }
    await boot();
    if (licenseVerified) {
      loadMainApp();
    } else {
      loadLicenseScreen();
    }
    console.log('[App] Workspace reloaded cleanly.');
    return { ok: true };
  } finally {
    restartingApp = false;
  }
});

ipcMain.handle('window-control', (event, action) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) return;
  if (action === 'minimize') mainWindow.minimize();
  else if (action === 'maximize') {
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  } else if (action === 'close') { mainWindow.close(); return; }
  return { maximized: mainWindow.isMaximized() };
});

ipcMain.handle('floating-control', (event, action) => {
  const fromMain = event.sender === mainWindow?.webContents && event.senderFrame === mainWindow.webContents.mainFrame;
  const fromFloating = event.sender === floatingWindow?.webContents && event.senderFrame === floatingWindow.webContents.mainFrame;
  if (!fromMain && !fromFloating) return { ok: false };

  if (action === 'show') {
    return { ok: createOrShowFloatingWindow(), visible: true };
  }
  if (action === 'hide') {
    if (floatingWindow && !floatingWindow.isDestroyed()) floatingWindow.hide();
    return { ok: true, visible: false };
  }
  if (action === 'toggle') {
    if (floatingWindow && !floatingWindow.isDestroyed() && floatingWindow.isVisible()) {
      floatingWindow.hide();
      return { ok: true, visible: false };
    }
    return { ok: createOrShowFloatingWindow(), visible: true };
  }
  if (action === 'ip-alert') {
    createOrShowFloatingWindow();
    if (floatingWindow && !floatingWindow.isDestroyed()) {
      floatingWindow.setAlwaysOnTop(true, 'screen-saver');
      floatingWindow.showInactive();
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.flashFrame(true); } catch {}
    }
    try {
      if (electron.Notification && electron.Notification.isSupported()) {
        const n = new electron.Notification({
          title: '⚠️ IP Blocked — Auto-Paused!',
          body: 'Facebook IP ব্লক ধরা পড়েছে। নতুন IP/নেটওয়ার্ক কানেক্ট করে ▶️ Resume চাপুন — সব আনইউজড নাম্বার নিরাপদ আছে।'
        });
        n.on('click', () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
          }
        });
        n.show();
      }
    } catch {}
    return { ok: true, visible: true };
  }
  if (action === 'focus-main') {
    if (mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.flashFrame(false); } catch {}
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    return { ok: true };
  }
  return { ok: false };
});

ipcMain.handle('pick-video', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Reels videos',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Videos', extensions: ['mp4', 'mov', 'webm', 'mkv', 'avi'] }]
  });
  if (res.canceled || !res.filePaths.length) return [];
  return res.filePaths;
});

ipcMain.handle('pick-folder', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Video Folder for Auto-Pilot Campaign',
    properties: ['openDirectory']
  });
  if (res.canceled || !res.filePaths.length) return null;
  return res.filePaths[0];
});

ipcMain.handle('open-external', (event, url) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('Untrusted open request');
  if (typeof url !== 'string' || !/^https?:\/\//.test(url)) throw new Error('Invalid URL');
  shell.openExternal(url).catch(() => {});
});

// Only the trusted app renderer can manage local download files.
function downloadHandler(name, callback) {
  ipcMain.handle(name, (event, ...args) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('Untrusted download request');
    return callback(...args);
  });
}
downloadHandler('downloads-status', () => downloads.status());
downloadHandler('downloads-start', options => downloads.start(options));
downloadHandler('downloads-cancel', id => downloads.cancel(id));
downloadHandler('downloads-verify', sourceUrl => downloads.preparing ? discovery.show(sourceUrl) : provider.show());
downloadHandler('downloads-folder', async () => {
  if (downloads.status().active) throw new Error('Finish or cancel downloads before changing the folder.');
  const result = await dialog.showOpenDialog(mainWindow, { title: 'Save downloaded videos', defaultPath: downloads.folder, properties: ['openDirectory', 'createDirectory'] });
  if (!result.canceled && result.filePaths[0] && !downloads.status().active) {
    downloads.folder = result.filePaths[0];
    fs.writeFileSync(path.join(app.getPath('userData'), 'download-settings.json'), JSON.stringify({ folder: downloads.folder }));
  }
  return downloads.status();
});
downloadHandler('downloads-open', async id => {
  if (id) {
    const task = downloads.tasks.find(t => t.id === id && t.state === 'completed');
    if (!task || !fs.existsSync(task.file)) throw new Error('Downloaded file is no longer available.');
    shell.showItemInFolder(task.file);
  } else {
    fs.mkdirSync(downloads.folder, { recursive: true });
    const error = await shell.openPath(downloads.folder);
    if (error) throw new Error(error);
  }
});

ipcMain.handle('keyauth-status', (event) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
    throw new Error('Untrusted request');
  }
  return {
    verified: licenseVerified,
    optional: LICENSE_OPTIONAL,
    hwid: getHwid(),
    error: lastLicenseError,
    session: getSessionInfo()
  };
});

ipcMain.handle('keyauth-skip', async (event) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
    throw new Error('Untrusted request');
  }
  if (!LICENSE_OPTIONAL) {
    return { ok: false, message: 'License key activation is currently required.' };
  }
  licenseVerified = true;
  lastLicenseError = '';
  stopHeartbeat();
  if (!serverHandle) {
    await boot();
  }
  loadMainApp();
  return { ok: true, optional: true };
});

ipcMain.handle('keyauth-activate', async (event, rawKey) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
    throw new Error('Untrusted request');
  }
  const res = await verifyLicense(rawKey);
  if (!res.ok) {
    licenseVerified = false;
    lastLicenseError = res.message || 'Invalid license';
    return res;
  }
  licenseVerified = true;
  lastLicenseError = '';
  if (!serverHandle) {
    await boot();
  }
  startHeartbeat();
  loadMainApp();
  return { ok: true, session: res.session };
});

ipcMain.handle('keyauth-deactivate', async (event) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
    throw new Error('Untrusted request');
  }
  licenseVerified = false;
  lastLicenseError = '';
  stopHeartbeat();
  clearSavedLicense();
  try { await stopAll(); } catch {}
  if (serverHandle && serverHandle.server) {
    try { serverHandle.server.close(); } catch {}
    serverHandle = null;
  }
  loadLicenseScreen();
  return { ok: true };
});

const primaryInstance = !app.isPackaged || app.requestSingleInstanceLock();
if (!primaryInstance) {
  app.quit();
} else {
  app.whenReady().then(async () => {
    // 1. Immediately create window and show splash screen (no blank black window!)
    createWindow();

    // 2. Verify KeyAuth license online (HWID locked) BEFORE starting app server
    const auth = await checkSavedLicense();
    if (auth.ok) {
      licenseVerified = true;
      lastLicenseError = '';
      await boot();
      startHeartbeat();
      loadMainApp();
    } else {
      licenseVerified = false;
      lastLicenseError = auth.noKey ? '' : (auth.message || 'License check failed.');
      loadLicenseScreen();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
        if (licenseVerified) loadMainApp();
        else loadLicenseScreen();
      }
    });
  }).catch((err) => {
    fs.writeFileSync(path.join(__dirname, '..', 'electron-error.log'), (err && (err.stack || err.message)) || String(err));
    dialog.showErrorBox('Unable to start Luminous Tech', err.message);
    app.quit();
  });
}

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

let quitting = false;
app.on('before-quit', async (event) => {
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  stopHeartbeat();
  try {
    if (floatingWindow && !floatingWindow.isDestroyed()) floatingWindow.close();
    await downloads?.close();
    await stopAll();
  } catch (e) {}
  if (serverHandle && serverHandle.server) {
    try { serverHandle.server.close(); } catch (e) {}
  }
  app.quit();
});
