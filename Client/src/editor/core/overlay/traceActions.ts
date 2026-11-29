/** Trace image actions (Phase 6, Plan/03 §8, WD trace tool). A trace image is an uploaded asset
 * (`assets` row) referenced by a `TraceItem` in `doc.overlays` on an `overlays` layer, so it
 * follows the project; it is NEVER exported (EditorScene.renderRegion hides its slots).
 *
 * Every edit is a vector delta through the editor (`editVector`, one undo step; drags are a
 * vector stroke). The menu, the options panel, the trace tool and `trace.*` automation all call
 * these. UI state: which trace the panel edits (`traceSelection`, WeakMap per editor). Pure. */
import type { Editor } from '../Editor';
import { findLayer, newId } from '../document/createDocument';
import type { OverlayItem, TraceBlend, TraceItem } from '../document/overlays';
import { ensureVectorLayer } from '../vector/vectorLayers';
import { overlayContextOf, overlayHitDistance, setTraceSize } from './geometry';

/** Asset type trace pictures are uploaded as (an editor working image, `assets.asset_type`). */
export const TRACE_ASSET_TYPE = 'editor_asset';

export const TRACE_BLENDS: readonly TraceBlend[] = ['normal', 'multiply', 'screen', 'overlay'];

export function traceItems(editor: Editor): TraceItem[] {
  return (editor.doc.overlays as readonly OverlayItem[]).filter((o): o is TraceItem => o.kind === 'trace');
}

export function traceItem(editor: Editor, id: string | null | undefined): TraceItem | undefined {
  if (!id) return undefined;
  const it = editor.vectorItem('overlays', id);
  return it && it.kind === 'trace' ? it : undefined;
}

// ------------------------------------------------------------------------------ selection (UI)

interface TraceSel {
  id: string | null;
  version: number;
}
const selections = new WeakMap<object, TraceSel>();

export function traceSelection(editor: object): Readonly<TraceSel> {
  let s = selections.get(editor);
  if (!s) {
    s = { id: null, version: 0 };
    selections.set(editor, s);
  }
  return s;
}

export function selectTrace(editor: object, id: string | null): void {
  const s = traceSelection(editor) as TraceSel;
  if (s.id === id) return;
  s.id = id;
  s.version++;
}

/** The trace the options panel edits: the selected one, else the topmost. */
export function activeTrace(editor: Editor): TraceItem | undefined {
  const sel = traceItem(editor, traceSelection(editor).id);
  if (sel) return sel;
  const all = traceItems(editor);
  return all.sort((a, b) => (a.z ?? 0) - (b.z ?? 0) || (a.id < b.id ? -1 : 1))[all.length - 1];
}

// ------------------------------------------------------------------------------ edits

export interface AddTraceInput {
  assetId: string;
  /** The image's natural size, when known (used to fit it and for hit tests before it loads). */
  width?: number | null;
  height?: number | null;
  cx?: number;
  cy?: number;
  /** Image px per source px. Default: contain-fit to the canvas (or 1 with an unknown size). */
  scale?: number;
  rot?: number;
  opacity?: number;
  blend?: TraceBlend;
  above?: boolean;
}

/** Fit scale: the image contained in the canvas. */
export function traceFitScale(editor: Editor, w: number, h: number): number {
  const { width, height } = editor.doc.canvas;
  return w > 0 && h > 0 ? Math.min(width / w, height / h) : 1;
}

/** Add a trace image (creating an Overlays layer on first use) as one undo step; selects it.
 * Resolves the new item's id, or null when the layer can't be edited. */
export async function addTrace(editor: Editor, input: AddTraceInput): Promise<string | null> {
  const layer = await ensureVectorLayer(editor, 'overlays');
  const w = input.width ?? 0;
  const h = input.height ?? 0;
  if (w > 0 && h > 0 && setTraceSize(input.assetId, w, h)) editor.vectorIndex.refreshOverlays((o) => o.kind === 'trace' && o.assetId === input.assetId);
  const { width, height } = editor.doc.canvas;
  const item: TraceItem = {
    kind: 'trace',
    id: newId('trace'),
    layer,
    assetId: input.assetId,
    cx: input.cx ?? width / 2,
    cy: input.cy ?? height / 2,
    scale: input.scale ?? traceFitScale(editor, w, h),
    opacity: input.opacity ?? 0.5,
  };
  if (input.rot) item.rot = input.rot;
  if (input.blend && input.blend !== 'normal') item.blend = input.blend;
  if (input.above) item.above = true;
  // Above everything else on its slot.
  const top = traceItems(editor).reduce((m, t) => Math.max(m, t.z ?? 0), 0);
  if (traceItems(editor).length) item.z = top + 1;
  const ok = await editor.editVector('overlays', 'Add trace image', { put: [item], remove: [] });
  if (!ok) return null;
  selectTrace(editor, item.id);
  return item.id;
}

