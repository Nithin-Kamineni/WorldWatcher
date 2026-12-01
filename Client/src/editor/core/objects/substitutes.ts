/** Substituted stamps from a .wonderdraft_map import (Plan/11 UI4, W15; ED8a 4).
 *
 * The importer never drops a symbol it has no art for: it picks the closest stamp it does have
 * and records the swap in `document.raw.wonderdraft.substituted` as `{objectId, layer, original,
 * assetId}` (`Server/app/services/wd_import/convert.py`). Until now the report counted them -
 * "6 substituted" - without telling you WHICH ones, so finding them on an 8K map meant hunting.
 *
 * So: "Highlight substitutes on the map" in the import report puts an amber badge on each one
 * (an overlay, never exported - `render/substituteOverlay.ts`), and selecting one offers Replace
 * or Keep. Both answers REMOVE it from the report, so the list is the work still to do, and both
 * are one undo step. `substitutes.test.ts`. */
import type { Editor } from '../Editor';
import type { PlacedObject } from '../document/objects';

export interface Substitution {
  /** The placed object's id. */
  objectId: string;
  /** The stamps layer it was imported onto. */
  layer: string;
  /** The Wonderdraft texture path the map asked for. */
  original: string;
  /** The editor asset put there instead. */
  assetId: string;
}

interface SubstituteUi {
  /** The report's "Highlight substitutes on the map" switch. */
  highlight: boolean;
  /** "Replace…" is waiting for the next pick in the asset browser, for this object. */
  replacing: string | null;
  version: number;
}

const uiStates = new WeakMap<object, SubstituteUi>();
const parsed = new WeakMap<object, ReadonlyMap<string, Substitution>>();

export function substituteUi(editor: object): Readonly<SubstituteUi> {
  let s = uiStates.get(editor);
  if (!s) {
    s = { highlight: false, replacing: null, version: 0 };
    uiStates.set(editor, s);
  }
  return s;
}

export function setSubstituteHighlight(editor: Editor, on: boolean): void {
  const s = substituteUi(editor) as SubstituteUi;
  if (s.highlight === on) return;
  s.highlight = on;
  if (!on) s.replacing = null;
  s.version++;
  editor.emit();
}

/** Arm "the next stamp picked in the browser replaces this one" (null cancels). */
export function beginReplaceSubstitute(editor: Editor, objectId: string | null): void {
  const s = substituteUi(editor) as SubstituteUi;
  if (s.replacing === objectId) return;
  s.replacing = objectId;
  s.version++;
  editor.emit();
}

/** Every substitution the import recorded, by object id. Memoised on the `raw` object, which the
 * document keeps whole - so this re-parses only when `raw` is actually rewritten. */
export function substitutions(editor: Editor): ReadonlyMap<string, Substitution> {
  const raw = editor.doc.raw;
  if (!raw) return EMPTY;
  const hit = parsed.get(raw);
  if (hit) return hit;
  const map = new Map<string, Substitution>();
  const wd = raw.wonderdraft as { substituted?: unknown } | undefined;
  const list = wd && typeof wd === 'object' ? wd.substituted : undefined;
  if (Array.isArray(list)) {
    for (const e of list) {
      if (!e || typeof e !== 'object') continue;
      const r = e as Record<string, unknown>;
      if (typeof r.objectId !== 'string' || typeof r.layer !== 'string') continue;
      map.set(r.objectId, { objectId: r.objectId, layer: r.layer, original: typeof r.original === 'string' ? r.original : '', assetId: typeof r.assetId === 'string' ? r.assetId : '' });
    }
  }
  parsed.set(raw, map);
  return map;
}

const EMPTY: ReadonlyMap<string, Substitution> = new Map();

export function substitutionFor(editor: Editor, objectId: string | undefined): Substitution | undefined {
  return objectId ? substitutions(editor).get(objectId) : undefined;
}

export function hasSubstitutions(editor: Editor): boolean {
  return substitutions(editor).size > 0;
}

/** The objects to badge: the substitutions that still exist on a visible stamps layer. */
export function substitutedObjects(editor: Editor): Array<{ layer: string; obj: PlacedObject; sub: Substitution }> {
  const out: Array<{ layer: string; obj: PlacedObject; sub: Substitution }> = [];
  for (const sub of substitutions(editor).values()) {
    const obj = editor.doc.objects[sub.layer]?.find((o) => o.id === sub.objectId);
    if (obj) out.push({ layer: sub.layer, obj, sub });
  }
  return out;
}

/** The report without `objectId` - the patch both answers write. */
function withoutEntry(editor: Editor, objectId: string): Array<{ path: (string | number)[]; value: unknown }> | null {
  const raw = editor.doc.raw;
  const wd = raw?.wonderdraft as { substituted?: unknown } | undefined;
  const list = wd && typeof wd === 'object' && Array.isArray(wd.substituted) ? wd.substituted : null;
  if (!list) return null;
  const next = list.filter((e) => !e || typeof e !== 'object' || (e as Record<string, unknown>).objectId !== objectId);
  if (next.length === list.length) return null;
  return [{ path: ['raw', 'wonderdraft', 'substituted'], value: next }];
}

/** "Keep": the stamp the importer chose is fine. It stops being flagged. One undo step. */
export async function keepSubstitute(editor: Editor, objectId: string): Promise<boolean> {
  const ops = withoutEntry(editor, objectId);
  if (!ops) return false;
  await editor.patch('Keep substituted stamp', ops);
  return true;
}

/** "Replace…": put `assetId` on the object AND stop flagging it, as ONE undo step. */
export async function replaceSubstitute(editor: Editor, objectId: string, assetId: string): Promise<boolean> {
  const sub = substitutions(editor).get(objectId);
  if (!sub) return false;
  const obj = editor.doc.objects[sub.layer]?.find((o) => o.id === objectId);
  if (!obj) return false;
  const label = 'Replace substituted stamp';
  const own = !editor.history.grouping;
  if (own) editor.history.beginGroup({ label });
  try {
    if (obj.asset !== assetId) await editor.editObjects(sub.layer, label, { put: [{ ...obj, asset: assetId }], remove: [] });
    const ops = withoutEntry(editor, objectId);
    if (ops) await editor.patch(label, ops);
  } finally {
    if (own) await editor.history.endGroup();
  }
  beginReplaceSubstitute(editor, null);
  return true;
}
