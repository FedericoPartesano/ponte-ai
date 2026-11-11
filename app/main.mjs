import { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, safeStorage, shell } from 'electron';
import spawn from 'cross-spawn';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, saveConfig } from './config.mjs';
import { createBridge, login, newPairingCode, formatPairingCode } from '@tunnet-ai/core/bridge-client.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const APP_NAME = 'Tunnet AI';
const configFile = () => join(app.getPath('userData'), 'config.json');

if (!app.requestSingleInstanceLock()) app.quit();

// ---- configuration: several connections (one per server/project).
// The password is encrypted by the OS (Windows); where that is not possible it stays in clear text with 0600 permissions.
// Corrupt file: backup copy and a notice in the UI (see config.mjs), never a silent overwrite.
const MAX_RUNS = 4; // concurrent claude runs per connection
const loaded = loadConfig(configFile());
let cfg = loaded.config;
let notice = loaded.warning; // { kind: 'corrupt' | 'save', ... } shown at the top of the window
const save = () => {
  try { saveConfig(configFile(), cfg); if (notice?.kind === 'save') notice = null; }
  catch (e) { notice = { kind: 'save', detail: e.message }; }
};
// Pairing code: one per installation, fixed. The server routes chats by user + code.
if (!cfg.code) { cfg.code = newPairingCode(); save(); }
// Without a keychain (e.g. Linux/WSL) the password stays in clear text in the file, readable only by your user (0600).
const encrypt = (p) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(p).toString('base64') : `chiaro:${Buffer.from(p).toString('base64')}`);
const decrypt = (c) => {
  try {
    if (c.password.startsWith('chiaro:')) return Buffer.from(c.password.slice(7), 'base64').toString();
    return safeStorage.decryptString(Buffer.from(c.password, 'base64'));
  } catch { return ''; }
};

/**
 * Optional list prepared by IT: a `server.json` file with `[{ "name": "...", "server": "http://..." }]`.
 * Looked up next to the app, then in ProgramData. Only used to prefill the form.
 */
function itPresets() {
  const paths = [join(dirname(app.getPath('exe')), 'server.json'), join(process.env.ProgramData ?? '', 'TunnetAI', 'server.json'), join(here, 'server.json')];
  for (const p of paths) {
    try {
      if (!existsSync(p)) continue;
      const v = JSON.parse(readFileSync(p, 'utf8'));
      if (Array.isArray(v)) return v.filter((x) => x && typeof x.name === 'string' && typeof x.server === 'string');
    } catch { /* unreadable file: ignore it */ }
  }
  return [];
}

// ---- state shown to the user
let claude = { status: 'checking' }; // checking | missing | notLoggedIn | ok
const live = new Map(); // connection id -> { bridge, conn: {status, detail}, inUse }
const traffic = []; // last 500 entries, in memory only (no prompts or replies)
const MAX_TRAFFIC = 500;
let trafficId = 0;
let win = null;
let tray = null;
let quitting = false;

const connectionState = (c) => {
  const l = live.get(c.id);
  return { id: c.id, name: c.name, server: c.server, user: c.user, enabled: c.enabled, status: l?.conn.status ?? 'off', detail: l?.conn.detail ?? '', inUse: l?.inUse ?? 0, maxRuns: MAX_RUNS, lastError: l?.lastError ?? '' };
};
const snapshot = () => ({ connections: cfg.connections.map(connectionState), autoStart: cfg.autoStart, code: formatPairingCode(cfg.code), claude, presets: itPresets(), notice: notice && { kind: notice.kind, file: notice.backup ? basename(notice.backup) : '', detail: notice.detail ?? '' } });

