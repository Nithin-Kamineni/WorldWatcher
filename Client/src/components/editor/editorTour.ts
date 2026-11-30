/** The map editor's tour (Phase 9, decided 2026-11-29): one tour on the app's TutorialOverlay,
 * ~8 common steps plus the mode's own (atlas: pins, territories, publish; battlemap: walls, lights,
 * Send). Runs once on the first editor open on this PC (remembered in useEditorUiStore), again
 * from the `?` sheet, the palette or `tour.start`. Targets are `data-tour` attributes on the
 * editor chrome; a step whose target isn't on screen (panels hidden with Tab) is skipped. */
import type { TutorialStep } from '../layout/tutorialSteps';
import { useEditorUiStore } from '../../store/useEditorUiStore';
import { useTutorialStore } from '../../store/useTutorialStore';

// A step's target: its data-tour attribute, or an existing data-testid of the same name.
const t = (id: string, title: string, description: string, advanceOnClick = false): TutorialStep => ({ id, title, description, targetSelector: `[data-tour="${id}"], [data-testid="${id}"]`, advanceOnClick });

const COMMON_START: TutorialStep[] = [
  t('editor-canvas', 'Your map', 'This is the canvas. Space+drag (or the right / middle button) pans, the wheel zooms to the cursor, Ctrl+0 fits the whole map.'),
  t('editor-rail', 'Tools', 'Tools are grouped by job - land, water, paint, symbols, labels... Pick a group here; its tools appear at the top of the right-hand panel. Click any group to continue.', true),
  t('tool-options', 'Tool options', "The active tool's size, strength, materials and styles. They are remembered per tool, across reloads."),
  t('layer-panel', 'Layers', 'Typed layers in fixed groups. Picking a tool selects a layer it can paint on, so you never paint the wrong one. Right-click a layer for more.'),
];

const ATLAS: TutorialStep[] = [
  t('toolcat-land', 'Land and coast', 'Paint land with B, erase with E - or press Ctrl+G for the landmass wizard to generate a whole continent from a seed.'),
  t('toolcat-regions', 'Territories', 'Draw kingdoms and regions (Y). Hold Shift to snap the border to the coastline, then link a territory to a faction for its colour.'),
  t('toolcat-pins', 'Pins', 'Pins (N) link places to your articles, NPCs, factions and quests - always live, never a copied name. GM-only pin groups stay hidden from players.'),
  t('publish-button', 'Publish to the Atlas', 'Publishing renders the map for the Atlas page: a GM picture and, when something is GM-only, a player one.'),
];

const BATTLEMAP: TutorialStep[] = [
  t('toolcat-walls', 'Walls and doors', 'Walls (W) block sight on the play map. Click to draw, Enter finishes; D puts a door in a wall. Select (V) picks walls, doors and lights too.'),
  t('toolcat-lights', 'Lights', 'Lights (O) are drawn live on the play map, never baked into the picture. Walls and closed doors cast their shadows.'),
  t('editor-preview-lighting', 'Preview lighting', 'Turn the live lighting preview on or off here, whatever tool you are using.'),
  t('send-to-map', 'Send to a campaign map', 'Renders every floor and sends it - walls, doors and lights included - to a map in your campaign, ready to play.'),
];

const COMMON_END: TutorialStep[] = [
  t('editor-undo', 'Undo everything', 'Every action is one undo step with a name (Ctrl+Z / Ctrl+Shift+Z). Hover the arrows to see what they would undo.'),
  t('save-status', 'Always saved', 'Changes save by themselves, and are kept on this PC until the server has them - a crash or a closed tab loses nothing.'),
  t('map-menu', 'The Map menu', 'Canvas size, snapshots, themes, trace images and more.'),
  t('editor-help', 'Keys and commands', 'Press ? for every keyboard shortcut - and change any of them there. Ctrl+K opens the command palette: every tool and command, by name.'),
];

export function editorTourSteps(mode: 'atlas' | 'battlemap'): TutorialStep[] {
  return [...COMMON_START, ...(mode === 'atlas' ? ATLAS : BATTLEMAP), ...COMMON_END];
}

/** Start the tour for this map mode; marks it seen. */
export function startEditorTour(mode: 'atlas' | 'battlemap'): boolean {
  useEditorUiStore.getState().setEditorTourSeen(true);
  useTutorialStore.getState().startTour('editor', editorTourSteps(mode));
  return true;
}

/** Whether to start it by itself on this open: never seen on this PC, and not a browser under
 * test automation (Playwright / the perf suites seed their own storage and would be blocked by
 * the overlay - the tour flow starts it explicitly). */
export function shouldAutoStartTour(seen: boolean, webdriver: boolean): boolean {
  return !seen && !webdriver;
}
