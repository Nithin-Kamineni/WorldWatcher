import { describe, expect, it } from 'vitest';
import { isDiceHotkey, isFocusChatHotkey, isQuickNoteHotkey, isTypingTarget, newEntityHotkey, type HotkeyEventLike } from './hotkeys';

/** A minimal stand-in for an element: a tag, optional contenteditable, and which selectors its
 * ancestry matches. */
function el(tagName: string, opts: { editable?: boolean; inside?: string[] } = {}): EventTarget {
  return {
    tagName,
    isContentEditable: !!opts.editable,
    closest: (selector: string) => (opts.inside ?? []).some((s) => selector.includes(s)) || null,
  } as unknown as EventTarget;
}

function key(k: string, target: EventTarget | null, mods: Partial<HotkeyEventLike> = {}): HotkeyEventLike {
  return { key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, target, ...mods };
}

describe('isTypingTarget', () => {
  it('is true for fields and contenteditable, false otherwise', () => {
    expect(isTypingTarget(el('INPUT'))).toBe(true);
    expect(isTypingTarget(el('textarea'))).toBe(true);
    expect(isTypingTarget(el('DIV', { editable: true }))).toBe(true);
    expect(isTypingTarget(el('DIV'))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe('isDiceHotkey', () => {
  it('fires on a bare d or D away from text fields', () => {
    expect(isDiceHotkey(key('d', el('BODY')))).toBe(true);
    expect(isDiceHotkey(key('D', el('BUTTON')))).toBe(true);
  });
  it('never fires while typing, with a modifier, on repeat, or inside a dialog', () => {
    expect(isDiceHotkey(key('d', el('INPUT')))).toBe(false);
    expect(isDiceHotkey(key('d', el('DIV', { editable: true })))).toBe(false);
    expect(isDiceHotkey(key('d', el('BODY'), { ctrlKey: true }))).toBe(false);
    expect(isDiceHotkey(key('d', el('BODY'), { altKey: true }))).toBe(false);
    expect(isDiceHotkey(key('d', el('BODY'), { repeat: true }))).toBe(false);
    expect(isDiceHotkey(key('d', el('BUTTON', { inside: ['[role=dialog]'] })))).toBe(false);
    expect(isDiceHotkey(key('e', el('BODY')))).toBe(false);
  });
});

describe('isQuickNoteHotkey', () => {
  it('is Ctrl+. or Cmd+., even while typing', () => {
    expect(isQuickNoteHotkey(key('.', el('INPUT'), { ctrlKey: true }))).toBe(true);
    expect(isQuickNoteHotkey(key('.', el('BODY'), { metaKey: true }))).toBe(true);
    expect(isQuickNoteHotkey(key('.', el('BODY')))).toBe(false);
  });
});

describe('isFocusChatHotkey', () => {
  it('is a bare Enter on nothing interactive', () => {
    expect(isFocusChatHotkey(key('Enter', el('BODY')))).toBe(true);
    expect(isFocusChatHotkey(key('Enter', el('DIV')))).toBe(true);
  });
  it('leaves Enter on buttons, fields and with modifiers alone', () => {
    expect(isFocusChatHotkey(key('Enter', el('BUTTON', { inside: ['button'] })))).toBe(false);
    expect(isFocusChatHotkey(key('Enter', el('SPAN', { inside: ['[role=button]'] })))).toBe(false);
    expect(isFocusChatHotkey(key('Enter', el('INPUT')))).toBe(false);
    expect(isFocusChatHotkey(key('Enter', el('BODY'), { shiftKey: true }))).toBe(false);
  });
});

describe('newEntityHotkey', () => {
  const chord = { altKey: true, shiftKey: true };
  it('maps Alt+Shift+N / Q / F to NPC / quest / faction', () => {
    expect(newEntityHotkey(key('N', el('BODY'), { ...chord, code: 'KeyN' }))).toBe('npc');
    expect(newEntityHotkey(key('Q', el('BUTTON'), { ...chord, code: 'KeyQ' }))).toBe('quest');
    expect(newEntityHotkey(key('F', el('DIV'), { ...chord, code: 'KeyF' }))).toBe('faction');
  });
  it('reads the physical key, so a Mac Option-modified key still matches', () => {
    expect(newEntityHotkey(key('˜', el('BODY'), { ...chord, code: 'KeyN' }))).toBe('npc');
    expect(newEntityHotkey(key('n', el('BODY'), chord))).toBe('npc');
  });
  it('leaves the map keys and other chords alone', () => {
    expect(newEntityHotkey(key('n', el('BODY')))).toBeNull(); // Next Turn
    expect(newEntityHotkey(key('n', el('BODY'), { altKey: true, code: 'KeyN' }))).toBeNull(); // Previous Turn
    expect(newEntityHotkey(key('q', el('BODY'), { altKey: true, code: 'KeyQ' }))).toBeNull(); // Quick Add
    expect(newEntityHotkey(key('N', el('BODY'), { ...chord, ctrlKey: true, code: 'KeyN' }))).toBeNull();
    expect(newEntityHotkey(key('I', el('BODY'), { ...chord, code: 'KeyI' }))).toBeNull(); // Reroll Initiative
  });
  it('never fires while typing, on repeat, or inside a dialog', () => {
    expect(newEntityHotkey(key('N', el('INPUT'), { ...chord, code: 'KeyN' }))).toBeNull();
    expect(newEntityHotkey(key('N', el('DIV', { editable: true }), { ...chord, code: 'KeyN' }))).toBeNull();
    expect(newEntityHotkey(key('N', el('BODY'), { ...chord, code: 'KeyN', repeat: true }))).toBeNull();
    expect(newEntityHotkey(key('N', el('BUTTON', { inside: ['[role=dialog]'] }), { ...chord, code: 'KeyN' }))).toBeNull();
  });
});
