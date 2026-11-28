import { describe, expect, it } from 'vitest';
import { DEFAULT_PLAY_LAYOUT_ID, PICKABLE_WINDOW_KINDS, getLayoutSlots, getPlayLayoutState } from './usePlayLayoutStore';
import { getPlayState } from './usePlayUiStore';
import { getSessionBarRecord } from './usePlaySessionStore';
import { PLAY_LAYOUTS } from '../components/play/layout/playLayoutTrees';

// Hand-made records in the shapes older builds persisted (CLAUDE.md: verify Play store changes
// against a legacy record, not cleared storage).

describe('usePlayLayoutStore - the default layout', () => {
  it('starts a campaign with no saved layout in three panes, chat included', () => {
    const state = getPlayLayoutState({}, 'new-campaign');
    expect(state.layoutId).toBe(DEFAULT_PLAY_LAYOUT_ID);
    const slots = getLayoutSlots(state, state.layoutId);
    expect(slots.map((slot) => state.windowAssignment[state.layoutId][slot])).toEqual(['session', 'items', 'chat']);
  });

  it('keeps a legacy record on the layout it saved, edits included', () => {
    // A 2026-09-era record: the old 'double-row' default, a split the DM made, a flat
    // collapsedPanes map, and no lastKindBySlot / customTrees for the other presets.
    const customTree = {
      type: 'split' as const,
      direction: 'row' as const,
      path: '',
      children: [
        { type: 'leaf' as const, slot: 'p1' as const },
        { type: 'leaf' as const, slot: 'p2' as const },
        { type: 'leaf' as const, slot: 'p3' as const },
      ],
    };
    const legacy = {
      c1: {
        layoutId: 'double-row',
        locked: false,
        paneSizes: { 'double-row:': [2, 1] },
        collapsedPanes: { p2: true },
        windowAssignment: { 'double-row': { p1: 'session', p2: 'items', p3: 'empty' } },
        dismissedPanes: {},
        customTrees: { 'double-row': customTree },
      },
    } as unknown as Parameters<typeof getPlayLayoutState>[0];
    const state = getPlayLayoutState(legacy, 'c1');
    expect(state.layoutId).toBe('double-row');
    expect(state.customTrees['double-row']).toEqual(customTree);
    expect(getLayoutSlots(state, 'double-row')).toEqual(['p1', 'p2', 'p3']);
    expect(state.windowAssignment['double-row']).toEqual({ p1: 'session', p2: 'items', p3: 'empty' });
    // Presets the record never stored come back with their defaults.
    expect(state.windowAssignment['triple-even']).toEqual({ p1: 'session', p2: 'items', p3: 'chat' });
    expect(state.collapsedPanes['double-row']).toEqual({});
    expect(state.lastKindBySlot.quad).toEqual({});
  });

  it('falls back to the default for a record with no layoutId or an unknown one', () => {
    const noId = { c1: { windowAssignment: {} } } as unknown as Parameters<typeof getPlayLayoutState>[0];
    expect(getPlayLayoutState(noId, 'c1').layoutId).toBe(DEFAULT_PLAY_LAYOUT_ID);
    const bogus = { c1: { layoutId: 'five-way' } } as unknown as Parameters<typeof getPlayLayoutState>[0];
    expect(getPlayLayoutState(bogus, 'c1').layoutId in PLAY_LAYOUTS).toBe(true);
  });

  it('offers the Map pane kind', () => {
    expect(PICKABLE_WINDOW_KINDS).toContain('map');
  });
});

describe('usePlayUiStore - getPlayState', () => {
  it('reads mapId as null from a record saved before it existed', () => {
    const legacy = { c1: { sessionNoteId: 'n1', displayedNoteId: 'n1', chatId: 'ch1' } } as unknown as Parameters<typeof getPlayState>[0];
    expect(getPlayState(legacy, 'c1')).toEqual({ sessionNoteId: 'n1', displayedNoteId: 'n1', chatId: 'ch1', mapId: null });
  });
});

describe('usePlaySessionStore - getSessionBarRecord', () => {
  it('normalises a missing or partial record', () => {
    expect(getSessionBarRecord({}, 'c1').clockMinutes).toBe(8 * 60);
    expect(getSessionBarRecord({ c1: { clockMinutes: 90, weather: 'Fog' } }, 'c1')).toMatchObject({ clockMinutes: 90, weather: 'Fog', timerEndsAt: null });
  });
});
