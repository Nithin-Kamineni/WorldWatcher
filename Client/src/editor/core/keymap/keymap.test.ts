import { describe, expect, it } from 'vitest';
import { keyFromEvent, normalizeKey, reservedReason } from './keys';
import { clashMessage, effectiveKey, isCustomised, keyIndex, listBindings, resetBinding, sanitizeKeymap, setBinding, type BindingDef, type KeymapOverrides } from './keymap';
import { ACTION_BINDINGS, SMART_BRUSH_ID, editorBindings, toolKey } from './bindings';
import type { Tool } from '../tools/types';

const ev = (key: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean } = {}) => ({ key, ctrlKey: !!mods.ctrl, metaKey: !!mods.meta, shiftKey: !!mods.shift, altKey: !!mods.alt });

describe('keys', () => {
  it('canonicalises events', () => {
    expect(keyFromEvent(ev('w'))).toBe('W');
    expect(keyFromEvent(ev('W', { shift: true }))).toBe('Shift+W');
    expect(keyFromEvent(ev('z', { ctrl: true, shift: true }))).toBe('Ctrl+Shift+Z');
    expect(keyFromEvent(ev('k', { meta: true }))).toBe('Ctrl+K');
    // Punctuation already carries Shift.
    expect(keyFromEvent(ev('#', { shift: true }))).toBe('#');
    expect(keyFromEvent(ev('?', { shift: true }))).toBe('?');
    expect(keyFromEvent(ev('Tab'))).toBe('Tab');
    expect(keyFromEvent(ev('Shift', { shift: true }))).toBeNull();
    expect(keyFromEvent(ev('Control', { ctrl: true }))).toBeNull();
    expect(keyFromEvent(ev('F2', { alt: true }))).toBe('Alt+F2');
  });

  it('parses typed chords', () => {
    expect(normalizeKey('shift+w')).toBe('Shift+W');
    expect(normalizeKey(' Ctrl + Shift + z ')).toBe('Ctrl+Shift+Z');
    expect(normalizeKey('cmd+alt+k')).toBe('Ctrl+Alt+K');
    expect(normalizeKey('Ctrl++')).toBe('Ctrl++');
    expect(normalizeKey('#')).toBe('#');
    expect(normalizeKey('shift+#')).toBe('#');
    expect(normalizeKey('')).toBe('');
    expect(normalizeKey('hyper+w')).toBeNull();
    expect(normalizeKey('Ctrl+')).toBeNull();
    expect(normalizeKey('escape')).toBe('Escape');
  });

  it('refuses browser and shared keys', () => {
    for (const k of ['Ctrl+W', 'Ctrl+T', 'Ctrl+N', 'Ctrl+Tab', 'ctrl+shift+t', 'F5', 'Alt+F4', 'Ctrl+K', 'Escape', 'Delete', 'ArrowLeft', '[', 'Ctrl+C', 'Alt+PageUp'])
      expect(reservedReason(k), k).not.toBeNull();
    for (const k of ['W', 'Shift+W', 'Ctrl+Alt+K', 'F2', '#', 'Ctrl+Shift+E', 'Alt+ArrowUp', '']) expect(reservedReason(k), k).toBeNull();
  });
});

const tool = (id: string, label: string, hotkey: string, extra: Partial<Tool> = {}): Tool => ({ id, label, hotkey, group: 'battle', hint: `${label} hint`, cursor: 'default', ...extra });

const TOOLS: Tool[] = [
  tool('select', 'Select', 'V', { group: 'navigate' }),
  tool('brush', 'Paint brush', 'B'),
  tool('eraser', 'Eraser', 'E'),
  tool('landBrush', 'Land brush', 'B', { modes: ['atlas'] }),
  tool('freshwaterBrush', 'Freshwater brush', 'W', { hotkeyByMode: { battlemap: '' } }),
  tool('freshwaterEraser', 'Freshwater eraser', 'Shift+W', { hotkeyByMode: { battlemap: '' } }),
  tool('wall', 'Wall', 'W', { modes: ['battlemap'] }),
  tool('wallEdit', 'Edit walls', 'Shift+W', { modes: ['battlemap'] }),
  tool('door', 'Door', 'D', { modes: ['battlemap'] }),
  tool('pin', 'Pin', 'N', { modes: ['atlas'] }),
];
const defs = editorBindings(TOOLS);
const def = (id: string) => defs.find((d) => d.id === id)!;

describe('bindings', () => {
  it('derive defaults from the tools, per mode', () => {
    expect(effectiveKey(def('tool.wall'), {}, 'battlemap')).toBe('W');
    expect(effectiveKey(def('tool.wall'), {}, 'atlas')).toBe('');
    expect(effectiveKey(def('tool.freshwaterBrush'), {}, 'atlas')).toBe('W');
    expect(effectiveKey(def('tool.freshwaterBrush'), {}, 'battlemap')).toBe('');
    expect(effectiveKey(def(SMART_BRUSH_ID), {}, 'atlas')).toBe('B');
    // The brushes B chooses between have no key of their own - B shows on them through toolKey.
    expect(effectiveKey(def('tool.landBrush'), {}, 'atlas')).toBe('');
    expect(toolKey(defs, {}, 'landBrush', 'atlas')).toBe('B');
    expect(toolKey(defs, {}, 'eraser', 'battlemap')).toBe('E');
  });

  it('have no duplicate default key in a mode (real tool set shape)', () => {
    for (const m of ['atlas', 'battlemap'] as const) {
      const seen = new Map<string, string>();
      for (const d of defs) {
        const k = effectiveKey(d, {}, m);
        if (!k) continue;
        expect(seen.get(k), `${k} in ${m}: ${d.id} vs ${seen.get(k)}`).toBeUndefined();
        seen.set(k, d.id);
      }
    }
  });

  it('every action default is bindable', () => {
    for (const a of ACTION_BINDINGS) for (const k of Object.values(a.defaults)) expect(reservedReason(k!), `${a.id} ${k}`).toBeNull();
  });
});

