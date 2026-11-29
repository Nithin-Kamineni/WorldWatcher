/** Vector drafts (Phase 5, Plan/06 U3 ghost preview): the path / territory / shape a tool is
 * placing but hasn't committed, plus items a tool is hiding while it shows an edited copy. UI
 * state - never journaled, never in the document.
 *
 * One per editor (WeakMap, like objects/objectSelection.ts). Tools write it; the renderers draw
 * a draft exactly like a real item (same geometry cache, same styles) and skip hidden ids. They
 * compare `version` once per frame instead of subscribing. Pure. */
import type { PathItem, RegionItem, ShapeItem } from '../document/vector';
import type { LabelItem } from '../document/labels';
import type { OverlayItem } from '../document/overlays';

export interface VectorDraftState {
  path: PathItem | null;
  region: RegionItem | null;
  shape: ShapeItem | null;
  /** Phase 6: the label the X tool is placing (ghost) / an edited copy while typing in place. */
  label: LabelItem | null;
  /** Phase 6: the box / compass / scale bar / ... being placed. */
  overlay: OverlayItem | null;
  /** Committed items not to draw right now (e.g. the original while its edited copy is shown). */
  hidden: ReadonlySet<string>;
  /** Bumped on every change. */
  version: number;
}

const EMPTY: ReadonlySet<string> = new Set();
const states = new WeakMap<object, VectorDraftState>();

export function vectorDrafts(editor: object): VectorDraftState {
  let s = states.get(editor);
  if (!s) {
    s = { path: null, region: null, shape: null, label: null, overlay: null, hidden: EMPTY, version: 0 };
    states.set(editor, s);
  }
  return s;
}

export function setPathDraft(editor: object, path: PathItem | null): void {
  const s = vectorDrafts(editor);
  if (s.path === path) return;
  s.path = path;
  s.version++;
}

export function setRegionDraft(editor: object, region: RegionItem | null): void {
  const s = vectorDrafts(editor);
  if (s.region === region) return;
  s.region = region;
  s.version++;
}

export function setShapeDraft(editor: object, shape: ShapeItem | null): void {
  const s = vectorDrafts(editor);
  if (s.shape === shape) return;
  s.shape = shape;
  s.version++;
}

export function setLabelDraft(editor: object, label: LabelItem | null): void {
  const s = vectorDrafts(editor);
  if (s.label === label) return;
  s.label = label;
  s.version++;
}

export function setOverlayDraft(editor: object, overlay: OverlayItem | null): void {
  const s = vectorDrafts(editor);
  if (s.overlay === overlay) return;
  s.overlay = overlay;
  s.version++;
}

export function setHiddenVectors(editor: object, ids: Iterable<string> | null): void {
  const s = vectorDrafts(editor);
  const next = ids ? new Set(ids) : EMPTY;
  if (next.size === 0 && s.hidden.size === 0) return;
  s.hidden = next;
  s.version++;
}

export function clearVectorDrafts(editor: object): void {
  const s = vectorDrafts(editor);
  if (!s.path && !s.region && !s.shape && !s.label && !s.overlay && s.hidden.size === 0) return;
  s.path = s.region = s.shape = null;
  s.label = null;
  s.overlay = null;
  s.hidden = EMPTY;
  s.version++;
}
