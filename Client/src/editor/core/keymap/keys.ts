/** Key chords for the editor's remappable hotkeys (Plan/06 §2, P1). One canonical spelling,
 * "Ctrl+Alt+Shift+K", used for storage, lookup and display, so a remap made in the Preferences
 * dialog, by `hotkey.set` or in a hand-edited record all mean the same key. Pure: no DOM. */

export interface KeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey?: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'OS', 'Dead', 'Unidentified', 'Process']);

/** Named keys keep their DOM name; these are the ones a user can type into `hotkey.set`. */
const NAMED: Record<string, string> = {
  tab: 'Tab',
  escape: 'Escape',
  esc: 'Escape',
  enter: 'Enter',
  return: 'Enter',
  space: 'Space',
  ' ': 'Space',
  delete: 'Delete',
  del: 'Delete',
  backspace: 'Backspace',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  up: 'ArrowUp',
  down: 'ArrowDown',
  plus: '+',
  minus: '-',
};

/** The key part of a chord: letters upper-case, F-keys and named keys spelled like the DOM. */
function canonicalBase(raw: string): string | null {
  if (!raw) return null;
  if (raw.length === 1) {
    if (raw === ' ') return 'Space';
    return /[a-z]/i.test(raw) ? raw.toUpperCase() : raw;
  }
  const lower = raw.toLowerCase();
  if (NAMED[lower]) return NAMED[lower];
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return lower.toUpperCase();
  return null;
}

function compose(base: string, ctrl: boolean, alt: boolean, shift: boolean): string {
  return `${ctrl ? 'Ctrl+' : ''}${alt ? 'Alt+' : ''}${shift ? 'Shift+' : ''}${base}`;
}

/** Whether Shift is part of the chord for this key. A punctuation key's character already says
 * Shift was held ('#' is Shift+3 on a US layout, '?' is Shift+/), so it is dropped there - the
 * user pressed "#", not "Shift+#". Letters, digits and named keys keep it. */
function shiftCounts(base: string): boolean {
  return base.length > 1 || /[A-Z0-9]/.test(base);
}

/** The chord a keydown means, or null for a bare modifier / a key we don't bind. */
export function keyFromEvent(e: KeyEventLike): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  const base = canonicalBase(e.key);
  if (!base) return null;
  return compose(base, e.ctrlKey || !!e.metaKey, e.altKey, e.shiftKey && shiftCounts(base));
}

/** Parse a typed chord ("shift+w", "Ctrl + Shift + z", "cmd+k", "#") into the canonical form, or
 * null when it isn't one. '' stays '' (= unbound). */
export function normalizeKey(input: string): string | null {
  if (typeof input !== 'string') return null;
  const s = input.trim();
  if (s === '') return '';
  // "Ctrl++" / "+" : the last '+' is the key itself.
  const parts = s.endsWith('++') ? [...s.slice(0, -2).split('+'), '+'] : s === '+' ? ['+'] : s.split('+');
  const keyPart = parts.pop()!.trim();
  let ctrl = false;
  let alt = false;
  let shift = false;
  for (const m of parts) {
    const t = m.trim().toLowerCase();
    if (t === 'ctrl' || t === 'control' || t === 'cmd' || t === 'command' || t === 'meta' || t === 'mod') ctrl = true;
    else if (t === 'alt' || t === 'option' || t === 'opt') alt = true;
    else if (t === 'shift') shift = true;
    else return null;
  }
  const base = canonicalBase(keyPart);
  if (!base) return null;
  return compose(base, ctrl, alt, shift && shiftCounts(base));
}

/** Why a chord can't be bound, or null when it can. Browser / OS keys are refused (the page
 * never even sees most of them), and so are the keys every editor tool shares (Esc, Enter, Del,
 * arrows, Space-drag, the brush-size brackets, clipboard). */
export function reservedReason(key: string): string | null {
  const k = normalizeKey(key);
  if (k === null) return 'That is not a key this editor can bind.';
  if (k === '') return null;
  if (BROWSER_RESERVED.has(k)) return `${k} belongs to the browser (tabs, windows, reload, address bar) - pick another key.`;
  if (k === 'Ctrl+K') return 'Ctrl+K opens the command palette everywhere in the app.';
  const base = k.split('+').pop()!;
  const mods = k.slice(0, k.length - base.length);
  if (['Escape', 'Enter', 'Delete', 'Backspace', 'Space'].includes(base) && !mods.includes('Ctrl')) return `${base} is shared by every tool (finish, cancel, delete, pan).`;
  if (base.startsWith('Arrow') && !mods.includes('Alt')) return 'The arrow keys nudge whatever is selected.';
  if (['[', ']', '{', '}'].includes(base) && !mods.includes('Ctrl')) return '[ and ] change the brush size (Shift: strength).';
  if (mods === 'Ctrl+' && ['A', 'C', 'V', 'X', 'D'].includes(base)) return `${k} is select all / copy / paste / cut / duplicate.`;
  if (mods === 'Alt+' && (base === 'PageUp' || base === 'PageDown')) return 'Alt+PageUp / PageDown switch floors.';
  return null;
}

const BROWSER_RESERVED = new Set([
  'Ctrl+W',
  'Ctrl+Shift+W',
  'Ctrl+T',
  'Ctrl+Shift+T',
  'Ctrl+N',
  'Ctrl+Shift+N',
  'Ctrl+Tab',
  'Ctrl+Shift+Tab',
  'Ctrl+PageUp',
  'Ctrl+PageDown',
  'Ctrl+Q',
  'Ctrl+R',
  'Ctrl+Shift+R',
  'Ctrl+L',
  'Ctrl+H',
  // Not Ctrl+J: Chrome opens Downloads on it, but a page MAY take it (preventDefault works, unlike
  // Ctrl+W / T / N), and the desktop shell has no Downloads at all. Plan/11 §3.7 gives it to the
  // map chat (chat.toggle).
  'Ctrl+P',
  'Ctrl+F',
  'Ctrl+Shift+I',
  'Ctrl+Shift+J',
  'Ctrl+Shift+C',
  'Ctrl+Shift+Delete',
  'Alt+F4',
  'Alt+Tab',
  'Alt+ArrowLeft',
  'Alt+ArrowRight',
  'Alt+Home',
  'F1',
  'F3',
  'F5',
  'F6',
  'F7',
  'F11',
  'F12',
  'Ctrl+F5',
]);
