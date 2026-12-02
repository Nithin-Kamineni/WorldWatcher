/** Plan 12 S4: the climate fields of the map's world, rebuilt on demand from `doc.worldgen`'s
 * settings (a second or two in a worker) and cached per editor until the record changes. The data
 * maps, the seasons view, the "what's here" probe and the forest planter all read them through
 * here, so a world is rebuilt at most once however many of them are open. Nothing is stored in
 * the document. Pure apart from the `Editor` it is handed. */
import type { Editor } from '../Editor';
import { getWorldgenRunner, worldSpecFor } from './applyWorld';
import type { ClimateFields } from './climateRecord';
import { normalizeWorldgen } from './record';

interface Entry {
  key: string;
  fields: Promise<ClimateFields | null>;
}

const cache = new WeakMap<Editor, Entry>();

/** The record's identity: a new generation or a regenerated stage changes it. */
export function climateFieldsKey(editor: Editor): string | null {
  const rec = normalizeWorldgen(editor.doc.worldgen);
  if (!rec || !rec.climate) return null;
  return `${rec.generatedAt}|${JSON.stringify(rec.settings)}|${editor.doc.canvas.width}x${editor.doc.canvas.height}|${editor.doc.canvas.projection ?? 'flat'}`;
}

/** The fields, or null when the map has no world (or a pre-S4 world with no climate). The grid is
 * a quarter of a 1:2 mask, capped to 1024 wide - the fields' own size. */
export function climateFieldsFor(editor: Editor): Promise<ClimateFields | null> {
  const key = climateFieldsKey(editor);
  if (!key) return Promise.resolve(null);
  const hit = cache.get(editor);
  if (hit && hit.key === key) return hit.fields;
  const rec = normalizeWorldgen(editor.doc.worldgen)!;
  const c = editor.doc.canvas;
  const maskW = Math.min(4096, Math.max(256, Math.round(c.width / 2)));
  const maskH = Math.max(128, Math.round((maskW * c.height) / c.width));
  const spec = worldSpecFor(editor, rec.settings, maskW, maskH);
  const fields = getWorldgenRunner()
    .fields(spec)
    .catch(() => null);
  cache.set(editor, { key, fields });
  return fields;
}

/** The cached fields if they are ready and current (no rebuild), else null. */
export function peekClimateFields(editor: Editor): Promise<ClimateFields | null> | null {
  const key = climateFieldsKey(editor);
  const hit = cache.get(editor);
  return key && hit && hit.key === key ? hit.fields : null;
}
