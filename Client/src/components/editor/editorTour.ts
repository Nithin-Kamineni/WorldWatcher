/** The map editor's tour (Plan/11 UI6, rewritten 2026-12-01 for the calm layout): 8 steps in the
 * order the DM meets the screen - the map, the rail, the inspector's three tabs, the view cluster,
 * the output button and the palette. A battlemap swaps step 6's text (its cluster carries
 * Lighting) and points step 7 at Send instead of Publish. Runs once on the first editor open on
 * this PC (remembered in useEditorUiStore), again from the `?` sheet, the palette or `tour.start`.
 * Targets live in `tourTargets.ts`; a step whose target isn't on screen is skipped by the overlay,
 * which is why `editorTour.test.ts` pins every target to the component that renders it. */
import type { TutorialStep } from '../layout/tutorialSteps';
import { useEditorUiStore } from '../../store/useEditorUiStore';
import { useTutorialStore } from '../../store/useTutorialStore';
import { TOUR_TARGETS as T, type TourTarget } from './tourTargets';

// A step's target: its data-tour attribute, or an existing data-testid of the same name.
const t = (id: TourTarget, title: string, description: string, advanceOnClick = false): TutorialStep => ({ id, title, description, targetSelector: `[data-tour="${id}"], [data-testid="${id}"]`, advanceOnClick });

export function editorTourSteps(mode: 'atlas' | 'battlemap'): TutorialStep[] {
  const atlas = mode === 'atlas';
  return [
    t(T.canvas, 'Your map', 'Space+drag pans, the wheel zooms, Ctrl+0 fits.'),
    t(T.rail, 'Tools, in the order you build', 'Shape the world, dress it, then name and share it. Pick a group; its tools appear on the right. Click a group to continue.', true),
    t(T.toolTab, 'Tool options', "The essentials first; More holds the rest. The chip shows which layer you're drawing on."),
    t(T.layersTab, 'Layers', 'Arrow keys move, Space hides, right-click for more.'),
    t(T.styleTab, 'Style', atlas ? 'Themes, coast, water depth, relief and the grid.' : 'Theme, finish and the grid.'),
    atlas
      ? t(T.viewCluster, 'View', 'Zoom, grid, minimap, globe, and the eye: see what players see.')
      : t(T.viewCluster, 'View', 'Zoom, grid, minimap, and Lighting: preview the lights as the play map draws them.'),
    atlas
      ? t(T.publish, 'Publish', "Sends the map to the Atlas page. The dot tells you when it's out of date.")
      : t(T.sendToMap, 'Send to a campaign map', 'Renders every floor and sends it - walls, doors and lights included - to a map in your campaign.'),
    t(T.palette, 'Find anything', 'Ctrl+K runs any command by name; ? lists every key.'),
  ];
}

/** Start the tour for this map mode; marks it seen. */
export function startEditorTour(mode: 'atlas' | 'battlemap'): boolean {
  useEditorUiStore.getState().setEditorTourSeen(true);
  useTutorialStore.getState().startTour('editor', editorTourSteps(mode));
  return true;
}

/** Whether to start it by itself on this open: never seen on this PC, and not a browser under
 * test automation (Playwright / the perf suites seed their own storage and would be blocked by
 * the overlay - the tour flow overrides `navigator.webdriver` to test the auto start). */
export function shouldAutoStartTour(seen: boolean, webdriver: boolean): boolean {
  return !seen && !webdriver;
}
