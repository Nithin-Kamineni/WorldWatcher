import { describe, expect, it } from 'vitest';
import {
  MAP_PANE_FULL_MIN_AREA,
  MAP_PANE_FULL_MIN_HEIGHT,
  MAP_PANE_FULL_MIN_WIDTH,
  mapPaneActionForCombo,
  mapPaneActions,
  mapPaneOwner,
  mapPaneTier,
  paneAuthoredStage,
  estimateMapPageCanvas,
} from './mapPane';
import { SHORTCUT_ACTIONS_BY_ID } from '../../../types/shortcut';

const defaults = (id: string) => SHORTCUT_ACTIONS_BY_ID[id]?.defaultCombo ?? '';

describe('mapPaneTier', () => {
  it('is compact before the pane has been measured', () => {
    expect(mapPaneTier({ width: 0, height: 0 })).toBe('compact');
  });

  it('gives every measured half, a third and the single pane the full tier', () => {
    expect(mapPaneTier({ width: 1943, height: 920 })).toBe('full');
    expect(mapPaneTier({ width: 971, height: 920 })).toBe('full');
    expect(mapPaneTier({ width: 1943, height: 447 })).toBe('full');
    expect(mapPaneTier({ width: 647, height: 920 })).toBe('full');
  });

  it('keeps a quarter pane compact', () => {
    expect(mapPaneTier({ width: 971, height: 447 })).toBe('compact');
  });

  it('never gives a sliver the full tier, however much area it has', () => {
    expect(mapPaneTier({ width: MAP_PANE_FULL_MIN_WIDTH - 1, height: 3000 })).toBe('compact');
    expect(mapPaneTier({ width: 4000, height: MAP_PANE_FULL_MIN_HEIGHT - 1 })).toBe('compact');
  });

  it('needs the area as well as both axes', () => {
    expect(mapPaneTier({ width: MAP_PANE_FULL_MIN_WIDTH, height: MAP_PANE_FULL_MIN_HEIGHT })).toBe('compact');
    expect(mapPaneTier({ width: 1000, height: MAP_PANE_FULL_MIN_AREA / 1000 })).toBe('full');
  });
});

describe('mapPaneOwner', () => {
  it('is the first visible Map pane in layout order', () => {
    expect(mapPaneOwner(['p1', 'p2', 'p3'], { p1: 'session', p2: 'map', p3: 'map' })).toBe('p2');
  });

  it('skips a dismissed or collapsed pane', () => {
    expect(mapPaneOwner(['p1', 'p2', 'p3'], { p2: 'map', p3: 'map' }, { p2: true })).toBe('p3');
  });

  it('is null with no Map pane - including a slot assigned map but not in the layout', () => {
    expect(mapPaneOwner(['p1', 'p2'], { p1: 'session', p2: 'items', p4: 'map' })).toBeNull();
  });
});

describe('pane hotkeys', () => {
  it('only names wired shortcut actions', () => {
    for (const id of mapPaneActions('full')) {
      expect(SHORTCUT_ACTIONS_BY_ID[id]?.wired, id).toBe(true);
    }
  });

  it('never claims D - that is the Play page dice menu', () => {
    expect(mapPaneActionForCombo('d', 'full', defaults)).toBeNull();
    expect(mapPaneActions('full')).not.toContain('rollDice');
  });

  it('answers Next turn at every size, templates and the fog brush only at full', () => {
    expect(mapPaneActionForCombo(defaults('nextTurn'), 'compact', defaults)).toBe('nextTurn');
    expect(mapPaneActionForCombo(defaults('aoeCircle'), 'compact', defaults)).toBeNull();
    expect(mapPaneActionForCombo(defaults('aoeCircle'), 'full', defaults)).toBe('aoeCircle');
    expect(mapPaneActionForCombo(defaults('fogRevealBrush'), 'compact', defaults)).toBeNull();
    expect(mapPaneActionForCombo(defaults('fogRevealBrush'), 'full', defaults)).toBe('fogRevealBrush');
  });

  it('answers Quick Add Combatant at every size (PM3)', () => {
    expect(mapPaneActionForCombo(defaults('quickAddCombatant'), 'compact', defaults)).toBe('quickAddCombatant');
  });

  it("follows the DM's rebinding", () => {
    const rebound = (id: string) => (id === 'nextTurn' ? 'alt+shift+x' : defaults(id));
    expect(mapPaneActionForCombo('alt+shift+x', 'compact', rebound)).toBe('nextTurn');
    expect(mapPaneActionForCombo(defaults('nextTurn'), 'compact', rebound)).toBeNull();
  });
});

describe('paneAuthoredStage (PM4)', () => {
  const page = { width: 1700, height: 880 };
  const empty = { placedTokens: [], shapes: [] };

  it('leaves a floor that already has an authored stage alone', () => {
    expect(paneAuthoredStage({ ...empty, authoredStage: { width: 900, height: 400 } }, [], page)).toBeNull();
  });

  it('pins the map page canvas, never the pane, on an empty floor of a single-floor map', () => {
    expect(paneAuthoredStage(empty, [], page)).toEqual(page);
  });

  it('copies a sibling floor stage onto an empty floor so the grid scale matches', () => {
    const siblings = [{}, { authoredStage: { width: 1500, height: 820, fitScale: 0.4 } }];
    expect(paneAuthoredStage(empty, siblings, page)).toEqual({ width: 1500, height: 820 });
  });

  it('uses the map page canvas for a floor with legacy content, whatever the siblings say', () => {
    const siblings = [{ authoredStage: { width: 1500, height: 820 } }];
    expect(paneAuthoredStage({ placedTokens: [{}], shapes: [] }, siblings, page)).toEqual(page);
    expect(paneAuthoredStage({ placedTokens: [], shapes: [{}] }, siblings, page)).toEqual(page);
  });

  it('rounds and never pins a zero size', () => {
    expect(paneAuthoredStage(empty, [], { width: 0.2, height: 799.6 })).toEqual({ width: 1, height: 800 });
  });
});

describe('estimateMapPageCanvas', () => {
  it('subtracts the chrome and floors at a usable minimum', () => {
    expect(estimateMapPageCanvas({ width: 1920, height: 1080 }, { width: 120, height: 110 })).toEqual({ width: 1800, height: 970 });
    expect(estimateMapPageCanvas({ width: 300, height: 200 }, { width: 120, height: 110 })).toEqual({ width: 320, height: 240 });
  });
});
