// WorldWatcher Desktop - the Electron shell (Phase 1b, Plan/04 s2.2, Plan/07 "Phase 1b").
//
// It wraps the SAME Client/dist the browser gets, served from a tiny static server on
// http://localhost:5180 (not file://), and adds what a browser tab can't do: the discrete GPU,
// WebGPU always on, a bigger JS heap, native save dialogs, Wonderdraft asset folders, backend
// supervision, and (desktop/automation, built separately) the AI automation bridge.
//
// ESM + top-level await: Electron does not emit 'ready' until the entry module's top-level await
// settles, so command-line switches added after an `await` here still apply - and awaiting
// app.whenReady() at the top level would DEADLOCK. Use app.whenReady().then(...) only.
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { createBackendSupervisor } from './lib/backend.js';
import { pickFolder, saveFile, saveUrl, wonderdraftAssets } from './lib/native.js';
import { apiPort, distDir, readOwnPackage, repoRoot, shellPort } from './lib/paths.js';
import { startStaticServer } from './lib/static-server.js';
import { loadWindowState } from './lib/window-state.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = readOwnPackage();
const VERSION = String(pkg.version ?? app.getVersion());

// A separate profile for tests / a second copy (the single-instance lock is per userData dir).
if (process.env.WW_USER_DATA_DIR) app.setPath('userData', path.resolve(process.env.WW_USER_DATA_DIR));
app.setName('WorldWatcher');

const logDir = path.join(app.getPath('userData'), 'logs');
/** @param {string} m */
function log(m) {
  const line = `${new Date().toISOString()} ${m}`;
  console.log(line);
  try {
    mkdirSync(logDir, { recursive: true });
    appendFileSync(path.join(logDir, 'desktop.log'), line + '\n');
  } catch {
    /* best-effort */
  }
}

// ------------------------------------------------------------------ single instance

if (!app.requestSingleInstanceLock()) {
  log('another WorldWatcher Desktop is already running with this profile; handing over to it');
  app.exit(0);
  process.exit(0);
}

// ------------------------------------------------------------------ Chromium switches (before ready)

// Plan/04 s2.2: force the high-performance GPU, WebGPU always on, raised memory limits, and a GPU
// process that isn't throttled because the window is behind another one.
const sw = app.commandLine;
sw.appendSwitch('force_high_performance_gpu'); // DXGI GPU preference: the RTX, not the Intel iGPU
sw.appendSwitch('use-webgpu-power-preference', 'default-high-performance'); // requestAdapter() with no hint
sw.appendSwitch('enable-unsafe-webgpu');
sw.appendSwitch('enable-features', 'WebGPU');
sw.appendSwitch('ignore-gpu-blocklist');
sw.appendSwitch('enable-gpu-rasterization');
sw.appendSwitch('enable-zero-copy');
// WW_EXPOSE_GC=1 (the soak, `cd e2e; npm run desktop:soak`): window.gc(), so heap samples are taken
// after a full collection (Plan/07 Phase 9 decision 10). Off by default.
sw.appendSwitch('js-flags', `--max-old-space-size=8192${process.env.WW_EXPOSE_GC === '1' ? ' --expose-gc' : ''}`);
// The automation bridge (and a long export) must keep running while the window is covered.
sw.appendSwitch('disable-renderer-backgrounding');
sw.appendSwitch('disable-background-timer-throttling');
sw.appendSwitch('disable-backgrounding-occluded-windows');

// ------------------------------------------------------------------ automation bridge (optional module)

/** @type {null | { getSettings(): unknown; setEnabled(b: boolean): unknown; resetToken(): unknown; devtoolsPortForLaunch(): number | null; stop(): unknown }} */
let automation = null;
/** @type {BrowserWindow | null} */
let win = null;