function refresh() {
  win?.webContents.send('state', snapshot());
  if (!tray) return;
  const states = cfg.connections.map(connectionState);
  const enabledList = states.filter((c) => c.enabled);
  const ok = enabledList.filter((c) => c.status === 'connected').length;
  const summary = !enabledList.length ? 'Spento' : ok === enabledList.length ? 'Tutto collegato' : ok ? `${ok} di ${enabledList.length} collegati` : 'Non collegato';
  tray.setToolTip(`${APP_NAME} - ${summary}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: summary, enabled: false },
    { label: 'Apri', click: showWindow },
    ...states.map((c) => ({ label: `${c.enabled ? 'Spegni' : 'Accendi'}: ${c.name}`, click: () => setEnabled(c.id, !c.enabled) })),
    { type: 'separator' },
    { label: 'Esci', click: () => { quitting = true; stopAll(); app.exit(0); } },
  ]));
}

// ---- Claude Code sul PC
function runClaudeCli(args) {
  return new Promise((ok) => {
    const c = spawn('claude', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('error', (e) => ok({ code: e.code === 'ENOENT' ? 'ENOENT' : 'error', out }));
    c.on('close', (code) => ok({ code, out }));
  });
}
async function checkClaude() {
  const v = await runClaudeCli(['--version']);
  if (v.code === 'ENOENT') claude = { status: 'missing' };
  else {
    const a = await runClaudeCli(['auth', 'status']);
    let loggedIn = false;
    try { loggedIn = JSON.parse(a.out).loggedIn === true; } catch { /* not JSON: not logged in */ }
    claude = { status: loggedIn ? 'ok' : 'notLoggedIn' };
  }
  refresh();
}

// ---- ponti
function stop(id) { live.get(id)?.bridge.stop(); live.delete(id); }
function stopAll() { for (const id of [...live.keys()]) stop(id); }
function start(c) {
  stop(c.id);
  if (!c.enabled) return refresh();
  const l = { bridge: null, conn: { status: 'connecting', detail: '' }, inUse: 0, lastError: '' };
  live.set(c.id, l);
  l.bridge = createBridge({
    server: c.server,
    code: cfg.code,
    maxRuns: MAX_RUNS,
    getToken: () => login(c.server, c.user, decrypt(c)),
    onStatus: (s, d) => { l.conn = { status: s === 'connected' ? 'connected' : s === 'error' ? 'error' : 'connecting', detail: d ?? '' }; refresh(); },
    onTraffic: (v) => {
      const entry = { id: ++trafficId, conn: c.name, ...v, runId: v.runId?.slice(0, 8) };
      // A failed run stays visible on the connection card until the next one succeeds.
      if (v.dir === 'out' && v.type === 'risposta completa') l.lastError = v.error ? (v.content ?? 'Richiesta fallita').slice(0, 200) : '';
      else if (v.dir === 'out' && v.type === 'error') l.lastError = (v.content ?? 'Richiesta fallita').slice(0, 200);
      traffic.push(entry);
      if (traffic.length > MAX_TRAFFIC) traffic.shift();
      win?.webContents.send('traffic', entry);
      if (v.dir === 'out' && (v.type === 'risposta completa' || v.type === 'error')) refresh();
    },
    onRun: (n) => { l.inUse = n; refresh(); },
  });
  refresh();
}
function setEnabled(id, on) {
  const c = cfg.connections.find((x) => x.id === id);
  if (!c) return;
  c.enabled = on; save(); start(c);
}

// ---- finestra e icona
function showWindow() {
  if (!win) {
    win = new BrowserWindow({
      width: 460, height: 700, minWidth: 420, autoHideMenuBar: true, title: APP_NAME, icon: join(here, 'icon.png'),
      webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true },
    });
    win.loadFile(join(here, 'ui', 'index.html'));
    // Closing the window does not stop the bridges: they stay in the tray.
    win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
    win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  }
  win.show();
  win.focus();
}

ipcMain.handle('state', () => snapshot());
ipcMain.handle('traffic', () => traffic);
ipcMain.handle('traffic-clear', () => { traffic.length = 0; });
ipcMain.handle('recheck-claude', () => checkClaude());
ipcMain.handle('add-connection', async (_e, { name, server, user, password }) => {
  server = String(server ?? '').trim().replace(/\/$/, '');
  user = String(user ?? '').trim();
  if (!/^https?:\/\//i.test(server)) return { error: "L'indirizzo deve iniziare con http:// o https://" };
  if (cfg.connections.some((c) => c.server === server && c.user === user)) return { error: 'Questa connessione esiste già.' };
  try { await login(server, user, password); } catch (e) { return { error: e.message }; }
  const encrypted = encrypt(password);
  const c = { id: randomUUID(), name: String(name ?? '').trim() || server.replace(/^https?:\/\//i, ''), server, user, password: encrypted, enabled: true };
  cfg.connections.push(c);
  save();
  start(c);
  return {};
});
ipcMain.handle('remove-connection', (_e, id) => { stop(id); cfg.connections = cfg.connections.filter((c) => c.id !== id); save(); refresh(); });
ipcMain.handle('set-enabled', (_e, id, on) => setEnabled(id, on));
ipcMain.handle('set-auto-start', (_e, on) => {
  cfg.autoStart = on; save();
  app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
  refresh();
});
ipcMain.handle('login-claude', () => {
  // Opens the Claude login in the browser; re-checks by itself when it finishes.
  const c = spawn('claude', ['auth', 'login'], { stdio: 'ignore' });
  c.on('close', () => checkClaude());
});

app.on('second-instance', showWindow);
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => {}); // stay in the tray

app.whenReady().then(async () => {
  tray = new Tray(nativeImage.createFromPath(join(here, 'icon.png')).resize({ width: 16, height: 16 }));
  tray.on('click', showWindow);
  app.setLoginItemSettings({ openAtLogin: cfg.autoStart, args: ['--hidden'] });
  await checkClaude();
  for (const c of cfg.connections) start(c);
  refresh();
  // When started by Windows, stay hidden only if Claude is fine and there is at least one connection.
  // '--nascosto' is the argument registered by earlier versions.
  const hidden = ['--hidden', '--nascosto'].some((a) => process.argv.includes(a)) && claude.status === 'ok' && cfg.connections.length > 0;
  if (!hidden) showWindow();
});
