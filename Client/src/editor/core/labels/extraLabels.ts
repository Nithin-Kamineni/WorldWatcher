/** Synthetic labels (Phase 6): text that isn't a document label but must draw with the same MSDF
 * fonts and shader - the scale bar's numbers and unit, a measure readout. Producers (the overlay
 * renderers) publish `LabelItem`s under their own key; the LabelRenderer draws them in the labels
 * slot like real labels, never indexes them, never hit-tests them. UI state per editor (WeakMap,
 * like vector/drafts.ts); consumers compare `version` once per frame. Pure. */
import type { LabelItem } from '../document/labels';

export interface ExtraLabelState {
  /** key -> labels (e.g. 'scaleBar:o123' -> its numbers). */
  readonly sets: ReadonlyMap<string, readonly LabelItem[]>;
  /** Bumped on every change. */
  version: number;
}

const states = new WeakMap<object, { sets: Map<string, readonly LabelItem[]>; version: number }>();

export function extraLabels(editor: object): ExtraLabelState {
  let s = states.get(editor);
  if (!s) {
    s = { sets: new Map(), version: 0 };
    states.set(editor, s);
  }
  return s;
}

/** Publish (or with null / [] clear) the labels under `key`. No-op when the array is the same. */
export function setExtraLabels(editor: object, key: string, labels: readonly LabelItem[] | null): void {
  const s = extraLabels(editor) as { sets: Map<string, readonly LabelItem[]>; version: number };
  const cur = s.sets.get(key);
  if (!labels || labels.length === 0) {
    if (!cur) return;
    s.sets.delete(key);
  } else {
    if (cur === labels) return;
    s.sets.set(key, labels);
  }
  s.version++;
}

/** Every published label, in key order (stable draw order). */
export function allExtraLabels(editor: object): LabelItem[] {
  const s = extraLabels(editor);
  const keys = [...s.sets.keys()].sort();
  const out: LabelItem[] = [];
  for (const k of keys) out.push(...s.sets.get(k)!);
  return out;
}
