// The AI automation bridge, main-process half (Plan/04 s2.3, Phase 1b). Loaded by desktop/main.js:
//
//   const ctl = await startAutomation({ app, ipcMain, getWebContents, userDataDir, log });
//   const port = ctl.devtoolsPortForLaunch();          // before 'ready': CDP switch or null
//   ...  ctl.stop() on quit
//
// It never waits for Electron's 'ready' (main.js's top-level await would deadlock), so it can be
// started before the window exists; requests just fail with 503 until a renderer is there.
//
// IPC (Client/src/desktop/shellApi.ts):
//   invoke  automation:getSettings / automation:setEnabled / automation:resetToken
//   main -> renderer  automation:request  { id, method, payload }
//   renderer -> main  automation:response { id, ok, result?, error? }
//   renderer -> main  automation:event    { type, data? }   (fanned out to WS /automation/events)
//     except two the bridge itself consumes (ED1ba 3): `bridge.ready` (the renderer registered -
//     after a launch or a page reload) and `bridge.ack {id}` (a request arrived). A request sent
//     while the page was reloading never arrived: it is re-sent on the next `bridge.ready` instead
//     of failing with a 504 after 15 s. One that arrived and then lost its page is answered 503.
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { BridgeError, createAutomationServer } from './server.js';
import { devtoolsPortForLaunch as readDevtoolsPort, newToken, readSettings, writeSettings } from './settings.js';

export { readDevtoolsPort as devtoolsPortForLaunch };

const LOG_FILE = 'automation.log';
const LOG_MAX_BYTES = 2 * 1024 * 1024;

/**
 * @typedef {{ send(channel: string, ...args: unknown[]): void, isDestroyed(): boolean, capturePage(rect?: { x: number, y: number, width: number, height: number }): Promise<{ toPNG(): Buffer, isEmpty(): boolean }> }} WebContentsLike
 * @typedef {{
 *   on(channel: string, listener: (event: { sender: unknown }, ...args: any[]) => void): unknown,
 *   removeListener(channel: string, listener: (...args: any[]) => void): unknown,
 *   handle(channel: string, handler: (event: unknown, ...args: any[]) => unknown): void,
 *   removeHandler(channel: string): void,
 * }} IpcMainLike
 */

/**
 * @param {{ app?: unknown, ipcMain: IpcMainLike, getWebContents: () => WebContentsLike | null | undefined, userDataDir: string, log?: (m: string) => void }} deps
 */
