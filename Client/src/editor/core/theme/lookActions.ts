/** The look edits the Look panel and the automation bridge both make - each ONE undoable
 * `editor.patch` on `themeId` / `themeOverrides`, so the UI and an AI client do exactly the same
 * thing. No React, no Pixi. */
import type { Editor } from '../Editor';
import { getTheme, sanitizeOverrides, sanitizeValue } from './resolve';
import { LOOK_FIELDS, type LookKey, type LookOverrides } from './types';

/** Apply a theme whole (Wonderdraft's "apply theme"): its values replace every override. */
export async function setTheme(editor: Editor, themeId: string, keepOverrides = false): Promise<void> {
  const theme = getTheme(themeId);
  if (!theme) throw new Error(`No theme "${themeId}".`);
  const changes: Array<{ path: string[]; value: unknown }> = [{ path: ['themeId'], value: themeId }];
  if (!keepOverrides) changes.push({ path: ['themeOverrides'], value: {} });
  return editor.patch(`Theme: ${theme.name}`, changes);
}

/** Merge `values` into the overrides. Invalid values are rejected with a reason, not dropped. */
export async function setLook(editor: Editor, values: LookOverrides, label?: string): Promise<void> {
  const bad: string[] = [];
  for (const [k, v] of Object.entries(values)) {
    if (!(k in LOOK_FIELDS)) bad.push(`${k}: not a look setting`);
    else if (sanitizeValue(k as LookKey, v) === undefined) bad.push(`${k}: invalid value ${JSON.stringify(v)}`);
  }
  if (bad.length) throw new Error(`Look: ${bad.join('; ')}`);
  const next = { ...sanitizeOverrides(editor.doc.themeOverrides), ...sanitizeOverrides(values) };
  const keys = Object.keys(values) as LookKey[];
  return editor.patch(label ?? (keys.length === 1 ? `Look: ${LOOK_FIELDS[keys[0]].label}` : 'Change look'), [{ path: ['themeOverrides'], value: next }]);
}

/** Drop overrides (all, or the listed keys) so the theme's values show again. */
export async function resetLook(editor: Editor, keys?: LookKey[]): Promise<void> {
  const current = sanitizeOverrides(editor.doc.themeOverrides) as Record<string, unknown>;
  const next = keys ? Object.fromEntries(Object.entries(current).filter(([k]) => !keys.includes(k as LookKey))) : {};
  const label = keys?.length === 1 ? `Reset ${LOOK_FIELDS[keys[0]].label}` : 'Reset look to theme';
  return editor.patch(label, [{ path: ['themeOverrides'], value: next }]);
}
