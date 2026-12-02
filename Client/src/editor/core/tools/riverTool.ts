/** River tool, Shift+K (Plan/03 §4, Plan/06 §2 "River Shift+K"; V is Select/transform there).
 *
 * Click the source, then click the course down to the mouth. A live preview (centreline plus
 * both banks, `editor/render/riverOverlay.ts`) follows the pointer. Enter or a double-click
 * lays the river into the freshwater mask as one "River" undo step; Backspace removes the last
 * point; Esc cancels. Options (Wonderdraft's river panel): width, roughness, meander distance,
 * source fade-in, width tapering.
 *
 * Plan 12 R3 - Downhill (option `downhill`, on by default): with no draft going, ONE click on land
 * is the source and the river runs downhill on its own to the sea or the river / lake it meets
 * (procgen/applyDownhill.ts), laid at once as a recorded "River" step. Shift+click still starts the
 * classic click-the-course draft, so hand-drawn rivers stay one key away. Off = the classic tool.
 *
 * The draft lives beside the editor (riverDraftOf), never in React state: a pointer move bumps
 * its version and the overlay redraws on the next frame (S1). */
import type { Editor } from '../Editor';
import { riverParamsFor, riverParamsFromOptions } from '../procgen/applyRiver';
import { addRecordedRiver } from '../procgen/riverEdit';
import { downhillBusy, layDownhillRiver } from '../procgen/applyDownhill';
import { cancelRiverDrag, riverPointerDown, riverPointerMove, riverPointerUp, riverSelectionKey, riverUi, selectRiver } from './riverPick';
import { landLayerId } from '../procgen/applyLandmass';
import { RIVER_DEFAULTS, RIVER_LIMITS, type RiverPoint } from '../procgen/river';
import type { PointerSample, Tool } from './types';

export interface RiverDraft {
  /** Clicked points, world px, source first. */
  points: RiverPoint[];
  /** Where the pointer is (the rubber band's end), or null. */
  cursor: RiverPoint | null;
  /** Bumped on every change; the overlay compares it. */
  version: number;
}

const drafts = new WeakMap<Editor, RiverDraft>();

export function riverDraftOf(editor: Editor): RiverDraft {
  let d = drafts.get(editor);
  if (!d) drafts.set(editor, (d = { points: [], cursor: null, version: 0 }));
  return d;
}

/** A second click within this many screen px of the last one is a double-click: commit. */
const DOUBLE_PX = 4;

export const RIVER_TOOL_ID = 'river';

/** The river params the tool would lay now (the draft's seed comes from its source point). */
export function currentRiverParams(editor: Editor, points: ReadonlyArray<RiverPoint>) {
  return riverParamsFor(points, riverParamsFromOptions(editor.toolOptions(RIVER_TOOL_ID)));
}

/** Lay the draft as a river (needs >= 2 points). Clears the draft either way. */
export function commitRiverDraft(editor: Editor): Promise<boolean> {
  const d = riverDraftOf(editor);
  const pts = d.points.slice();
  clearRiverDraft(editor);
  if (pts.length < 2) {
    if (pts.length) editor.notify('A river needs at least two points.', 'warning');
    return Promise.resolve(false);
  }
  // AU6: a river drawn entirely over the sea writes nothing visible (freshwater draws on land
  // only) - say so, as the freshwater brush and the lake tool do.
  const land = landLayerId(editor);
  const onLand = !!land && pts.some((p) => editor.rasterFor(land).sample(p.x, p.y) >= 128);
  // The river is NOT selected after laying: the DM usually lays several in a row, and the
  // preview clearing is what says "that one is down". The panel says it can be clicked again.
  return addRecordedRiver(editor, pts, currentRiverParams(editor, pts)).then((r) => {
    if (!onLand) editor.notify('Rivers only show on land - start the source on a landmass and run it to the coast.', 'info');
    return r.changed;
  });
}

/** The Downhill switch is on (default on). */
export function riverDownhillOn(editor: Editor): boolean {
  return (editor.toolOptions(RIVER_TOOL_ID).downhill ?? 1) >= 0.5;
}

/** Lay a downhill river from (x, y) with the tool's current settings (Plan 12 R3). */
export function layDownhillFromTool(editor: Editor, x: number, y: number) {
  return layDownhillRiver(editor, x, y, riverParamsFromOptions(editor.toolOptions(RIVER_TOOL_ID)));
}

export function clearRiverDraft(editor: Editor): void {
  const d = riverDraftOf(editor);
  if (!d.points.length && !d.cursor) return;
  d.points = [];
  d.cursor = null;
  d.version++;
  editor.emit(); // once per commit / cancel, so the options panel's point count updates
}

