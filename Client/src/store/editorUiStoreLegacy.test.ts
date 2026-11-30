import { describe, expect, it } from 'vitest';

// A hand-made record in the shape a pre-Phase-9 build persisted (version 1: consent, profile,
// tool options - no keymap, tour, presets or recent commands), loaded through the real persist
// middleware. CLAUDE.md: tolerate older records, verify against one, not cleared storage.

class MemoryStorage {
  private data = new Map<string, string>();
  getItem(k: string) {
    return this.data.has(k) ? this.data.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, String(v));
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
  clear() {
    this.data.clear();
  }
  key(i: number) {
    return [...this.data.keys()][i] ?? null;
  }
  get length() {
    return this.data.size;
  }
}

describe('useEditorUiStore - legacy records', () => {
  it('a v1 record keeps its consent and tool options and gets Phase 9 defaults', async () => {
    const storage = new MemoryStorage();
    // defineProperty: newer Node versions ship a read-only `localStorage` getter.
    Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
    // zustand's default persist storage reads `window.localStorage`.
    if (typeof (globalThis as { window?: unknown }).window === 'undefined') Object.defineProperty(globalThis, 'window', { value: globalThis, configurable: true, writable: true });
    storage.setItem(
      'worldwatcher-editor-ui',
      JSON.stringify({ version: 1, state: { rememberedConsent: 'allowed', profileOverride: 'high', toolOptions: { brush: { size: 40, hardness: 0.5, strength: 0.8 } }, lastToolId: 'brush', panelsHidden: false } }),
    );
    const { useEditorUiStore } = await import('./useEditorUiStore');
    await useEditorUiStore.persist.rehydrate();
    const s = useEditorUiStore.getState();
    expect(s.rememberedConsent).toBe('allowed');
    expect(s.profileOverride).toBe('high');
    expect(s.toolOptions.brush.size).toBe(40);
    expect(s.keymap).toEqual({});
    expect(s.editorTourSeen).toBe(false);
    expect(s.labelPresetByMode).toEqual({});
    expect(s.recentPaletteCommands).toEqual([]);

    // A junk Phase 9 record: bad keys and types dropped, the good ones kept.
    storage.setItem(
      'worldwatcher-editor-ui',
      JSON.stringify({
        version: 2,
        state: {
          rememberedConsent: 'basic',
          keymap: { 'tool.door': { battlemap: 'shift+q' }, 'tool.wall': { both: 'Ctrl+W' }, x: 5 },
          editorTourSeen: 'yes',
          labelPresetByMode: { atlas: 'city', battlemap: 7 },
          overlayTemplates: { compass: { styleId: 'wd-1', size: 40 }, frame: 'x' },
          recentPaletteCommands: ['cmd:grid.toggle', 3],
        },
      }),
    );
    await useEditorUiStore.persist.rehydrate();
    const t = useEditorUiStore.getState();
    expect(t.keymap).toEqual({ 'tool.door': { battlemap: 'Shift+Q' } });
    expect(t.editorTourSeen).toBe(false);
    expect(t.labelPresetByMode).toEqual({ atlas: 'city' });
    expect(t.overlayTemplates).toEqual({ compass: { styleId: 'wd-1' } });
    expect(t.recentPaletteCommands).toEqual(['cmd:grid.toggle']);

    // And a write persists as version 2.
    t.setKeymap({ 'tool.door': { battlemap: 'Shift+D' } });
    expect(JSON.parse(storage.getItem('worldwatcher-editor-ui')!).version).toBe(2);
  });
});
