import { create } from 'zustand';

/** Session-only editor chrome (Phase 9): the `?` keyboard-shortcuts sheet and the command
 * palette's argument form. Not persisted - preferences live in useEditorUiStore. */

export interface PaletteFormRequest {
  /** Registry command name. */
  name: string;
  title: string;
  description: string;
}

interface EditorChromeState {
  shortcutsOpen: boolean;
  /** Focus this binding's row when the sheet opens (the "Change key" link in a tooltip). */
  shortcutsFocus: string | null;
  paletteForm: PaletteFormRequest | null;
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
  openHistory: () => void;
  openGridPanel: () => void;
}

export const useEditorChromeStore = create<EditorChromeState>((set) => ({
  shortcutsOpen: false,
  shortcutsFocus: null,
  paletteForm: null,
  historyRequest: 0,
  gridPanelRequest: 0,
  openShortcuts: (focus = null) => set({ shortcutsOpen: true, shortcutsFocus: focus }),
  closeShortcuts: () => set({ shortcutsOpen: false, shortcutsFocus: null }),
  openPaletteForm: (req) => set({ paletteForm: req }),
  closePaletteForm: () => set({ paletteForm: null }),
  openHistory: () => set((s) => ({ historyRequest: s.historyRequest + 1 })),
  openGridPanel: () => set((s) => ({ gridPanelRequest: s.gridPanelRequest + 1 })),
}));
