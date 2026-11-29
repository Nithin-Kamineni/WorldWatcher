/** Whether this build/session mounts the automation bridge's renderer half (Phase 1b). Kept apart
 * from the bridge itself so App's entry chunk only pays for this check, not for the bridge. */
import { getDesktopShell } from '../desktop/shellApi';

/** Dev builds and e2e builds (VITE_EDITOR_SPIKE=1) expose `window.worldwatcher.automation`. */
export const AUTOMATION_BROWSER_API = import.meta.env.DEV || import.meta.env.VITE_EDITOR_SPIKE === '1';

/** Mount the bridge: inside the desktop shell with automation available, or in a dev/e2e build. */
export function automationAvailable(): boolean {
  return !!getDesktopShell()?.capabilities.automation || AUTOMATION_BROWSER_API;
}
