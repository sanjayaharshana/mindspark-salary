const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createServer } = require('./server');

// Release builds add serverUrl to package.json (see .github/workflows/build-electron.yml).
const DEFAULT_SERVER = require('./package.json').serverUrl || 'http://localhost:8000';
const PARTITION = 'persist:mindspark';
const isMac = process.platform === 'darwin';
const TITLE_BAR = 40; // matches --titlebar in styles.css

// Lists whose add and edit forms are on the website.
const FORMS = {
  brands: 'clients',
  reporters: 'reporters',
  officers: 'officers',
  coordinators: 'coordinators',
  promoters: 'promoters',
  positions: 'promoter-positions',
  jobs: 'jobs',
};

let mainWindow;
let server;

// ---- Settings -------------------------------------------------------------

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function readServerUrl() {
  try {
    return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')).serverUrl || DEFAULT_SERVER;
  } catch {
    return DEFAULT_SERVER;
  }
}

let serverUrl;

function saveServerUrl(value) {
  const text = String(value).trim();
  let url;
  try {
    const isLocal = /^(localhost|127\.|10\.|192\.168\.)/i.test(text);
    url = new URL(/^https?:\/\//i.test(text) ? text : `${isLocal ? 'http' : 'https'}://${text}`);
  } catch {
    throw new Error(`That server address isn't valid. Use something like ${DEFAULT_SERVER}.`);
  }
  serverUrl = url.origin;
  fs.writeFileSync(settingsFile(), JSON.stringify({ serverUrl }, null, 2));
}

// ---- Windows --------------------------------------------------------------

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1100,
    minHeight: 620,
    show: false,
    title: 'MindSpark Salary',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#22233a' : '#ffffff',
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    trafficLightPosition: { x: 14, y: 14 },
    ...(isMac ? {} : {
      titleBarOverlay: nativeTheme.shouldUseDarkColors
        ? { color: '#22233a', symbolColor: '#e2e4f0', height: TITLE_BAR }
        : { color: '#ffffff', symbolColor: '#1f2937', height: TITLE_BAR },
    }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-prevent-unload', (event) => { // closing with unsaved edits
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      message: 'Close without saving?',
      detail: 'Your changes to this salary sheet will be lost.',
      buttons: ['Keep editing', 'Close without saving'],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 1) event.preventDefault();
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

// The website itself, already signed in.
function openWebsite(pathname) {
  const onServer = (url) => {
    try { return new URL(url).origin === serverUrl; } catch { return false; }
  };
  const webPreferences = { partition: PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true };

  const win = new BrowserWindow({ width: 1280, height: 840, title: 'MindSpark', webPreferences });
  win.webContents.on('will-navigate', (event, url) => {
    if (!onServer(url)) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (onServer(url)) return { action: 'allow', overrideBrowserWindowOptions: { webPreferences } };
    if (/^https:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('closed', () => mainWindow?.webContents.send('website-closed'));
  win.loadURL(new URL(pathname, serverUrl).href);
}

// ---- Requests from the window ---------------------------------------------

// Errors lose their fields crossing IPC, so every reply is { ok, data } or { ok, code, message }.
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (event.sender !== mainWindow?.webContents) return { ok: false, code: 'failed', message: 'Not allowed.' };
    try {
      return { ok: true, data: await fn(...args) };
    } catch (error) {
      return { ok: false, code: error.code || 'failed', message: error.message };
    }
  });
}

const toId = (value) => {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new Error('Invalid id.');
  return id;
};

const toList = (value) => {
  if (!Object.hasOwn(FORMS, value)) throw new Error('Invalid list.');
  return value;
};

async function askWhereToSave(sheetNo, extension, label) {
  const name = String(sheetNo).replace(/[^\w.-]+/g, '-');
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    defaultPath: path.join(app.getPath('downloads'), `${name}.${extension}`),
    filters: [{ name: label, extensions: [extension] }],
  });
  return canceled ? null : filePath;
}

handle('server-url', () => serverUrl);
handle('me', () => server.me());
handle('sheets', () => server.sheets());
handle('sheet', (id) => server.sheet(toId(id)));
handle('lookups', () => server.lookups());
handle('jobs', (search) => server.jobs(String(search)));
handle('job', (id) => server.job(toId(id)));
handle('list', (list) => server.list(toList(list)));
handle('save-sheet', (id, sheet) => server.saveSheet(id === null ? null : toId(id), sheet));
handle('sign-out', () => server.signOut());
handle('sign-in', ({ url, email, password }) => {
  saveServerUrl(url);
  return server.signIn(String(email), String(password));
});
handle('open-website', (id) => openWebsite(`/admin/salary-sheets/${toId(id)}`));
handle('open-form', (list, id) => openWebsite(`/admin/${FORMS[toList(list)]}/${id === null ? 'create' : `${toId(id)}/edit`}`));
handle('show-file', (file) => { if (savedFiles.has(file)) shell.showItemInFolder(file); });

const savedFiles = new Set();

handle('save-excel', async (id, sheetNo) => {
  const data = await server.excel(toId(id));
  const file = await askWhereToSave(sheetNo, 'xlsx', 'Excel workbook');
  if (!file) return null;
  fs.writeFileSync(file, data);
  savedFiles.add(file);
  return file;
});

handle('save-pdf', async (sheetNo) => {
  const file = await askWhereToSave(sheetNo, 'pdf', 'PDF document');
  if (!file) return null;
  const data = await mainWindow.webContents.printToPDF({ landscape: true, pageSize: 'A4', printBackground: true });
  fs.writeFileSync(file, data);
  savedFiles.add(file);
  return file;
});

// ---- Start ----------------------------------------------------------------

function buildMenu() {
  const tell = (action) => () => mainWindow?.webContents.send('menu', action);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Salary Sheet', accelerator: 'CmdOrCtrl+N', click: tell('new') },
        { label: 'Save Sheet', accelerator: 'CmdOrCtrl+S', click: tell('save') },
        { type: 'separator' },
        { label: 'Refresh', accelerator: 'CmdOrCtrl+R', click: tell('refresh') },
        { label: 'Find', accelerator: 'CmdOrCtrl+F', click: tell('find') },
        { type: 'separator' },
        { label: 'Save as PDF…', accelerator: 'CmdOrCtrl+P', click: tell('pdf') },
        { label: 'Save as Excel…', accelerator: 'CmdOrCtrl+E', click: tell('excel') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ label: 'Collapse Ribbon', accelerator: 'CmdOrCtrl+F1', click: tell('ribbon') }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }, { role: 'toggleDevTools' }] },
    { role: 'windowMenu' },
  ]));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });

  app.whenReady().then(() => {
    serverUrl = readServerUrl();
    server = createServer(session.fromPartition(PARTITION), () => serverUrl);
    buildMenu();
    createMainWindow();
    app.on('activate', () => { if (!mainWindow) createMainWindow(); });
  });

  app.on('window-all-closed', () => { if (!isMac) app.quit(); });
}
