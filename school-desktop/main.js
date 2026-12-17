const { app, BrowserWindow, shell, Menu } = require('electron');
const path = require('path');

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1000,
    minHeight: 650,
    backgroundColor: '#101b32',
    title: 'Klasora Super Admin',
    icon: path.join(__dirname, 'app', 'klasora.ico'),
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  });
  Menu.setApplicationMenu(null);
  win.maximize();
  const LIVE = 'https://engineerochiengwillbrod.github.io/klasora/superadmin/';
  const offline = () => win.loadFile(path.join(__dirname, 'app', 'index.html'));
  win.webContents.on('did-fail-load', (e, code, desc, url, isMainFrame) => {
    if (isMainFrame && code !== -3 && url.startsWith(LIVE)) offline();
  });
  win.webContents.on('did-navigate', (e, url, httpResponseCode) => {
    if (url.startsWith(LIVE) && httpResponseCode >= 400) offline();
  });
  win.loadURL(LIVE);
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
