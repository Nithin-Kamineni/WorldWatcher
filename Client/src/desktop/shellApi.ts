/** The contract between the WorldWatcher Desktop shell (Electron, `desktop/`) and the web app
 * (Phase 1b, Plan/04 §2.2-2.3).
 *
 * The shell's preload exposes ONE global, `window.worldwatcherDesktop`, with exactly this shape.
 * In a plain browser it is undefined, and every capability below has a browser fallback - read
 * it only through `getDesktopShell()` and check for null. Nothing in the app may require it.
 *
 * Automation IPC (main <-> renderer), carried by `automation.*` below:
 *   main -> renderer  `automation:request`   AutomationRequest
 *   renderer -> main  `automation:response`  AutomationResponse   (same `id`)
 *   renderer -> main  `automation:event`     AutomationEvent      (fanned out to WS /automation/events)
 * Screenshots never cross this channel: main takes them with `webContents.capturePage`. */

export interface DesktopSaveFileOptions {
  /** Suggested file name, e.g. "Sword Coast.png". */
  suggestedName: string;
  /** e.g. [{ name: 'PNG image', extensions: ['png'] }] */
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface DesktopSaveResult {
  /** False when the user cancelled the dialog. */
  saved: boolean;
  filePath?: string;
}

export interface AssetPackInfo {
  /** Folder name under the Wonderdraft assets root, e.g. "Forgotten Adventures". */
  name: string;
  /** Absolute path on disk. */
  path: string;
  /** Image files found under it (recursive count, capped scan); -1 for an unreadable zip. */
  fileCount: number;
  /** A pack folder, or a `.zip` in the assets root (a folder of the same name wins). */
  kind?: 'folder' | 'zip';
}

export interface AutomationSettings {
  enabled: boolean;
  /** Bridge HTTP/WS port on 127.0.0.1. */
  port: number;
  token: string;
  /** Chrome DevTools Protocol port; open only when the bridge was enabled at launch. Null otherwise. */
  devtoolsPort: number | null;
  /** True when `enabled` changed since launch and the CDP port needs a restart to follow. */
  restartRequired: boolean;
}

export type AutomationMethod = 'schema' | 'command' | 'document';

export interface AutomationRequest {
  id: string;
  method: AutomationMethod;
  /** `command`: { commands: Array<{ name: string; args?: unknown }> } (a batch is one undo step).
   *  `document`: { select?: string[] }   `schema`: unused. */
  payload?: unknown;
}

export interface AutomationResponse {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface AutomationEvent {
  type: string;
  data?: unknown;
}

export interface DesktopShell {
  /** Shell version (desktop/package.json). */
  version: string;
  /** Which shell-only capabilities are live in this build. */
  capabilities: {
    nativeSave: boolean;
    wonderdraftAssets: boolean;
    automation: boolean;
  };
  /** Native "Save as" for bytes the app already has. */
  saveFile(data: ArrayBuffer | Uint8Array, options: DesktopSaveFileOptions): Promise<DesktopSaveResult>;
  /** Native "Save as" for a URL the shell downloads itself (e.g. an exported 8K PNG from /assets/{id}),
   * so the bytes never pass through the renderer's heap. */
  saveUrl(url: string, options: DesktopSaveFileOptions): Promise<DesktopSaveResult>;
  /** Native folder picker. Null when cancelled. */
  pickFolder(title?: string): Promise<string | null>;
  /** `%APPDATA%\Wonderdraft\assets` (null when it doesn't exist) and the packs inside it. */
  wonderdraftAssets(): Promise<{ root: string | null; packs: AssetPackInfo[] }>;
  /** Backend supervisor state, for Settings and the status bar. */
  backendStatus(): Promise<{ port: number; running: boolean; restarts: number; adopted: boolean; logFile: string }>;
  automation: {
    getSettings(): Promise<AutomationSettings>;
    setEnabled(enabled: boolean): Promise<AutomationSettings>;
    resetToken(): Promise<AutomationSettings>;
    /** Subscribe to bridge requests. Returns an unsubscribe. */
    onRequest(handler: (req: AutomationRequest) => void): () => void;
    respond(res: AutomationResponse): void;
    emit(event: AutomationEvent): void;
  };
}

declare global {
  interface Window {
    worldwatcherDesktop?: DesktopShell;
  }
}

/** The desktop shell when running inside it, else null (browser). */
export function getDesktopShell(): DesktopShell | null {
  return typeof window !== 'undefined' && window.worldwatcherDesktop ? window.worldwatcherDesktop : null;
}