export async function startAutomation({ ipcMain, getWebContents, userDataDir, log = () => {} }) {
  let settings = readSettings(userDataDir);
  const enabledAtLaunch = settings.enabled;
  /** @type {ReturnType<typeof createAutomationServer> | null} */
  let server = null;
  /** @type {string | null} */
  let listenError = null;

  // ---------------------------------------------------------------- command log (bounded)
  const logPath = path.join(userDataDir, LOG_FILE);
  /** @param {Record<string, unknown>} entry */
  const logCommand = (entry) => {
    try {
      mkdirSync(userDataDir, { recursive: true });
      try {
        if (statSync(logPath).size > LOG_MAX_BYTES) renameSync(logPath, `${logPath}.1`);
      } catch {
        /* no log yet */
      }
      let line = JSON.stringify({ at: new Date().toISOString(), ...entry });
      if (line.length > 4000) line = JSON.stringify({ at: new Date().toISOString(), ...entry, args: '[truncated]' });
      appendFileSync(logPath, line + '\n');
    } catch {
      /* best-effort */
    }
  };

  // ---------------------------------------------------------------- renderer round trip
  /** @type {Map<string, { resolve: (r: any) => void, reject: (e: Error) => void, timer: ReturnType<typeof setTimeout>, msg: { id: string, method: string, payload: unknown }, acked: boolean }>} */
  const pending = new Map();
  let seq = 0;
  const liveContents = () => {
    const wc = getWebContents();
    return wc && !wc.isDestroyed() ? wc : null;
  };

  /** @param {'schema' | 'command' | 'document'} method @param {unknown} payload @param {number} timeoutMs */
  const request = (method, payload, timeoutMs) =>
    new Promise((resolve, reject) => {
      const wc = liveContents();
      if (!wc) return reject(new BridgeError(503, 'The WorldWatcher window is not open.'));
      const id = `r${++seq}-${Date.now().toString(36)}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new BridgeError(504, `The app did not answer within ${Math.round(timeoutMs / 1000)} s (still loading, or a long command - pass ?timeoutMs= for more).`));
      }, timeoutMs);
      const msg = { id, method, payload };
      pending.set(id, { resolve, reject, timer, msg, acked: false });
      wc.send('automation:request', msg);
    });

  /** @param {{ sender: unknown }} event @param {{ id?: string, ok?: boolean, result?: unknown, error?: string }} res */
  const onResponse = (event, res) => {
    const wc = liveContents();
    if (wc && event.sender !== wc) return; // only the app window answers
    const p = res && typeof res.id === 'string' ? pending.get(res.id) : undefined;
    if (!p) return;
    pending.delete(/** @type {string} */ (res.id));
    clearTimeout(p.timer);
    p.resolve({ ok: !!res.ok, result: res.result, error: res.error });
  };

  /** @param {{ sender: unknown }} event @param {{ type?: unknown, data?: unknown }} ev */
  const onEvent = (event, ev) => {
    const wc = liveContents();
    if (wc && event.sender !== wc) return;
    if (!ev || typeof ev.type !== 'string') return;
    if (ev.type === 'bridge.ack') {
      const p = pending.get(/** @type {{ id?: string }} */ (ev.data ?? {}).id ?? '');
      if (p) p.acked = true;
      return;
    }
    if (ev.type === 'bridge.ready') {
      onRendererReady();
      return;
    }
    server?.broadcast({ type: ev.type, data: ev.data, at: Date.now() });
  };

  /** The renderer (re-)registered: requests it never received go again; ones it received before a
   * reload can't be answered any more - say so now rather than after the timeout. */
  const onRendererReady = () => {
    const wc = liveContents();
    for (const [id, p] of pending) {
      if (!p.acked) {
        if (wc) wc.send('automation:request', p.msg);
        continue;
      }
      pending.delete(id);
      clearTimeout(p.timer);
      p.reject(new BridgeError(503, 'The app reloaded while it was running this request, so it may not have finished. Check the document (GET /automation/document) and retry.'));
    }
    logCommand({ event: 'renderer ready', resent: [...pending.values()].filter((p) => !p.acked).length });
  };

  /** @param {{ x: number, y: number, width: number, height: number } | null} rect */
  const capture = async (rect) => {
    const wc = liveContents();
    if (!wc) throw new BridgeError(503, 'The WorldWatcher window is not open.');
    const image = rect ? await wc.capturePage(rect) : await wc.capturePage();
    if (image.isEmpty()) throw new BridgeError(500, 'The capture came back empty (window minimised?).');
    return image.toPNG();
  };

  // ---------------------------------------------------------------- server lifecycle
  const startServer = async () => {
    if (server) return;
    listenError = null;
    const s = createAutomationServer({ port: settings.port, getToken: () => settings.token, request, capture, logCommand, log });
    try {
      await s.listen();
      server = s;
      logCommand({ event: 'bridge on', port: settings.port });
    } catch (e) {
      listenError = e instanceof Error ? e.message : String(e);
      log(`could not listen on 127.0.0.1:${settings.port}: ${listenError}`);
    }
  };
  const stopServer = async () => {
    const s = server;
    server = null;
    if (!s) return;
    await s.close();
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new BridgeError(503, 'The automation bridge was switched off.'));
      pending.delete(id);
    }
    logCommand({ event: 'bridge off' });
  };

  const publicSettings = () => ({
    enabled: settings.enabled,
    port: settings.port,
    token: settings.token,
    devtoolsPort: enabledAtLaunch ? settings.devtoolsPort : null,
    restartRequired: settings.enabled !== enabledAtLaunch,
    listening: !!server,
    error: listenError,
  });

  /** @param {boolean} enabled */
  const setEnabled = async (enabled) => {
    settings = { ...settings, enabled: !!enabled };
    writeSettings(userDataDir, settings);
    if (settings.enabled) await startServer();
    else await stopServer();
    return publicSettings();
  };

  const resetToken = () => {
    settings = { ...settings, token: newToken() };
    writeSettings(userDataDir, settings);
    // Open event streams were authorised with the old token: drop them.
    if (server) {
      const s = server;
      server = null;
      void s.close().then(startServer);
    }
    logCommand({ event: 'token reset' });
    return publicSettings();
  };

  ipcMain.handle('automation:getSettings', () => publicSettings());
  ipcMain.handle('automation:setEnabled', (_e, enabled) => setEnabled(!!enabled));
  ipcMain.handle('automation:resetToken', () => resetToken());
  ipcMain.on('automation:response', onResponse);
  ipcMain.on('automation:event', onEvent);

  if (settings.enabled) await startServer();

  return {
    getSettings: publicSettings,
    setEnabled,
    resetToken,
    /** The CDP port main.js should open at launch (null when the bridge was off at launch). */
    devtoolsPortForLaunch: () => (enabledAtLaunch ? settings.devtoolsPort : null),
    /** The bound bridge port, or null when it is not listening (tests). */
    get listeningPort() {
      return server ? server.port : null;
    },
    async stop() {
      ipcMain.removeHandler('automation:getSettings');
      ipcMain.removeHandler('automation:setEnabled');
      ipcMain.removeHandler('automation:resetToken');
      ipcMain.removeListener('automation:response', onResponse);
      ipcMain.removeListener('automation:event', onEvent);
      await stopServer();
    },
  };
}