export function riverTool(): Tool {
  let lastScreen: { sx: number; sy: number } | null = null;
  const follow = (editor: Editor, s: PointerSample) => {
    const d = riverDraftOf(editor);
    if (!d.points.length) return;
    d.cursor = { x: s.x, y: s.y };
    d.version++;
  };
  return {
    id: RIVER_TOOL_ID,
    label: 'River',
    hotkey: 'Shift+K',
    group: 'land',
    hint: 'Downhill on: click a source on land and the river runs downhill to the sea on its own; Shift+click starts a river you click point by point. Downhill off: click the source, then the course to the mouth; Enter or double-click lays it, Backspace undoes a point, Esc cancels. Click a river you have already laid to move its points or change it.',
    cursor: 'crosshair',
    layerKinds: ['freshwater'],
    modes: ['atlas'],
    // Plan/10 GLB-S3: clicks on the globe are image px like any tool; applyRiver unwraps a course
    // across the seam on globe maps, and the Globe view draws the preview projected.
    globe: true,
    options: {
      extra: [
        { key: 'width', label: 'Width', min: 2, max: 256, step: 1, default: RIVER_DEFAULTS.width, hint: 'Width at the mouth, world px' },
        { key: 'roughness', label: 'Roughness', min: RIVER_LIMITS.roughness.min, max: RIVER_LIMITS.roughness.max, step: 0.05, default: RIVER_DEFAULTS.roughness, hint: 'Ragged banks' },
        { key: 'meander', label: 'Meander distance', min: 0, max: 400, step: 2, default: RIVER_DEFAULTS.meander, hint: 'How far the river wanders off the clicked course, world px' },
      ],
    },
    onDown(editor, s) {
      if (s.button !== 0) return;
      const d = riverDraftOf(editor);
      if (d.points.length && lastScreen && Math.hypot(s.sx - lastScreen.sx, s.sy - lastScreen.sy) <= DOUBLE_PX) {
        lastScreen = null;
        void commitRiverDraft(editor);
        return;
      }
      // With no draft going, a press on a river already laid picks it up instead of starting a
      // new one (Plan/11 UI4): its handles move, its settings are in the panel.
      if (!d.points.length && riverPointerDown(editor, s)) {
        lastScreen = null;
        return;
      }
      // Plan 12 R3: one click is the source and the water finds its own way (Shift = classic).
      if (!d.points.length && !s.shift && riverDownhillOn(editor)) {
        lastScreen = null;
        if (downhillBusy(editor)) return; // still tracing / laying the last one
        selectRiver(editor, null);
        void layDownhillFromTool(editor, s.x, s.y);
        return;
      }
      selectRiver(editor, null);
      d.points.push({ x: s.x, y: s.y });
      d.cursor = { x: s.x, y: s.y };
      d.version++;
      lastScreen = { sx: s.sx, sy: s.sy };
      editor.emit(); // per click, not per move: the options panel shows the point count
    },
    onHover: follow,
    onMove(editor, s) {
      if (riverPointerMove(editor, s)) return;
      follow(editor, s); // a click held and dragged still drags the rubber band
    },
    onUp(editor) {
      riverPointerUp(editor);
    },
    onKey(editor, e) {
      const d = riverDraftOf(editor);
      if (!d.points.length) return riverSelectionKey(editor, e);
      if (e.key === 'Escape') {
        lastScreen = null;
        clearRiverDraft(editor);
        return true;
      }
      if (e.key === 'Enter') {
        lastScreen = null;
        void commitRiverDraft(editor);
        return true;
      }
      if (e.key === 'Backspace') {
        d.points.pop();
        lastScreen = null;
        if (!d.points.length) clearRiverDraft(editor);
        else {
          d.version++;
          editor.emit();
        }
        return true;
      }
      return false;
    },
    onCancel(editor) {
      // Switching tools drops a half-drawn river (nothing was written yet) and any handle drag.
      lastScreen = null;
      cancelRiverDrag(editor);
      clearRiverDraft(editor);
    },
    midDraft: (editor) => riverDraftOf(editor).points.length > 0 || !!riverUi(editor).drag,
  };
}

export function registerRiverTool(editor: Editor): void {
  editor.registerTool(riverTool());
  const o = editor.toolOptions(RIVER_TOOL_ID);
  // The switches are options too (0/1), but not sliders, so registerTool doesn't seed them.
  if (o.fadeIn === undefined || o.taper === undefined || o.downhill === undefined)
    editor.setToolOptions(RIVER_TOOL_ID, { fadeIn: o.fadeIn ?? (RIVER_DEFAULTS.fadeIn ? 1 : 0), taper: o.taper ?? (RIVER_DEFAULTS.taper ? 1 : 0), downhill: o.downhill ?? 1 });
}
