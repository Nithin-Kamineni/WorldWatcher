import { describe, expect, it } from 'vitest';

// A hand-made record in the shape a pre-Phase-9 build persisted (version 1: consent, profile,
// tool options - no keymap, tour, presets or recent commands), loaded through the real persist
// middleware. CLAUDE.md: tolerate older records, verify against one, not cleared storage.
//
// Plan/11 UI2 added version 3 (the inspector tab per mode, each tool's "More" state, the open
// Style accordion). A v1 and a v2 record must still load, with those three at their defaults.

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
    // No rehydrate() yet: persist hydrates while the module is still evaluating, and anything
    // `merge` reaches for that is declared BELOW the store is in the temporal dead zone there.
    // When that throws, the whole record is lost - consent included, so the hardware dialog comes
    // back for a DM who already answered it. Check the automatic pass first (Plan/11 UI2).
    expect(useEditorUiStore.getState().rememberedConsent, 'the automatic hydration threw').toBe('allowed');
    await useEditorUiStore.persist.rehydrate();
    const s = useEditorUiStore.getState();
    expect(s.rememberedConsent).toBe('allowed');
    expect(s.profileOverride).toBe('high');
    expect(s.toolOptions.brush.size).toBe(40);
    expect(s.keymap).toEqual({});
    expect(s.editorTourSeen).toBe(false);
    expect(s.labelPresetByMode).toEqual({});
    expect(s.recentPaletteCommands).toEqual([]);
    // Plan/11 UI2 (v3): a v1 record opens on the Tool tab with every "More" closed.
    expect(s.inspectorTabByMode).toEqual({});
    expect(s.toolMoreOpen).toEqual({});
    expect(s.styleSection).toBeNull();

    // A junk Phase 9 record: bad keys and types dropped, the good ones kept. It is a full v2
    // record, so it also pins that v2 -> v3 keeps everything Phase 9 stored.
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
    expect(t.inspectorTabByMode).toEqual({});
    expect(t.toolMoreOpen).toEqual({});
    expect(t.styleSection).toBeNull();

    // And a write persists as version 3.
    t.setKeymap({ 'tool.door': { battlemap: 'Shift+D' } });
    expect(JSON.parse(storage.getItem('worldwatcher-editor-ui')!).version).toBe(3);

    // A junk Plan/11 UI2 record: the same rule for the three new fields. (Same `storage`, because
    // zustand's default persist storage resolves `localStorage` once, when the store is made.)
    storage.setItem(
      'worldwatcher-editor-ui',
      JSON.stringify({
        version: 3,
        state: {
          inspectorTabByMode: { atlas: 'style', battlemap: 'chat', other: 'tool' },
          toolMoreOpen: { label: true, path: 'yes', stamp: false },
          styleSection: 7,
        },
      }),
    );
    await useEditorUiStore.persist.rehydrate();
    const u = useEditorUiStore.getState();
    // 'chat' is not a tab yet (UI8) and 'other' is not a mode, so both go.
    expect(u.inspectorTabByMode).toEqual({ atlas: 'style' });
    expect(u.toolMoreOpen).toEqual({ label: true, stamp: false });
    expect(u.styleSection).toBeNull();
    // No command keys in any record before UI6.
    expect(u.commandKeys).toEqual({});

    // Plan/11 UI6 (still v3, additive): keys for palette commands. Junk entries go, and so does
    // an entry whose binding has no key in the stored keymap.
    storage.setItem(
      'worldwatcher-editor-ui',
      JSON.stringify({
        version: 3,
        state: {
          keymap: { 'cmd.grid.toggle': { both: 'Ctrl+Alt+G' }, 'cmd.layer.delete': { both: 'Ctrl+Alt+D' } },
          commandKeys: {
            'cmd.grid.toggle': { name: 'grid.toggle', args: {}, label: 'Grid: toggle' },
            'cmd.layer.delete': { name: 'layer.delete', args: { layerId: '$active' }, label: 'Layer: delete', summary: 'Layer: the active layer' },
            'cmd.label.delete': { name: 'label.delete', args: { ids: '$selection' }, label: 'Label: delete' }, // no key bound
            'cmd.wrong': { name: 'other.name', args: {} }, // id and name disagree
            'tool.door': { name: 'door' }, // not a command binding
          },
        },
      }),
    );
    await useEditorUiStore.persist.rehydrate();
    const c = useEditorUiStore.getState();
    expect(Object.keys(c.commandKeys).sort()).toEqual(['cmd.grid.toggle', 'cmd.layer.delete']);
    expect(c.commandKeys['cmd.layer.delete']).toEqual({ name: 'layer.delete', args: { layerId: '$active' }, label: 'Layer: delete', summary: 'Layer: the active layer' });
    // Resetting every key takes the command keys with it, and that persists.
    c.setKeymap({});
    expect(useEditorUiStore.getState().commandKeys).toEqual({});
    expect(JSON.parse(storage.getItem('worldwatcher-editor-ui')!).state.commandKeys).toEqual({});
    // Assigning writes the entry and its key together.
    c.setCommandKey('cmd.grid.toggle', { name: 'grid.toggle', args: {}, label: 'Grid: toggle' }, { 'cmd.grid.toggle': { both: 'Ctrl+Alt+G' } });
    expect(useEditorUiStore.getState().commandKeys['cmd.grid.toggle'].name).toBe('grid.toggle');
    expect(useEditorUiStore.getState().keymap).toEqual({ 'cmd.grid.toggle': { both: 'Ctrl+Alt+G' } });
  });
});
