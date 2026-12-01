import { create } from 'zustand';

/** Session-only editor chrome (Phase 9): the `?` keyboard-shortcuts sheet, the command
 * palette's argument form and (Plan/11 UI6) its Assign-key dialog. Not persisted - preferences live in useEditorUiStore. */

export interface PaletteFormRequest {
  /** Registry command name. */
  name: string;
  title: string;
  description: string;
  /** Plan/11 UI6: 'assign' = the form's main button freezes the arguments for a key instead of
   * running (Ctrl+Enter / right-click "Assign key…" on a form row). Default 'run'. */
  mode?: 'run' | 'assign';
  /** Skip the form: these arguments are final, the command's `confirm` asked a question - show it
   * inside the palette with Confirm / Cancel (a direct row, or a key bound to the command). */
  confirm?: { args: Record<string, unknown>; message: string };
}

/** Plan/11 UI6: "Assign key…" for a palette command, its arguments already frozen. */
export interface AssignKeyRequest {
  name: string;
  title: string;
  /** Frozen arguments (picker sentinels kept). */
  args: Record<string, unknown>;
  /** "Layer: the active layer" - shown in the dialog and the `?` sheet. */
  summary: string;
}

interface EditorChromeState {
  shortcutsOpen: boolean;
  /** Focus this binding's row when the sheet opens (the "Change key" link in a tooltip). */
  shortcutsFocus: string | null;
  paletteForm: PaletteFormRequest | null;
  assignKey: AssignKeyRequest | null;
  /** Bumped to open the History popover from somewhere else - the Map menu's "Snapshots…" and
   * Ctrl+Alt+S. A counter rather than a boolean because the popover anchors to its own button:
   * it watches this change and opens itself, so there is still only one popover (Plan/11 UI1). */
  historyRequest: number;
  /** Same trick for the grid settings: the view cluster's `#` opens them on right-click, and the
   * panel that holds them (the sidebar's in UI1, Style › Grid from UI2) expands itself. */
  gridPanelRequest: number;
  openShortcuts: (focus?: string | null) => void;
  closeShortcuts: () => void;
  openPaletteForm: (req: PaletteFormRequest) => void;
  closePaletteForm: () => void;
  openAssignKey: (req: AssignKeyRequest) => void;
  closeAssignKey: () => void;
  openHistory: () => void;
  openGridPanel: () => void;
}

export const useEditorChromeStore = create<EditorChromeState>((set) => ({
  shortcutsOpen: false,
  shortcutsFocus: null,
  paletteForm: null,
  assignKey: null,
  historyRequest: 0,
  gridPanelRequest: 0,
  openShortcuts: (focus = null) => set({ shortcutsOpen: true, shortcutsFocus: focus }),
  closeShortcuts: () => set({ shortcutsOpen: false, shortcutsFocus: null }),
  openPaletteForm: (req) => set({ paletteForm: req }),
  closePaletteForm: () => set({ paletteForm: null }),
  openAssignKey: (req) => set({ assignKey: req, paletteForm: null }),
  closeAssignKey: () => set({ assignKey: null }),
  openHistory: () => set((s) => ({ historyRequest: s.historyRequest + 1 })),
  openGridPanel: () => set((s) => ({ gridPanelRequest: s.gridPanelRequest + 1 })),
}));
