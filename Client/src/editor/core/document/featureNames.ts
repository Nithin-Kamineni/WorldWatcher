/** R9 "one name per river" (Plan 12 S5): a named geographic feature - a river, a range, a sea, a
 * lake - keeps ONE name along its whole length and in every map of the chain (world -> continent
 * -> kingdom ...).
 *
 * `doc.featureNames` maps a stable feature id to its name. A recorded river's feature id is its
 * river id (`doc.rivers[].id` - child maps keep the parent's river ids); a label that names a
 * feature carries `featureId` (LabelItem.featureId), so renaming the feature relabels every label
 * of it on every level. The parent link's sync (atlas/parentSync.ts) merges the dict up and down
 * the chain: per id, the newest `at` wins.
 *
 * Pure. `featureNames.test.ts`. */
import type { LabelItem } from './labels';

export type FeatureKind = 'river' | 'range' | 'sea' | 'lake' | 'region';
export const FEATURE_KINDS: readonly FeatureKind[] = ['river', 'range', 'sea', 'lake', 'region'];

export interface FeatureName {
  kind: FeatureKind;
  name: string;
  /** ISO time of the last rename (merge order). */
  at: string;
}

export type FeatureNames = Record<string, FeatureName>;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Stored dict -> clean dict, or undefined when empty / junk (the key is omitted then). */
export function normalizeFeatureNames(raw: unknown): FeatureNames | undefined {
  if (!isObj(raw)) return undefined;
  const out: FeatureNames = {};
  for (const [id, v] of Object.entries(raw)) {
    if (!id || !isObj(v) || typeof v.name !== 'string' || !v.name.trim()) continue;
    const kind = FEATURE_KINDS.includes(v.kind as FeatureKind) ? (v.kind as FeatureKind) : 'region';
    out[id] = { kind, name: v.name.trim(), at: typeof v.at === 'string' ? v.at : '1970-01-01T00:00:00.000Z' };
  }
  return Object.keys(out).length ? out : undefined;
}

/** Per id, the newer `at` wins; a tie keeps `a`. Returns a new dict (or `a` itself when `b` adds
 * nothing, so callers can compare identity). */
export function mergeFeatureNames(a: FeatureNames | undefined, b: FeatureNames | undefined): FeatureNames | undefined {
  if (!b) return a;
  let out: FeatureNames | undefined;
  for (const [id, n] of Object.entries(b)) {
    const cur = a?.[id];
    if (cur && (cur.at >= n.at || (cur.name === n.name && cur.kind === n.kind))) continue;
    out ??= { ...(a ?? {}) };
    out[id] = { ...n };
  }
  return out ?? a;
}

/** Only the entries whose id is in `ids` (what a child map of an area inherits). */
export function pickFeatureNames(names: FeatureNames | undefined, ids: Iterable<string>): FeatureNames | undefined {
  if (!names) return undefined;
  const out: FeatureNames = {};
  for (const id of ids) if (names[id]) out[id] = { ...names[id] };
  return Object.keys(out).length ? out : undefined;
}

/** Labels naming a feature whose text no longer matches its name -> updated copies (for one
 * `editVector('labels', ...)` put). */
export function relabelDelta(labels: readonly LabelItem[], names: FeatureNames | undefined): LabelItem[] {
  if (!names) return [];
  const out: LabelItem[] = [];
  for (const l of labels) {
    const id = (l as LabelItem & { featureId?: string }).featureId;
    const n = id ? names[id] : undefined;
    if (n && l.text !== n.name) out.push({ ...l, text: n.name });
  }
  return out;
}

/** Rename (or name) one feature. */
export function withFeatureName(names: FeatureNames | undefined, id: string, kind: FeatureKind, name: string, at = new Date().toISOString()): FeatureNames {
  return { ...(names ?? {}), [id]: { kind, name: name.trim(), at } };
}
