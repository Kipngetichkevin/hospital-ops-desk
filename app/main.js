'use strict';
const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, powerSaveBlocker, session, shell } = require('electron');
const fs = require('fs'), path = require('path'), { pathToFileURL } = require('url');
const { start, PORT } = require('../server.js');

const NAME = 'Hospital Ops Desk', LOCAL = 'http://localhost:' + PORT;
const SETUP = path.join(__dirname, 'setup.html'), SETUP_URL = pathToFileURL(SETUP).href;
let base, configFile, config = {}, server = null, win = null, setup = null, tray = null, quitting = false, retry = null, blocker = null;

// Everything is kept on drive D when there is one. The chosen place is remembered, so a missing
// drive gives a warning instead of an empty system.
function findBase() {
  const marker = path.join(app.getPath('appData'), NAME + ' location.json');
  if (fs.existsSync(marker)) {
    const known = JSON.parse(fs.readFileSync(marker, 'utf8')).folder;
    if (!fs.existsSync(known)) throw new Error('The records folder cannot be found:\n' + known + '\n\nCheck that the drive is connected, then open the app again. Nothing was changed.');
    return known;
  }
  const places = process.env.OPS_BASE ? [process.env.OPS_BASE] : [...(process.platform === 'win32' ? ['D:\\' + NAME + ' Data'] : []), path.join(app.getPath('appData'), NAME + ' Data')];
  for (const p of places) {
    try {
      fs.mkdirSync(p, { recursive: true });
      const t = path.join(p, 'write-test'); fs.writeFileSync(t, ''); fs.unlinkSync(t);
      fs.mkdirSync(path.dirname(marker), { recursive: true });
      fs.writeFileSync(marker, JSON.stringify({ folder: p }));
      return p;
    } catch {}
  }
  throw new Error('No folder was found where records can be saved.');
}
const recordsDir = () => path.join(base, 'records');
const address = () => config.mode === 'join' ? config.address : LOCAL;

function cleanAddress(v) {
  let u; try { u = new URL(/^https?:\/\//i.test(v) ? v : 'http://' + v); } catch { return null; }
  if (u.protocol !== 'http:' || !/^[a-z0-9.\-]+$/i.test(u.hostname)) return null;
  return 'http://' + u.hostname + ':' + (u.port || PORT);
}

async function run() {
  clearTimeout(retry);
  if (server) { server.close(); server = null; }
  if (blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
  if (config.mode !== 'join') {
    server = await start({ network: config.mode === 'share', dir: recordsDir() });
    if (config.mode === 'share') blocker = powerSaveBlocker.start('prevent-app-suspension');
  }
  if (app.isPackaged) app.setLoginItemSettings({ name: 'HospitalOpsDesk', openAtLogin: !!config.autostart, args: ['--hidden'] });
  if (config.mode === 'share' && !tray) {
    tray = new Tray(path.join(__dirname, 'icon.png'));
    tray.setToolTip(NAME + ' is running');
    tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open', click: show }, { label: 'Settings', click: openSetup }, { type: 'separator' }, { label: 'Stop and close', click: () => app.quit() }]));
    tray.on('click', show);
  } else if (config.mode !== 'share' && tray) { tray.destroy(); tray = null; }
}

function lockDown(w, allowed) {
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e, url) => { if (!allowed(url)) e.preventDefault(); });
}
function show() {
  if (!win) return openMain(false);
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}
function openMain(hidden) {
  if (!win) {
    win = new BrowserWindow({ width: 1280, height: 820, minWidth: 420, minHeight: 560, show: false, title: NAME, backgroundColor: '#eaf0ef', icon: path.join(__dirname, 'icon.png'),
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false } });
    lockDown(win, url => { try { return new URL(url).origin === address(); } catch { return false; } });
    win.on('close', e => {
      if (quitting || config.mode !== 'share') return;
      e.preventDefault(); win.hide();
      if (!config.toldTray) { config.toldTray = true; saveConfig(); tray?.displayBalloon?.({ title: NAME, content: 'Still running, so other computers can use it. To stop it, right-click this icon.' }); }
    });
    win.on('closed', () => { win = null; clearTimeout(retry); });
    win.webContents.on('did-fail-load', (e, err, desc, url, main) => {
      if (!main || err === -3) return;
      win.loadFile(path.join(__dirname, 'waiting.html'));
      retry = setTimeout(() => win?.loadURL(address()), 5000);
    });
    if (!hidden) win.once('ready-to-show', () => win.show());
  }
  win.loadURL(address());
}
function openSetup() {
  if (setup) return setup.focus();
  setup = new BrowserWindow({ width: 620, height: 760, minWidth: 420, title: NAME + ' settings', backgroundColor: '#eaf0ef', icon: path.join(__dirname, 'icon.png'), parent: win?.isVisible() ? win : undefined,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false } });
  setup.setMenu(null);
  lockDown(setup, () => false);
  setup.on('closed', () => { setup = null; if (!config.mode) app.quit(); });
  setup.loadFile(SETUP);
}
function saveConfig() { fs.writeFileSync(configFile + '.tmp', JSON.stringify(config, null, 2)); fs.renameSync(configFile + '.tmp', configFile); }
const only = fn => (e, ...a) => { if (!e.senderFrame || e.senderFrame.url.split('#')[0] !== SETUP_URL) throw new Error('Not allowed'); return fn(...a); };

