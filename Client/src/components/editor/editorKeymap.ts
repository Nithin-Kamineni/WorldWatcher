/** The editor page's side of the hotkey resolver (Phase 9, P1): the binding definitions for the
 * open editor's tools, the live key index, and the hook every chrome component reads keys
 * through - the tool rail's tooltips, the status bar, the `?` sheet and the command palette all
 * go through `useEditorKeymap`, the keyboard handler through `editorKeyIndex`, so a remap shows
 * everywhere at once. */
import { useMemo } from 'react';
import type { Editor } from '../../editor/core/Editor';
import { editorBindings, toolKey as resolveToolKey, type CommandKeys } from '../../editor/core/keymap/bindings';
import { effectiveKey, keyIndex, type BindingDef, type KeyMode, type KeymapOverrides } from '../../editor/core/keymap/keymap';
import { useEditorUiStore } from '../../store/useEditorUiStore';
import { useEditor } from './EditorContext';

const defsCache = new WeakMap<Editor, { tools: number; commandKeys: CommandKeys; defs: BindingDef[] }>();

/** Every binding for this editor's tools, plus the keys assigned to palette commands (`cmd.*`,
 * Plan/11 UI6). Cached; tools register once, at open, and the command keys change only when one
 * is assigned or removed. */
export function editorBindingDefs(editor: Editor): BindingDef[] {
  const commandKeys = useEditorUiStore.getState().commandKeys;
  const hit = defsCache.get(editor);
  if (hit && hit.tools === editor.tools.size && hit.commandKeys === commandKeys) return hit.defs;
  const defs = editorBindings(editor.tools.values(), commandKeys);
  defsCache.set(editor, { tools: editor.tools.size, commandKeys, defs });
  return defs;
}

const indexCache = new WeakMap<Editor, { defs: BindingDef[]; keymap: KeymapOverrides; mode: KeyMode; index: Map<string, string> }>();

/** key chord -> binding id for the open map's mode, with the user's overrides. */
export function editorKeyIndex(editor: Editor): Map<string, string> {
  const defs = editorBindingDefs(editor);
  const keymap = useEditorUiStore.getState().keymap;
  const mode = editor.doc.mode;
  const hit = indexCache.get(editor);
  if (hit && hit.defs === defs && hit.keymap === keymap && hit.mode === mode) return hit.index;
  const index = keyIndex(defs, keymap, mode);
  indexCache.set(editor, { defs, keymap, mode, index });
  return index;
}

export interface EditorKeymap {
  defs: BindingDef[];
  overrides: KeymapOverrides;
  mode: KeyMode;
  /** The live key of a binding in this map's mode ('' = none). */
  keyFor(id: string): string;
  /** The key shown on a tool (its own binding, else the smart B / E key). */
  toolKey(toolId: string): string;
}

export function useEditorKeymap(): EditorKeymap {
  const editor = useEditor();
  const overrides = useEditorUiStore((s) => s.keymap);
  // Subscribed so an assigned command key re-renders its readers (the `?` sheet's Commands).
  useEditorUiStore((s) => s.commandKeys);
  const mode = editor.doc.mode;
  const defs = editorBindingDefs(editor);
  return useMemo(() => {
    const byId = new Map(defs.map((d) => [d.id, d] as const));
    return {
      defs,
      overrides,
      mode,
      keyFor: (id: string) => {
        const d = byId.get(id);
        return d ? effectiveKey(d, overrides, mode) : '';
      },
      toolKey: (toolId: string) => resolveToolKey(defs, overrides, toolId, mode),
    };
  }, [defs, overrides, mode]);
}

/** "Export PNG (Ctrl+E)" - a tooltip title with the live key, or the label alone. */
export function withKey(label: string, key: string): string {
  return key ? `${label} (${key})` : label;
}

const NON_TEXT_INPUTS = new Set(['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file']);
/** Keys a focused slider / switch / button uses itself. */
const CONTROL_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' ', 'Enter', 'Home', 'End', 'PageUp', 'PageDown']);

/** Whether the editor's keyboard handling should leave this key alone: typing in a text field
 * owns every key; a slider / switch (MUI renders real range / checkbox inputs, and they keep
 * focus after a click) owns only the keys it uses - Esc, letters and the rest still reach the
 * editor (ED2a: an Esc meant for the lasso was swallowed by the panel's focused control). */
export function editorKeyBlocked(t: HTMLElement | null, key: string): boolean {
  if (!t) return false;
  if (t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return true;
  if (t.tagName !== 'INPUT') return false;
  if (!NON_TEXT_INPUTS.has((t as HTMLInputElement).type)) return true;
  return CONTROL_KEYS.has(key);
}

/** Whether `t` is inside an OPEN modal (dialog, menu, popover): its keys are its own. A closed
 * dialog's leftover focus, or a non-modal card (the tour), no longer blocks the editor (ED2a). */
export function inOpenModal(t: HTMLElement | null): boolean {
  const m = t?.closest?.('.MuiModal-root, [role="menu"]');
  if (!m) return false;
  return !m.classList.contains('MuiModal-hidden') && m.isConnected && m.getAttribute('aria-hidden') !== 'true';
}
