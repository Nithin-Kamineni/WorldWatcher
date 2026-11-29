/** Grid edits (Phase 6): `doc.canvas.grid` is a document setting, so every change is ONE
 * DocPatchCommand on ['canvas', 'grid'] (one undo step, journaled). Slider / colour drags preview
 * through `setGridPreview` (the GridRenderer reads it per frame, like the Look panel's
 * setLookPreview) and commit once on release. The # key, the grid panel and `grid.*` automation
 * all go through here. Pure (no React / Pixi). */
import type { Editor } from '../Editor';
import type { GridSpec } from '../document/types';

export type GridPatch = Partial<GridSpec>;

const HEX = /^#[0-9a-fA-F]{6}$/;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Same ranges as migrate.ts `migrateGrid`, so an edit can never store what a reload would clamp. */
export function sanitizeGridPatch(p: GridPatch): GridPatch {
  const out: GridPatch = {};
  if (p.kind === 'none' || p.kind === 'square' || p.kind === 'hex') out.kind = p.kind;
  if (typeof p.pxPerSquare === 'number' && Number.isFinite(p.pxPerSquare)) out.pxPerSquare = clamp(p.pxPerSquare, 8, 2048);
  if (typeof p.feetPerSquare === 'number' && Number.isFinite(p.feetPerSquare)) out.feetPerSquare = clamp(p.feetPerSquare, 0.1, 1000);
  if (typeof p.visible === 'boolean') out.visible = p.visible;
  if (typeof p.colour === 'string' && HEX.test(p.colour)) out.colour = p.colour.toLowerCase();
  if (typeof p.opacity === 'number' && Number.isFinite(p.opacity)) out.opacity = clamp(p.opacity, 0, 1);
  if (p.hexOrientation === 'flat' || p.hexOrientation === 'pointed') out.hexOrientation = p.hexOrientation;
  if (typeof p.lineWidth === 'number' && Number.isFinite(p.lineWidth)) out.lineWidth = clamp(p.lineWidth, 0.25, 256);
  if (typeof p.offsetX === 'number' && Number.isFinite(p.offsetX)) out.offsetX = clamp(p.offsetX, -1e5, 1e5);
  if (typeof p.offsetY === 'number' && Number.isFinite(p.offsetY)) out.offsetY = clamp(p.offsetY, -1e5, 1e5);
  if (typeof p.aboveObjects === 'boolean') out.aboveObjects = p.aboveObjects;
  if (typeof p.exported === 'boolean') out.exported = p.exported;
  return out;
}

function describe(p: GridPatch): string {
  const keys = Object.keys(p);
  if (keys.length === 1 && 'visible' in p) return p.visible ? 'Show grid' : 'Hide grid';
  if ('kind' in p) return p.kind === 'none' ? 'Remove grid' : 'Change grid type';
  if (keys.length === 1) {
    const names: Record<string, string> = { pxPerSquare: 'size', feetPerSquare: 'distance per cell', colour: 'colour', opacity: 'opacity', hexOrientation: 'hex orientation', lineWidth: 'line width', offsetX: 'offset', offsetY: 'offset', aboveObjects: 'layer', exported: 'export setting' };
    return `Grid ${names[keys[0]] ?? keys[0]}`;
  }
  return 'Edit grid';
}

/** Apply a grid patch as one undo step. Resolves false when nothing would change. */
export async function setGrid(editor: Editor, patch: GridPatch, label?: string): Promise<boolean> {
  const clean = sanitizeGridPatch(patch);
  const cur = editor.doc.canvas.grid;
  const next: GridSpec = { ...cur, ...clean };
  if ((Object.keys(clean) as Array<keyof GridSpec>).every((k) => cur[k] === next[k])) return false;
  await editor.patch(label ?? describe(clean), [{ path: ['canvas', 'grid'], value: next }]);
  return true;
}

/** The # key (Plan/06): show / hide the grid, one undo step. A map with no grid type gets a
 * square grid (battlemap) or a flat hex grid (atlas, WD's classic look) on first show. */
export function toggleGrid(editor: Editor): Promise<boolean> {
  const g = editor.doc.canvas.grid;
  if (g.kind === 'none') return setGrid(editor, { kind: editor.doc.mode === 'battlemap' ? 'square' : 'hex', visible: true }, 'Show grid');
  return setGrid(editor, { visible: !g.visible });
}

/** Whether the grid is drawn right now (doc + live preview). */
export function gridShown(g: GridSpec): boolean {
  return g.kind !== 'none' && g.visible;
}

// ------------------------------------------------------------------------------ live preview

interface PreviewState {
  patch: GridPatch | null;
  version: number;
}
const previews = new WeakMap<object, PreviewState>();

export function gridPreviewState(editor: object): Readonly<PreviewState> {
  let s = previews.get(editor);
  if (!s) {
    s = { patch: null, version: 0 };
    previews.set(editor, s);
  }
  return s;
}

/** Show `patch` over the stored grid until cleared (null). Never touches the document. */
export function setGridPreview(editor: object, patch: GridPatch | null): void {
  const s = gridPreviewState(editor) as PreviewState;
  if (!patch && !s.patch) return;
  s.patch = patch ? sanitizeGridPatch(patch) : null;
  s.version++;
}

/** The grid as it should draw now: the document's, with any live preview on top. */
export function effectiveGrid(editor: Editor): GridSpec {
  const p = gridPreviewState(editor).patch;
  return p ? { ...editor.doc.canvas.grid, ...p } : editor.doc.canvas.grid;
}