ipcMain.handle('settings:get', only(() => ({ mode: config.mode || '', address: config.address || '', autostart: config.autostart ?? true, folder: recordsDir(), addresses: server ? server.addresses() : [], code: server ? server.code : '' })));
ipcMain.handle('settings:save', only(async v => {
  if (!['alone', 'share', 'join'].includes(v?.mode)) return { error: 'Choose how this computer will be used.' };
  const next = { ...config, mode: v.mode, autostart: v.mode === 'share' && !!v.autostart };
  if (v.mode === 'join') {
    next.address = cleanAddress(String(v.address || '').trim());
    if (!next.address) return { error: 'Enter the address shown on the main computer, for example 192.168.1.20' };
  }
  const old = config; config = next;
  try { await run(); } catch (e) { config = old; if (old.mode) await run().catch(() => {}); return { error: e.message }; }
  saveConfig(); openMain(false);
  return { ok: true, mode: config.mode, addresses: server ? server.addresses() : [], code: server ? server.code : '' };
}));
ipcMain.handle('settings:folder', only(() => { fs.mkdirSync(recordsDir(), { recursive: true }); return shell.openPath(recordsDir()); }));
ipcMain.handle('settings:backup', only(async () => {
  const from = path.join(recordsDir(), 'data.json');
  if (!fs.existsSync(from)) return { error: 'There are no records on this computer yet.' };
  const d = new Date(), day = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
  const r = await dialog.showSaveDialog(setup, { title: 'Save a backup copy', defaultPath: 'Hospital Ops Desk backup ' + day + '.json', filters: [{ name: 'Backup', extensions: ['json'] }] });
  if (r.canceled) return {};
  try { fs.copyFileSync(from, r.filePath); return { ok: 'Backup saved.' }; } catch (e) { return { error: 'Could not save the backup: ' + e.message }; }
}));

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => setup ? setup.focus() : show());
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => { if (config.mode !== 'share' || quitting) app.quit(); });
  try {
    base = findBase(); configFile = path.join(base, 'settings.json');
    if (fs.existsSync(configFile)) config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    app.setPath('sessionData', path.join(base, 'app'));
  } catch (e) { dialog.showErrorBox(NAME, e.message); app.exit(1); }
  app.whenReady().then(async () => {
    app.setAppUserModelId('ke.hospitalopsdesk.app');
    session.defaultSession.setPermissionRequestHandler((w, p, done) => done(p === 'clipboard-sanitized-write'));
    // On the main computer the app gives the access code itself, so staff there are not asked for it.
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [LOCAL + '/api/*'] }, (d, done) => {
      if (server && server.code) d.requestHeaders['X-Code'] = server.code;
      done({ requestHeaders: d.requestHeaders });
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: 'App', submenu: [{ label: 'Settings', accelerator: 'Ctrl+,', click: openSetup }, { type: 'separator' }, { label: 'Stop and close', click: () => app.quit() }] },
      { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      { label: 'View', submenu: [{ label: 'Reload', accelerator: 'F5', click: () => win?.loadURL(address()) }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { role: 'togglefullscreen' }] }
    ]));
    if (!config.mode) return openSetup();
    try { await run(); } catch (e) { dialog.showErrorBox(NAME, e.message); return app.exit(1); }
    openMain(process.argv.includes('--hidden') && config.mode === 'share');
  });
}
