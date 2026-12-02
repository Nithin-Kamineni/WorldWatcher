/** Plan 12 S13: the editor-side plumbing the hex-crawl, point-crawl and sea-chart writers share -
 * one undo step (joining an open automation batch), layers found (or made) by
 * `params.worldgenKind`, the "replace only what this generator made" vector / object write, and
 * label styles from the map's presets. Pure apart from the `Editor` it is handed. */
import type { Editor } from '../../Editor';
import { allLayers } from '../../document/createDocument';
import { presetStyle, type LabelItem } from '../../document/labels';
import type { PlacedObject } from '../../document/objects';
import type { Layer, LayerKind } from '../../document/types';
import type { VectorCollection, VectorItem } from '../../document/vector';
import { findLabelPreset } from '../../theme/labelPresets';
import { peopleInputFor } from '../applyPeople';
import type { CrawlGrid } from './crawlCommon';

export interface KindLayerSpec {
  kind: LayerKind;
  name: string;
  params?: Record<string, unknown>;
  gmOnly?: boolean;
}

/** Run `body` as ONE undo step `label` (or inside the open group, e.g. an automation batch). */
export function asOneStep<T>(editor: Editor, label: string, body: () => Promise<T>): Promise<T> {
  const own = !editor.history.grouping;
  if (own) editor.history.beginGroup({ label });
  const done = (async () => {
    try {
      return await body();
    } finally {
      if (own) await editor.history.endGroup();
    }
  })();
  if (own) editor.track(done);
  return done;
}

/** The layer generated for `key` (params.worldgenKind), or undefined. */
export function kindLayer(editor: Editor, key: string, kind?: LayerKind): Layer | undefined {
  return allLayers(editor.doc).find((l) => l.params.worldgenKind === key && (!kind || l.kind === kind));
}

/** Locked target layers, as a refusal message (null = none locked). */
export function lockedMessage(editor: Editor, keys: readonly string[], what: string): string | null {
  const locked = keys.map((k) => kindLayer(editor, k)).filter((l): l is Layer => !!l && l.locked);
  if (!locked.length) return null;
  const one = locked.length === 1;
  return `${locked.map((l) => `"${l.name}"`).join(', ')} ${one ? 'is' : 'are'} locked - unlock ${one ? 'it' : 'them'} to ${what}.`;
}

/** Find or make every layer (inside the caller's step); a hidden one is shown. Returns key -> id. */
export async function ensureKindLayers(editor: Editor, specs: Record<string, KindLayerSpec>, label: string): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (const [key, spec] of Object.entries(specs)) {
    let layer = kindLayer(editor, key, spec.kind);
    if (!layer) {
      const id = await editor.addLayer(spec.kind, spec.name, { ...(spec.params ?? {}), worldgenKind: key });
      if (spec.gmOnly) await editor.setLayer(id, { gmOnly: true }, label);
      layer = allLayers(editor.doc).find((l) => l.id === id)!;
    } else if (!layer.visible) await editor.setLayer(layer.id, { visible: true }, label);
    ids.set(key, layer.id);
  }
  return ids;
}

/** Replace this generator's items (ids matching `mine`) in one collection with `items`. */
export async function replaceVectors(editor: Editor, coll: VectorCollection, items: VectorItem[], mine: (id: string) => boolean, label: string): Promise<void> {
  const keep = new Set(items.map((it) => it.id));
  const remove = (editor.doc[coll] as readonly VectorItem[]).filter((it) => mine(it.id) && !keep.has(it.id) && !editor.vectorEditBlocker(coll, it.layer)).map((it) => it.id);
  if (!items.length && !remove.length) return;
  if (!(await editor.editVector(coll, label, { put: items, remove }))) throw new Error(`Could not write the ${coll}.`);
}

/** Replace this generator's objects (ids matching `mine`) on one stamps layer with `items`. */
export async function replaceObjects(editor: Editor, layerId: string, items: PlacedObject[], mine: (id: string) => boolean, label: string): Promise<void> {
  const keep = new Set(items.map((o) => o.id));
  const remove = (editor.doc.objects[layerId] ?? []).filter((o) => mine(o.id) && !keep.has(o.id)).map((o) => o.id);
  if (!items.length && !remove.length) return;
  if (!(await editor.editObjects(layerId, label, { put: items, remove }))) throw new Error('Could not write the stamps.');
}

/** Remove every item matching `mine` from the collections (inside the caller's step). */
export async function removeVectors(editor: Editor, colls: readonly VectorCollection[], mine: (id: string) => boolean, label: string): Promise<number> {
  let n = 0;
  for (const coll of colls) {
    const remove = (editor.doc[coll] as readonly VectorItem[]).filter((it) => mine(it.id) && !editor.vectorEditBlocker(coll, it.layer)).map((it) => it.id);
    if (!remove.length) continue;
    n += remove.length;
    if (!(await editor.editVector(coll, label, { put: [], remove }))) throw new Error(`Could not remove the ${coll}.`);
  }
  return n;
}

/** Merge `extra` into a layer's params (a doc write inside the caller's step). */
export async function setLayerParams(editor: Editor, layerId: string, extra: Record<string, unknown>, label: string): Promise<void> {
  const layer = allLayers(editor.doc).find((l) => l.id === layerId);
  if (!layer) return;
  await editor.setLayer(layerId, { params: { ...layer.params, ...extra } }, label);
}

/** A label style: the map's preset `presetId` at `size` px, else a plain ink style. */
export function labelStyle(editor: Editor, presetId: string, size: number, colour?: string): Omit<LabelItem, 'id' | 'layer' | 'text' | 'x' | 'y'> {
  const preset = findLabelPreset(editor.doc, presetId);
  const base = preset ? presetStyle(preset, editor.doc.canvas) : { font: 'IM FELL DW Pica', size, colour: colour ?? '#2e2416' };
  return { ...base, size: Math.max(4, Math.round(size * 10) / 10), ...(colour ? { colour } : {}) };
}

/** Image px scale for line widths and text: 1 at a 4096 px long edge. */
export function pxScale(editor: Editor): number {
  const c = editor.doc.canvas;
  return Math.max(0.25, Math.max(c.width, c.height) / 4096);
}

/** The coarse input grid for the open map (the people stage's; never writes). */
export async function crawlGridFor(editor: Editor): Promise<CrawlGrid> {
  return peopleInputFor(editor);
}

/** True when the map has any land on its land layer. */
export function gridHasLand(g: CrawlGrid): boolean {
  for (let i = 0; i < g.land.length; i++) if (g.land[i] === 1) return true;
  return false;
}
