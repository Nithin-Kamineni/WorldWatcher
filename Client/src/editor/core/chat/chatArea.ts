/** "Point at it" (Plan 12 S1, checklist NM2): what the DM has selected in the editor becomes the
 * map chat's AREA - a rectangle in image px sent with the message, so Claude keeps every change
 * inside it ("[Area] x=.., the selected territory "Varn""). The composer shows it as a chip.
 *
 * Order of preference: a selected territory, a selected path, a selected river, then the object
 * selection's box. `areaFromBounds` and the text helpers are pure. */
import type { Editor } from '../Editor';
import { pathSelection } from '../vector/pathSelection';
import { selectedTerritory } from '../vector/regionActions';
import { riverUi } from '../tools/riverPick';
import { findRiver } from '../procgen/riverEdit';
import { objectSelection } from '../objects/objectSelection';
import { selectionBox } from '../objects/objectActions';
import { pointsBounds, type Rect } from './worldDescribe';

export interface ChatArea extends Rect {
  /** What it is, for people: 'the territory "Varn"', '12 selected stamps'. */
  label: string;
}

/** A rect padded by `pad` (share of its long side, at least 8 px), clipped to the canvas and
 * rounded. A point-like selection still gets a usable area. Pure. */
export function areaFromBounds(b: Rect, label: string, canvas: { width: number; height: number }, pad = 0.05): ChatArea {
  const p = Math.max(8, Math.max(b.width, b.height) * pad);
  const x0 = Math.max(0, Math.floor(b.x - p));
  const y0 = Math.max(0, Math.floor(b.y - p));
  const x1 = Math.min(canvas.width, Math.ceil(b.x + b.width + p));
  const y1 = Math.min(canvas.height, Math.ceil(b.y + b.height + p));
  return { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0), label };
}

/** The chip's text: "Area: the territory “Varn”". */
export const areaChipText = (a: ChatArea): string => `Area: ${a.label}`;

const quoted = (s: string) => `“${s.replace(/\s+/g, ' ').trim().slice(0, 40)}”`;

/** The area the editor's selection stands for, or null when nothing usable is selected. */
export function selectionArea(editor: Editor): ChatArea | null {
  const canvas = editor.doc.canvas;
  const territory = selectedTerritory(editor);
  if (territory) {
    const b = pointsBounds(territory.points);
    if (b) return areaFromBounds(b, territory.name ? `the territory ${quoted(territory.name)}` : 'the selected territory', canvas);
  }
  const pathId = pathSelection(editor).id;
  const path = pathId ? editor.vectorItem('paths', pathId) : undefined;
  if (path) {
    const b = pointsBounds(path.points);
    if (b) return areaFromBounds(b, 'the selected path', canvas);
  }
  const riverId = riverUi(editor).selected;
  const river = riverId ? findRiver(editor, riverId) : undefined;
  if (river) {
    const b = pointsBounds(river.points);
    if (b) return areaFromBounds(b, 'the selected river', canvas);
  }
  const sel = objectSelection(editor);
  if (sel.size) {
    const box = selectionBox(editor);
    if (box) return areaFromBounds({ x: box.minX, y: box.minY, width: box.maxX - box.minX, height: box.maxY - box.minY }, `${sel.size} selected stamp${sel.size === 1 ? '' : 's'}`, canvas);
  }
  return null;
}