async function loadAutomation() {
  const entry = path.join(here, 'automation', 'index.js');
  if (!existsSync(entry)) {
    log('automation: desktop/automation/index.js not present; the bridge is off in this build');
    return;
  }
  try {
    const mod = await import(pathToFileURL(entry).href);
    const start = mod.startAutomation ?? mod.default?.startAutomation ?? mod.startAutomationServer;
    if (typeof start !== 'function') {
      log('automation: module has no startAutomation export; skipping');
      return;
    }
    const pending = Promise.resolve(start({ app, ipcMain, getWebContents: () => win?.webContents, userDataDir: app.getPath('userData'), log: (/** @type {string} */ m) => log(`automation: ${m}`) }));
    // startAutomation must not wait for 'ready' (that would deadlock, see the header). If it takes
    // too long anyway, carry on without the CDP port and pick the controller up when it lands.
    const timeout = new Promise((r) => setTimeout(() => r('timeout'), 4_000));
    const first = await Promise.race([pending, timeout]);
    if (first === 'timeout') {
      log('automation: startAutomation did not settle within 4 s (awaiting ready?); continuing without the DevTools port');
      pending.then((ctl) => (automation = ctl)).catch((e) => log(`automation: failed: ${String(e)}`));
      return;
    }
    automation = /** @type {any} */ (first);
    const port = automation?.devtoolsPortForLaunch?.() ?? null;
    if (port) {
      sw.appendSwitch('remote-debugging-port', String(port));
      sw.appendSwitch('remote-debugging-address', '127.0.0.1');
      log(`automation: DevTools protocol on 127.0.0.1:${port}`);
    }
  } catch (e) {
    log(`automation: failed to load: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    automation = null;
  }
}
await loadAutomation();

// ------------------------------------------------------------------ the rest, after ready

const root = repoRoot();
const dist = distDir(root);
const backend = createBackendSupervisor({ repoRoot: root, port: apiPort(root), log });
let shellOrigin = `http://localhost:${shellPort()}`;
/** @type {null | { close(): Promise<void> }} */
let staticServer = null;

/** IPC is answered only for pages from the shell's own origin. */
function fromShell(/** @type {Electron.IpcMainInvokeEvent | Electron.IpcMainEvent} */ e) {
  try {
    return new URL(e.senderFrame?.url ?? '').origin === shellOrigin;
  } catch {
    return false;
  }
}

/** @param {string} url */
function isShellUrl(url) {
  try {
    return new URL(url).origin === shellOrigin;
  } catch {
    return false;
  }
}

/** @param {string} url */
function openOutside(url) {
  if (/^https?:|^mailto:/i.test(url)) void shell.openExternal(url);
}

function registerIpc() {
  ipcMain.on('shell:info', (e) => {
    e.returnValue = fromShell(e)
      ? { version: VERSION, capabilities: { nativeSave: true, wonderdraftAssets: true, automation: !!automation } }
      : null;
  });
  /** @param {string} channel @param {(win: BrowserWindow | null, ...args: any[]) => unknown} fn */
  const handle = (channel, fn) =>
    ipcMain.handle(channel, (e, ...args) => {
      if (!fromShell(e)) throw new Error('not allowed from this origin');
      return fn(BrowserWindow.fromWebContents(e.sender), ...args);
    });
  handle('shell:saveFile', (w, data, options) => saveFile(w, data, options));
  handle('shell:saveUrl', (w, url, options) => saveUrl(w, url, options));
  handle('shell:pickFolder', (w, title) => pickFolder(w, title));
  handle('shell:wonderdraftAssets', () => wonderdraftAssets());
  handle('shell:backendStatus', () => backend.status());
}

/** Locks down every webContents (main window and any player-view window it opens). */
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-navigate', (ev, url) => {
    if (isShellUrl(url) || url.startsWith('data:')) return;
    ev.preventDefault();
    openOutside(url);
  });
  contents.on('will-redirect', (ev, url) => {
    if (!isShellUrl(url) && !url.startsWith('data:')) ev.preventDefault();
  });
  contents.on('will-attach-webview', (ev) => ev.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    // Same origin (e.g. the player view on a second screen) opens as another shell window.
    if (isShellUrl(url)) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, backgroundColor: '#121212', webPreferences: webPreferences() } };
    openOutside(url); // external links -> the default browser
    return { action: 'deny' };
  });
  contents.on('page-title-updated', (ev) => ev.preventDefault());
});

