/** Global single-key hotkeys (`D` for dice, Enter for the chat composer, Ctrl+. for a quick
 * note) and the one rule they all share: never while the DM is typing somewhere.
 *
 * Pure over a structural event shape so it is testable without a DOM. */

/** The parts of a KeyboardEvent these checks read. */
export interface HotkeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  /** The physical key ('KeyN'). Read where a modifier changes `key` - Option+Shift+N on a Mac
   * reports `key` as a symbol, not 'N'. */
  code?: string;
  target: EventTarget | null;
}

interface ElementLike {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
}

/** True for a text field, a textarea, a select or any contenteditable (TipTap) - the places a
 * letter key is text, not a command. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as ElementLike | null;
  if (!el?.tagName) return false;
  const tag = el.tagName.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el.isContentEditable;
}

/** True when focus sits inside an open dialog or menu - a hotkey must not act behind it. */
export function isInsideOverlay(target: EventTarget | null): boolean {
  const el = target as ElementLike | null;
  return !!el?.closest?.('[role=dialog],[role=menu],[role=listbox],[role=alertdialog]');
}

/** `D` with no modifiers, not auto-repeated, not while typing or inside a dialog. */
export function isDiceHotkey(e: HotkeyEventLike): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return false;
  if (e.key !== 'd' && e.key !== 'D') return false;
  return !isTypingTarget(e.target) && !isInsideOverlay(e.target);
}

/** Ctrl+. (Cmd+. on a Mac) - the quick session note. Works while typing: it is a chord, so it
 * can never be text. */
export function isQuickNoteHotkey(e: HotkeyEventLike): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && e.key === '.' && !e.repeat;
}

/** A bare Enter with focus on nothing in particular (the page body, a pane's background) -
 * jumps to the chat composer. Enter on a button, a link, a mention or a field keeps its own
 * meaning, so only a non-interactive target counts. */
export function isFocusChatHotkey(e: HotkeyEventLike): boolean {
  if (e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.repeat) return false;
  const el = e.target as ElementLike | null;
  if (!el?.tagName) return true;
  const tag = el.tagName.toUpperCase();
  if (tag === 'BODY' || tag === 'HTML') return true;
  if (isTypingTarget(el as EventTarget) || isInsideOverlay(el as EventTarget)) return false;
  return !el.closest?.('button,a,[role=button],[role=tab],[role=link],[tabindex]:not([tabindex="-1"]),input,textarea,select');
}

export type NewEntityHotkey = 'npc' | 'quest' | 'faction';

/** Alt+Shift+N / Q / F - open the create form for an NPC, quest or faction from any shell page
 * (checklist CK4: one keystroke to the form, instead of palette -> type -> Enter).
 *
 * Alt+Shift because every cheaper combination is taken: bare N/Q/F and Alt+N/Q are the map's
 * initiative and template keys (types/shortcut.ts), Alt+F opens the browser menu on Windows,
 * and no browser binds Alt+Shift+N/Q/F. Not while typing - a field's own Alt+Shift chords
 * (TipTap, OS text selection) keep their meaning - and not from inside a dialog, which would
 * stack one form on another. Matched on `code` so a Mac's Option-modified `key` still works. */
export function newEntityHotkey(e: HotkeyEventLike): NewEntityHotkey | null {
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.repeat) return null;
  if (isTypingTarget(e.target) || isInsideOverlay(e.target)) return null;
  const letter = e.code?.startsWith('Key') ? e.code.slice(3).toLowerCase() : e.key.toLowerCase();
  if (letter === 'n') return 'npc';
  if (letter === 'q') return 'quest';
  if (letter === 'f') return 'faction';
  return null;
}

/** The label shown beside each "New ..." command, so the hotkey is discoverable. */
export const NEW_ENTITY_HOTKEY_LABEL: Record<NewEntityHotkey, string> = {
  npc: 'Alt+Shift+N',
  quest: 'Alt+Shift+Q',
  faction: 'Alt+Shift+F',
};