export type TracePatch = Partial<Pick<TraceItem, 'cx' | 'cy' | 'scale' | 'rot' | 'opacity' | 'blend' | 'above' | 'locked' | 'z'>>;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The item with `patch` applied, defaults omitted the way normalizeOverlay stores them. */
export function patchTrace(t: TraceItem, patch: TracePatch): TraceItem {
  const next: TraceItem = { ...t };
  if (typeof patch.cx === 'number' && Number.isFinite(patch.cx)) next.cx = patch.cx;
  if (typeof patch.cy === 'number' && Number.isFinite(patch.cy)) next.cy = patch.cy;
  if (typeof patch.scale === 'number' && patch.scale > 0) next.scale = Math.min(patch.scale, 1024);
  if (typeof patch.rot === 'number' && Number.isFinite(patch.rot)) {
    if (patch.rot === 0) delete next.rot;
    else next.rot = patch.rot;
  }
  if (typeof patch.opacity === 'number' && Number.isFinite(patch.opacity)) next.opacity = clamp(patch.opacity, 0, 1);
  if (patch.blend) {
    if (patch.blend === 'normal') delete next.blend;
    else next.blend = patch.blend;
  }
  if (typeof patch.above === 'boolean') {
    if (patch.above) next.above = true;
    else delete next.above;
  }
  if (typeof patch.locked === 'boolean') {
    if (patch.locked) next.locked = true;
    else delete next.locked;
  }
  if (typeof patch.z === 'number' && Number.isFinite(patch.z)) {
    if (patch.z === 0) delete next.z;
    else next.z = patch.z;
  }
  return next;
}

function label(patch: TracePatch): string {
  const k = Object.keys(patch);
  if (k.length === 1) {
    const names: Record<string, string> = { cx: 'Move', cy: 'Move', scale: 'Scale', rot: 'Rotate', opacity: 'Trace opacity:', blend: 'Trace blend:', above: 'Trace order:', locked: 'Lock', z: 'Reorder' };
    const n = names[k[0]] ?? 'Edit';
    if (n.endsWith(':')) return n.slice(0, -1);
    return `${n} trace image`;
  }
  if (k.every((x) => x === 'cx' || x === 'cy')) return 'Move trace image';
  return 'Edit trace image';
}

/** Edit one trace item as one undo step. */
export async function updateTrace(editor: Editor, id: string, patch: TracePatch, lbl?: string): Promise<boolean> {
  const t = traceItem(editor, id);
  if (!t) {
    editor.notify('That trace image is gone.', 'warning');
    return false;
  }
  return editor.editVector('overlays', lbl ?? label(patch), { put: [patchTrace(t, patch)], remove: [] });
}

export async function removeTrace(editor: Editor, id: string): Promise<boolean> {
  if (!traceItem(editor, id)) return false;
  const ok = await editor.editVector('overlays', 'Remove trace image', { put: [], remove: [id] });
  if (ok && traceSelection(editor).id === id) selectTrace(editor, null);
  return ok;
}

/** The topmost trace under (x, y) on a visible layer, or null. */
export function traceAt(editor: Editor, x: number, y: number, tol = 0): TraceItem | null {
  const ctx = overlayContextOf(editor.doc);
  const sorted = traceItems(editor)
    .filter((t) => findLayer(editor.doc, t.layer)?.visible !== false)
    .sort((a, b) => Number(!!b.above) - Number(!!a.above) || (b.z ?? 0) - (a.z ?? 0) || (a.id < b.id ? 1 : -1));
  for (const t of sorted) if (overlayHitDistance(t, ctx, x, y, tol) !== null) return t;
  return null;
}
