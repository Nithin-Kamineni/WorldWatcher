/** Wall / door tool UI state (Phase 7): the wall being drawn (W), the rectangle room, the door
 * ghost (D), the selection and hover of edit wall points (Shift+W) and the on-canvas hints.
 *
 * UI state, NOT document state - never journaled or undoable (like vector/pathSelection.ts). One
 * per editor (WeakMap), wired to the editor's vector deltas: when the selected wall or door is
 * removed the selection clears; when its points change the vertex index is clamped. Pointer
 * samples bump `version` WITHOUT notifying React (charter S1); committed selection changes call
 * `editor.emit()` once. The WallRenderer redraws its UI layer when `version` moves. Pure. */
import type { Editor } from '../Editor';

export type WallHintKind = 'snap-wall' | 'snap-grid' | 'close' | 'insert';

export interface WallHint {
  kind: WallHintKind;
  x: number;
  y: number;
}

export interface WallSelectionRef {
  coll: 'walls' | 'doors';
  id: string;
}

export class WallUi {
  /** Wall tool: the committed points of the wall being drawn (flat world px). */
  draft: number[] = [];
  /** Wall tool: where the rubber band runs to (the snapped cursor), or null. */
  cursor: { x: number; y: number } | null = null;
  /** Wall tool, rectangle room / a straight drag: the box or segment being dragged. */
  drag: { x0: number; y0: number; x1: number; y1: number; rect: boolean } | null = null;
  /** Door tool: the door the next click would place (flat [x1, y1, x2, y2]), or null. */
  doorGhost: number[] | null = null;
  /** The selected wall or door (edit points / V / right-click), or null. */
  selected: WallSelectionRef | null = null;
  /** Its selected vertex (a wall's point, a door's end), or -1. */
  point = -1;
  /** Vertex under the pointer (edit tool), or -1. */
  hoverPoint = -1;
  /** Item under the pointer (edit / door tools), for the hover highlight. */
  hover: WallSelectionRef | null = null;
  hint: WallHint | null = null;
  /** Bumped on every change the overlay must redraw for. */
  version = 0;

  touch(): void {
    this.version++;
  }
}

const registry = new WeakMap<Editor, WallUi>();

export function wallUi(editor: Editor): WallUi {
  let ui = registry.get(editor);
  if (ui) return ui;
  const u = new WallUi();
  ui = u;
  registry.set(editor, u);
  editor.onVector((coll, delta) => {
    if (coll !== null && coll !== 'walls' && coll !== 'doors') return;
    u.touch();
    const sel = u.selected;
    if (!sel || (coll !== null && coll !== sel.coll)) return;
    const gone = delta === null ? !editor.vectorItem(sel.coll, sel.id) : delta.remove.includes(sel.id) && !delta.put.some((p) => p.id === sel.id);
    if (gone) {
      u.selected = null;
      u.point = -1;
      u.hoverPoint = -1;
      editor.emit();
      return;
    }
    const it = editor.vectorItem(sel.coll, sel.id);
    if (it && u.point >= it.points.length >> 1) u.point = (it.points.length >> 1) - 1;
  });
  return ui;
}

/** Select a wall / door (and a vertex); null deselects. Tells React once. */
export function selectWall(editor: Editor, ref: WallSelectionRef | null, point = -1): void {
  const u = wallUi(editor);
  if (u.selected?.coll === ref?.coll && u.selected?.id === ref?.id && u.point === point) return;
  u.selected = ref;
  u.point = ref ? point : -1;
  u.hoverPoint = -1;
  u.touch();
  editor.emit();
}

/** Per pointer sample - never notifies React. */
export function setWallHint(editor: Editor, hint: WallHint | null): void {
  const u = wallUi(editor);
  const h = u.hint;
  if (h === hint || (h && hint && h.kind === hint.kind && h.x === hint.x && h.y === hint.y)) return;
  u.hint = hint;
  u.touch();
}

export function setWallHover(editor: Editor, hover: WallSelectionRef | null, point = -1): void {
  const u = wallUi(editor);
  if (u.hover?.id === hover?.id && u.hover?.coll === hover?.coll && u.hoverPoint === point) return;
  u.hover = hover;
  u.hoverPoint = point;
  u.touch();
}

export function setDoorGhost(editor: Editor, points: number[] | null): void {
  const u = wallUi(editor);
  const g = u.doorGhost;
  if (g === points || (g && points && g.every((v, i) => v === points[i]))) return;
  u.doorGhost = points;
  u.touch();
}
