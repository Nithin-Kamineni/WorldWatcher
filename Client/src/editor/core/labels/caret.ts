/** Caret and selection geometry for in-place label editing (Phase 6, Plan/06 "double-click a label
 * to edit it in place"). Everything comes from `labelLayout` glyph positions, so the caret and the
 * selection highlight follow arcs and splines exactly like the drawn text. Image px. Pure;
 * `caret.test.ts`. */
import type { LabelItem } from '../document/labels';
import { DEFAULT_LINE_HEIGHT } from '../document/labels';
import type { LabelLayout, PlacedGlyph } from './layout';

/** A caret: a short segment across the line at a text position. */
export interface CaretGeometry {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** The caret's centre and the text direction there (radians clockwise). */
  cx: number;
  cy: number;
  rot: number;
}

/** UTF-16 length of the code point at `i`. */
const cpLen = (text: string, i: number) => ((text.codePointAt(i) ?? 0) > 0xffff ? 2 : 1);

function glyphEdge(g: PlacedGlyph, side: -1 | 1): { x: number; y: number } {
  // The advance includes the letter spacing after the glyph; put the edge half-way into it.
  const half = g.advance / 2;
  return { x: g.x + Math.cos(g.rot) * half * side, y: g.y + Math.sin(g.rot) * half * side };
}

/** Which line of `layout` the offset `index` sits on (an offset at a line's end belongs to it). */
export function lineOfIndex(layout: LabelLayout, index: number): number {
  const lines = layout.lines;
  for (let li = 0; li < lines.length; li++) if (index <= lines[li].end) return li;
  return Math.max(0, lines.length - 1);
}

/** Where a line with no glyphs (empty text, an empty line) puts its caret: the line's midline at
 * the alignment point, in the label's straight frame (good enough on curves too). */
function emptyLinePoint(item: LabelItem, layout: LabelLayout, li: number): { x: number; y: number; rot: number } {
  const n = Math.max(1, layout.lines.length);
  const lh = (item.lineHeight ?? DEFAULT_LINE_HEIGHT) * item.size;
  const rot = item.rotation ?? 0;
  const widest = Math.max(0, ...layout.lines.map((l) => l.width));
  const align = item.align ?? 'center';
  const lx = align === 'left' ? -widest / 2 : align === 'right' ? widest / 2 : 0;
  const ly = (li - (n - 1) / 2) * lh;
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  return { x: item.x + lx * c - ly * s, y: item.y + lx * s + ly * c, rot };
}

/** The caret at UTF-16 offset `index` of `item.text` (clamped). */
export function caretAt(item: LabelItem, layout: LabelLayout, index: number): CaretGeometry {
  const text = item.text;
  const i = Math.max(0, Math.min(text.length, index));
  const li = lineOfIndex(layout, i);
  const onLine = layout.glyphs.filter((g) => g.line === li);
  let p: { x: number; y: number; rot: number };
  if (!onLine.length) p = emptyLinePoint(item, layout, li);
  else {
    const at = onLine.find((g) => g.index >= i);
    if (at && at.index === i) p = { ...glyphEdge(at, -1), rot: at.rot };
    else if (at) {
      // Inside a surrogate pair / a skipped '\r': the edge before the next glyph.
      p = { ...glyphEdge(at, -1), rot: at.rot };
    } else {
      const last = onLine[onLine.length - 1];
      p = { ...glyphEdge(last, 1), rot: last.rot };
    }
  }
  const half = ((item.lineHeight ?? DEFAULT_LINE_HEIGHT) * item.size) / 2 * 0.85;
  const nx = -Math.sin(p.rot);
  const ny = Math.cos(p.rot);
  return { x0: p.x - nx * half, y0: p.y - ny * half, x1: p.x + nx * half, y1: p.y + ny * half, cx: p.x, cy: p.y, rot: p.rot };
}

/** The glyph cells (8 numbers each, layout.cells order) covered by the selection [start, end). */
export function selectionQuads(layout: LabelLayout, start: number, end: number): number[][] {
  const a = Math.min(start, end);
  const b = Math.max(start, end);
  if (a === b) return [];
  const out: number[][] = [];
  layout.glyphs.forEach((g, k) => {
    if (g.index >= a && g.index < b) out.push(Array.from(layout.cells.subarray(k * 8, k * 8 + 8)));
  });
  return out;
}

/** The text offset nearest to (x, y): the closer edge of the nearest glyph cell; past a line's
 * end, the line's end. Null when the label has no glyphs (empty text -> offset 0 is the caller's). */
export function caretIndexAt(item: LabelItem, layout: LabelLayout, x: number, y: number): number {
  const gs = layout.glyphs;
  if (!gs.length) return item.text.length;
  let best = 0;
  let bestD = Infinity;
  for (let k = 0; k < gs.length; k++) {
    const d = Math.hypot(gs[k].x - x, gs[k].y - y);
    if (d < bestD) {
      bestD = d;
      best = k;
    }
  }
  const g = gs[best];
  // Project onto the glyph's text direction: right half -> after it.
  const along = (x - g.x) * Math.cos(g.rot) + (y - g.y) * Math.sin(g.rot);
  return along > 0 ? g.index + cpLen(item.text, g.index) : g.index;
}
