/** Pure decisions behind Play's Map pane (checklist PM1): which feature tier a pane of a given
 * size gets, which slot owns the live map when the DM opens more than one Map pane, and which
 * map hotkeys the pane answers. Kept free of React so each rule is pinned by mapPane.test.ts. */
import type { PaneSlot } from '../layout/playLayoutTrees';
import type { PlayWindowKind } from '../../../store/usePlayLayoutStore';

/**
 * - `compact` - every size, down to a quarter pane: the canvas, pan/zoom, fit, drag tokens,
 *   right-click conditions, type-a-number HP, the current turn highlighted, Next turn.
 * - `full` - roughly half the Play area or more: adds the initiative strip (current + next,
 *   Prev/Next, Start combat, Run encounter), AoE templates with "Apply to N", the fog brush.
 */
export type MapPaneTier = 'compact' | 'full';

/** Measured on the Play page at UI_SCALE 0.6 in a 2000x1000 window (rendered px of the pane
 * below its header): single 1943x920, a side-by-side half 971x920, a stacked half 1943x447, a
 * third (triple-even) 647x920, a quarter (quad) 971x447.
 *
 * "About half or more" is an AREA rule - a stacked half is as much map as a side-by-side one -
 * with a floor on each axis so a tall sliver or a letterbox never gets the second chrome row
 * (the initiative strip), the tool column and the AoE bar on top of a map it would bury. */
export const MAP_PANE_FULL_MIN_AREA = 500_000;
export const MAP_PANE_FULL_MIN_WIDTH = 560;
export const MAP_PANE_FULL_MIN_HEIGHT = 360;

/** The tier for a pane of this rendered size. Zero (not yet measured) is compact, so a pane
 * never flashes the bigger chrome before its first ResizeObserver callback. */
export function mapPaneTier(size: { width: number; height: number }): MapPaneTier {
  const { width, height } = size;
  return width >= MAP_PANE_FULL_MIN_WIDTH && height >= MAP_PANE_FULL_MIN_HEIGHT && width * height >= MAP_PANE_FULL_MIN_AREA ? 'full' : 'compact';
}

/**
 * The slot that hosts the live map. A Play page runs ONE interactive map: each map session has
 * its own fog accumulator, undo stack and selection, and two of them on one floor would race
 * each other's debounced fog writes. The first visible Map pane in layout order owns it; any
 * other shows "already open in another pane". `hidden` is the dismissed AND collapsed slots - a
 * collapsed Map pane is not mounted, so it must not hold the map hostage. Null when there is none.
 */
export function mapPaneOwner(
  slots: PaneSlot[],
  assignment: Partial<Record<PaneSlot, PlayWindowKind>>,
  hidden: Partial<Record<PaneSlot, boolean>> = {},
): PaneSlot | null {
  return slots.find((slot) => !hidden[slot] && assignment[slot] === 'map') ?? null;
}

/** Shortcut actions (types/shortcut.ts ids) the pane answers at each tier. Deliberately NOT
 * `rollDice` (D is Play's own dice menu), `toggleSidebar`, `openSettings`, `toggleFullScreen` or
 * the token-library/editing ones - the pane has none of that chrome. */
const COMPACT_ACTIONS = ['nextTurn', 'previousTurn', 'startEncounter', 'selectNext', 'selectPrevious', 'launchPlayerView', 'quickAddCombatant'] as const;
const FULL_ONLY_ACTIONS = ['aoeCircle', 'aoeCone', 'aoeSquare', 'aoeLine', 'fogRevealBrush'] as const;

export type MapPaneAction = (typeof COMPACT_ACTIONS)[number] | (typeof FULL_ONLY_ACTIONS)[number];

export function mapPaneActions(tier: MapPaneTier): MapPaneAction[] {
  return tier === 'full' ? [...COMPACT_ACTIONS, ...FULL_ONLY_ACTIONS] : [...COMPACT_ACTIONS];
}

/** The action a pressed combo triggers in a pane of this tier, or null. `comboOf` resolves an
 * action to its effective combo (the DM's override, else the default). */
export function mapPaneActionForCombo(combo: string, tier: MapPaneTier, comboOf: (actionId: string) => string): MapPaneAction | null {
  return mapPaneActions(tier).find((id) => comboOf(id) === combo) ?? null;
}

export interface StageSize {
  width: number;
  height: number;
}

/**
 * The authored stage the Map pane pins on a floor that has none yet (checklist PM4).
 *
 * Tokens, templates and the grid are stored in raw stage pixels, which only mean something
 * against the canvas size pinned in `MapFloor.authoredStage` (see CLAUDE.md "Map coordinates").
 * A floor without one adopts the canvas it is first opened at - and the pane used to refuse to
 * do that, because its canvas is whatever the split happens to be: a quarter pane would pin a
 * ~970x450 stage, which makes every 70px grid square huge against the art and lays out the
 * floor's tokens for a letterbox. But NOT pinning was worse: the pane then fitted against its
 * own size on every open, so a Run encounter or a drop in the pane wrote coordinates the map
 * page would later read against a different stage - the FOG13 drift, from the pane.
 *
 * So the pane pins a size that does not depend on the pane:
 *   - a floor with content (tokens / templates placed before authoredStage existed) gets the
 *     map page's canvas at this window size - `mapPageCanvas`, i.e. exactly what the map page's
 *     own one-time migration would have pinned had it been opened instead;
 *   - an empty floor first copies a sibling floor's stage, so every floor of the map shares one
 *     grid-to-art scale (the grid is map-wide), and only then falls back to `mapPageCanvas`.
 * Only width/height are copied from a sibling - `fitScale` pins one legacy rotated floor's
 * scale to its own image and means nothing on another.
 */
export function paneAuthoredStage(
  floor: { authoredStage?: StageSize; placedTokens: unknown[]; shapes: unknown[] },
  siblings: { authoredStage?: StageSize }[],
  mapPageCanvas: StageSize,
): StageSize | null {
  if (floor.authoredStage) return null;
  const fallback = { width: Math.max(1, Math.round(mapPageCanvas.width)), height: Math.max(1, Math.round(mapPageCanvas.height)) };
  const hasContent = floor.placedTokens.length > 0 || floor.shapes.length > 0;
  if (hasContent) return fallback;
  const sibling = siblings.find((s) => s.authoredStage && s.authoredStage.width > 0 && s.authoredStage.height > 0)?.authoredStage;
  return sibling ? { width: sibling.width, height: sibling.height } : fallback;
}

/** The map page's canvas for a window of this size: the viewport less the app chrome around
 * the canvas (top bar + breadcrumb row + bottom padding, icon rail + map rail + side padding).
 * An estimate - the sidebar panel's open width varies - but the right ballpark is all PM4
 * needs, and far closer than the size of whichever pane the map happens to be in. */
export function estimateMapPageCanvas(viewport: StageSize, chrome: StageSize): StageSize {
  return {
    width: Math.max(320, Math.round(viewport.width - chrome.width)),
    height: Math.max(240, Math.round(viewport.height - chrome.height)),
  };
}
