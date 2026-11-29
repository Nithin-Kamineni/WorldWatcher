// Remember the main window's size, position and maximised state (userData/window-state.json).
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { screen } from 'electron';

const DEFAULTS = { width: 1600, height: 960 };

/** @param {string} userDataDir */
export function loadWindowState(userDataDir) {
  const file = path.join(userDataDir, 'window-state.json');
  /** @type {{ x?: number; y?: number; width: number; height: number; maximized?: boolean }} */
  let s = { ...DEFAULTS };
  try {
    s = { ...s, ...JSON.parse(readFileSync(file, 'utf8')) };
  } catch {
    /* first launch */
  }
  // Drop a position that is no longer on any display (a monitor was unplugged).
  if (typeof s.x === 'number' && typeof s.y === 'number') {
    const visible = screen.getAllDisplays().some(({ workArea: a }) => s.x + 100 > a.x && s.x < a.x + a.width - 100 && s.y >= a.y - 10 && s.y < a.y + a.height - 100);
    if (!visible) {
      delete s.x;
      delete s.y;
    }
  }
  s.width = Math.max(800, s.width);
  s.height = Math.max(600, s.height);
  return {
    bounds: s,
    /** @param {import('electron').BrowserWindow} win */
    track(win) {
      let timer = /** @type {NodeJS.Timeout | null} */ (null);
      const save = () => {
        if (win.isDestroyed()) return;
        const maximized = win.isMaximized();
        const b = maximized || win.isMinimized() || win.isFullScreen() ? win.getNormalBounds() : win.getBounds();
        try {
          writeFileSync(file, JSON.stringify({ ...b, maximized }));
        } catch {
          /* best-effort */
        }
      };
      const later = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(save, 400);
      };
      win.on('resize', later);
      win.on('move', later);
      win.on('maximize', later);
      win.on('unmaximize', later);
      win.on('close', save);
    },
  };
}