function webPreferences() {
  return {
    preload: path.join(here, 'preload.cjs'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    backgroundThrottling: false,
    spellcheck: true,
  };
}

const LOADING_HTML = `data:text/html;charset=utf-8,${encodeURIComponent(
  '<!doctype html><title>WorldWatcher</title><body style="margin:0;height:100vh;display:grid;place-items:center;background:#121212;color:#bbb;font:15px system-ui">Starting WorldWatcher…</body>',
)}`;

function createWindow() {
  const ws = loadWindowState(app.getPath('userData'));
  win = new BrowserWindow({
    ...ws.bounds,
    title: 'WorldWatcher',
    backgroundColor: '#121212',
    autoHideMenuBar: true,
    show: false,
    icon: path.join(root, 'Client', 'public', 'favicon-256.png'),
    webPreferences: webPreferences(),
  });
  ws.track(win);
  win.once('ready-to-show', () => {
    if (ws.bounds.maximized) win?.maximize();
    win?.show();
  });
  win.on('closed', () => (win = null));
  // A page's beforeunload "unsaved changes" handler (the map editor's) shows a prompt in a
  // browser. Electron shows nothing: it CANCELS the unload silently and fires this event, so
  // without it closing or reloading the window with unsaved edits just did nothing. Ask, like a
  // browser does. WW_LEAVE_UNSAVED=1 always leaves (the e2e harness: one window serves every test).
  win.webContents.on('will-prevent-unload', (event) => {
    if (process.env.WW_LEAVE_UNSAVED === '1') {
      event.preventDefault();
      return;
    }
    const choice = dialog.showMessageBoxSync(win ?? undefined, {
      type: 'question',
      buttons: ['Leave', 'Stay'],
      defaultId: 1,
      cancelId: 1,
      title: 'WorldWatcher',
      message: 'Leave this page?',
      detail: 'Changes you made may not be saved yet. The editor keeps a crash journal, and will offer to recover them when you reopen this map.',
    });
    if (choice === 0) event.preventDefault(); // preventDefault = ignore the beforeunload and leave
  });
  return win;
}

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.on('window-all-closed', () => app.quit());

let cleanedUp = false;
function cleanup() {
  if (cleanedUp) return;
  cleanedUp = true;
  backend.stop(); // kills only a backend this shell spawned
  try {
    automation?.stop();
  } catch (e) {
    log(`automation: stop failed: ${String(e)}`);
  }
  void staticServer?.close();
}
app.on('will-quit', cleanup);
process.on('exit', cleanup);

async function onReady() {
  log(`WorldWatcher Desktop ${VERSION} (Electron ${process.versions.electron}, Chrome ${process.versions.chrome}); repo ${root}; dist ${dist}`);
  registerIpc();

  if (!existsSync(path.join(dist, 'index.html'))) {
    dialog.showErrorBox('WorldWatcher', `No built client at\n${dist}\n\nBuild it first:  cd Client; npm run build\n(or run scripts/desktop.ps1, which builds when needed).`);
    app.exit(1);
    return;
  }
  try {
    const srv = await startStaticServer({ root: dist, port: shellPort(), log });
    staticServer = srv;
    shellOrigin = srv.origin;
  } catch (e) {
    dialog.showErrorBox('WorldWatcher', `Could not serve the app on port ${shellPort()} (${/** @type {any} */ (e)?.code ?? e}).\nSomething else is using it - close it, or set WW_SHELL_PORT to another port in 5173-5180 (the backend's CORS range).`);
    app.exit(1);
    return;
  }

  void backend.start();
  const w = createWindow();
  void w.loadURL(LOADING_HTML);
  const healthy = await backend.waitHealthy(25_000);
  if (!healthy) log(`backend not healthy after 25 s - loading the app anyway; see ${backend.status().logFile}`);
  if (!w.isDestroyed()) await w.loadURL(`${shellOrigin}/`);

  try {
    // Chromium's list of adapters. Its "active" flag names the primary (display) adapter, which on
    // a hybrid laptop is the iGPU even though ANGLE and WebGPU run on the forced discrete one - the
    // page's own navigator.gpu / WEBGL_debug_renderer_info is the truth (Settings > Desktop shows it).
    const gpu = /** @type {any} */ (await app.getGPUInfo('basic'));
    const names = (gpu?.gpuDevice ?? []).map((/** @type {any} */ d) => d.deviceString || `0x${Number(d.vendorId).toString(16)}:0x${Number(d.deviceId).toString(16)}`);
    log(`GPUs: ${names.join(', ') || 'unknown'}`);
  } catch {
    /* informational only */
  }
}

app.whenReady().then(onReady, (e) => log(`ready failed: ${String(e)}`));