describe('keymap', () => {
  it('indexes keys per mode', () => {
    const bm = keyIndex(defs, {}, 'battlemap');
    expect(bm.get('W')).toBe('tool.wall');
    expect(bm.get('Shift+W')).toBe('tool.wallEdit');
    expect(keyIndex(defs, {}, 'atlas').get('W')).toBe('tool.freshwaterBrush');
  });

  it('sets a free key, per mode or both', () => {
    const r = setBinding(defs, {}, 'tool.door', 'Shift+D', 'battlemap');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(effectiveKey(def('tool.door'), r.overrides, 'battlemap')).toBe('Shift+D');
    expect(keyIndex(defs, r.overrides, 'battlemap').get('D')).toBeUndefined();
    const b = setBinding(defs, {}, 'tool.select', 'Q', 'both');
    expect(b.ok && b.overrides['tool.select']).toEqual({ both: 'Q' });
  });

  it('reports a clash with the prompt line, and swaps on request', () => {
    const r = setBinding(defs, {}, 'tool.door', 'Shift+W', 'battlemap');
    expect(r.ok).toBe(false);
    if (r.ok || r.reason !== 'clash') throw new Error('expected a clash');
    expect(r.message).toBe('Shift+W is Edit walls in battlemaps');
    const s = setBinding(defs, {}, 'tool.door', 'Shift+W', 'battlemap', { swap: true });
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    expect(effectiveKey(def('tool.door'), s.overrides, 'battlemap')).toBe('Shift+W');
    expect(effectiveKey(def('tool.wallEdit'), s.overrides, 'battlemap')).toBe('D');
    expect(s.swapped.map((c) => c.id)).toEqual(['tool.wallEdit']);
  });

  it('a clash in both modes names both', () => {
    const r = setBinding(defs, {}, 'tool.select', 'Shift+W', 'both');
    expect(!r.ok && r.message).toBe('Shift+W is Freshwater eraser in atlas maps and Edit walls in battlemaps');
    expect(clashMessage('A', [{ id: 'x', label: 'X', mode: 'atlas', key: 'A' }, { id: 'x', label: 'X', mode: 'battlemap', key: 'A' }])).toBe('A is X in both map modes');
  });

  it('refuses reserved keys and unknown ids', () => {
    const r = setBinding(defs, {}, 'tool.wall', 'Ctrl+W', 'battlemap');
    expect(!r.ok && r.reason).toBe('reserved');
    expect((setBinding(defs, {}, 'nope', 'Q', 'both') as { reason: string }).reason).toBe('unknown');
    expect((setBinding(defs, {}, 'tool.pin', 'Q', 'battlemap') as { reason: string }).reason).toBe('mode');
    expect((setBinding(defs, {}, 'tool.pin', 'hyper+q', 'atlas') as { reason: string }).reason).toBe('invalid');
  });

  it('unbinds with an empty key, tidies back-to-default, resets', () => {
    const u = setBinding(defs, {}, 'tool.door', '', 'battlemap');
    expect(u.ok && effectiveKey(def('tool.door'), u.overrides, 'battlemap')).toBe('');
    const back = setBinding(defs, u.ok ? u.overrides : {}, 'tool.door', 'D', 'battlemap');
    expect(back.ok && back.overrides).toEqual({});
    const o: KeymapOverrides = { 'tool.door': { battlemap: 'Q' }, 'tool.wall': { battlemap: 'Shift+Q' } };
    expect(isCustomised(def('tool.door'), o)).toBe(true);
    expect(resetBinding(o, 'tool.door')).toEqual({ 'tool.wall': { battlemap: 'Shift+Q' } });
    expect(resetBinding(o)).toEqual({});
  });

  it('splitting a both-override keeps the other mode', () => {
    const o: KeymapOverrides = { 'tool.select': { both: 'Q' } };
    const r = setBinding(defs, o, 'tool.select', 'Shift+Q', 'atlas');
    expect(r.ok && r.overrides['tool.select']).toEqual({ atlas: 'Shift+Q', battlemap: 'Q' });
  });

  it('sanitises a hand-made / legacy record', () => {
    const raw = { 'tool.door': { battlemap: 'shift+d', atlas: 7 }, junk: 'x', 'tool.wall': { both: 'Ctrl+W' }, '': { atlas: 'Q' }, list: [1] };
    expect(sanitizeKeymap(raw)).toEqual({ 'tool.door': { battlemap: 'Shift+D' } });
    expect(sanitizeKeymap(null)).toEqual({});
    expect(sanitizeKeymap([1, 2])).toEqual({});
  });

  it('lists rows with null for a missing mode', () => {
    const rows = listBindings(defs, { 'tool.door': { battlemap: 'Q' } });
    const door = rows.find((r) => r.id === 'tool.door')!;
    expect(door).toMatchObject({ atlas: null, battlemap: 'Q', customised: true });
    const _typed: BindingDef = def('tool.select');
    expect(_typed.group).toBe('Navigate');
  });
});
