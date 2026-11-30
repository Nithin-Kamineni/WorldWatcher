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
  openShortcuts: (focus?: string | null) => void;
  closeShortcuts: () => void;
  openPaletteForm: (req: PaletteFormRequest) => void;
  closePaletteForm: () => void;
}

export const useEditorChromeStore = create<EditorChromeState>((set) => ({
  shortcutsOpen: false,
  shortcutsFocus: null,
  paletteForm: null,
  openShortcuts: (focus = null) => set({ shortcutsOpen: true, shortcutsFocus: focus }),
  closeShortcuts: () => set({ shortcutsOpen: false, shortcutsFocus: null }),
  openPaletteForm: (req) => set({ paletteForm: req }),
  closePaletteForm: () => set({ paletteForm: null }),
}));
