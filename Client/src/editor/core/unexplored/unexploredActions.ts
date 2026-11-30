/** What the Unexplored layer's actions DO (Plan/10 GLB1): the Map menu, the territory right-click,
 * the tool options, the command palette and the automation commands (`unexplored.*`) all call
 * these, so they are the same action. Every pixel change is ONE raster undo step through the
 * editor's funnel (`editRaster` / the lasso's region jobs, which go to the raster worker when
 * big). Style changes are one layer-param patch. "Preview as players" is UI state (never saved,
 * never journaled), per editor.
 *
 * Pure apart from the Editor it is handed (no React, no Pixi). */
import type { Editor } from '../Editor';
import {
  ensureUnexploredLayer,
  findUnexploredLayer,
  takeStartUnexplored,
  unexploredParams,
  type UnexploredParams,
} from '../document/unexplored';
import type { Pt } from '../raster/polygon';
import { normalizeLasso } from '../raster/polygon';
import { runJob } from '../tools/lassoActions';
import { regionGeometry } from '../vector/geometry';

/** What an action covers. Points are image px. */
export type UnexploredArea =
  | { kind: 'all' }
  | { kind: 'rect'; x: number; y: number; width: number; height: number }
  | { kind: 'polygon'; points: ReadonlyArray<Pt> }
  | { kind: 'territory'; id: string }
  | { kind: 'selection' };

export interface UnexploredResult {
  changed: boolean;
  /** Why nothing happened (a refused edit, a missing territory...), for the UI and automation. */
  reason?: string;
}

// ------------------------------------------------------------------------------ UI state

export interface UnexploredUi {
  /** "Preview as players": the blackout drawn opaque in its style (the GM's veil otherwise). */
  preview: boolean;
  /** Bumped on every change (the renderer keys on it, never on editor.version). */
  version: number;
}
const uis = new WeakMap<object, UnexploredUi>();

export function unexploredUi(editor: object): UnexploredUi {
  let u = uis.get(editor);
  if (!u) uis.set(editor, (u = { preview: false, version: 0 }));
  return u;
}

export function setUnexploredPreview(editor: Editor, on: boolean): void {
  const u = unexploredUi(editor);
  if (u.preview === on) return;
  u.preview = on;
  u.version++;
  editor.emit();
}

// ------------------------------------------------------------------------------ helpers

function atlasOnly(editor: Editor): string | null {
  return editor.doc.mode === 'atlas' ? null : 'The Unexplored layer is for atlas maps - battlemaps use fog of war on the play map.';
}

function rectPoints(r: { x: number; y: number; width: number; height: number }): Pt[] {
  const x0 = Math.min(r.x, r.x + r.width);
  const y0 = Math.min(r.y, r.y + r.height);
  const x1 = Math.max(r.x, r.x + r.width);
  const y1 = Math.max(r.y, r.y + r.height);
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

function flatToPts(flat: readonly number[]): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) out.push({ x: flat[i], y: flat[i + 1] });
  return out;
}

/** Territory name for labels ("Reveal Aldmark"). */
function territoryName(editor: Editor, id: string): string {
  return editor.vectorItem('regions', id)?.name?.trim() || 'territory';
}

function label(reveal: boolean, area: UnexploredArea, editor: Editor): string {
  const verb = reveal ? 'Reveal' : 'Hide';
  switch (area.kind) {
    case 'all':
      return `${verb} everything`;
    case 'selection':
      return `${verb} selection`;
    case 'territory':
      return `${verb} ${territoryName(editor, area.id)}`;
    default:
      return `${verb} area`;
  }
}

/** The area as lasso paths (image px), or a reason it has none. */
function areaPaths(editor: Editor, area: Exclude<UnexploredArea, { kind: 'all' }>): { paths: ReturnType<typeof normalizeLasso> } | { reason: string } {
  if (area.kind === 'selection') {
    if (!editor.selection.active) return { reason: 'Nothing is selected - draw a lasso first (L).' };
    return { paths: editor.selection.paths };
  }
  if (area.kind === 'territory') {
    const r = editor.vectorItem('regions', area.id);
    if (!r) return { reason: `No territory "${area.id}".` };
    const paths = normalizeLasso(flatToPts(regionGeometry(r).outline));
    return paths.length ? { paths } : { reason: 'That territory has no area.' };
  }
  const pts = area.kind === 'rect' ? rectPoints(area) : area.points;
  const paths = normalizeLasso(pts);
  return paths.length ? { paths } : { reason: 'The area is empty (it needs at least three distinct points).' };
}

// ------------------------------------------------------------------------------ actions

/** Reveal (`reveal`) or hide an area of the map. One undo step; resolves when it is recorded. */
export async function editUnexplored(editor: Editor, reveal: boolean, area: UnexploredArea): Promise<UnexploredResult> {
  const why = atlasOnly(editor);
  if (why) return { changed: false, reason: why };
  // Revealing on a map with no blackout yet changes nothing - don't add the layer for it.
  if (reveal && !findUnexploredLayer(editor.doc)) return { changed: false, reason: 'Nothing on this map is unexplored.' };
  const id = await ensureUnexploredLayer(editor);
  if (!id) return { changed: false, reason: why ?? 'No Unexplored layer.' };
  const text = label(reveal, area, editor);
  if (area.kind === 'all') {
    const changed = await editor.editRaster(id, text, (store) => {
      if (reveal) {
        for (const key of [...store.keys()]) store.replaceTile(key, null);
        return;
      }
      const w = store.maskWidth;
      const h = store.maskHeight;
      store.writeRegion(0, 0, w, h, new Uint8Array(w * h).fill(255), 'max');
    });
    return changed ? { changed } : { changed, reason: editor.notice?.message };
  }
  const got = areaPaths(editor, area);
  if ('reason' in got) {
    if (area.kind === 'selection') editor.notify(got.reason, 'warning');
    return { changed: false, reason: got.reason };
  }
  const r = await runJob(editor, id, text, { op: reveal ? 'erase' : 'fill', paths: got.paths });
  return r.changed ? { changed: true } : { changed: false, reason: editor.notice?.message };
}

export const revealArea = (editor: Editor, area: UnexploredArea) => editUnexplored(editor, true, area);
export const hideArea = (editor: Editor, area: UnexploredArea) => editUnexplored(editor, false, area);

/** Change the look (style, edge softness, GM veil, label). One undo step ("Unexplored look"). Adds
 * the layer first (journaled, not an undo step) on a map that has none. */
export async function setUnexploredLook(editor: Editor, patch: Partial<UnexploredParams>): Promise<UnexploredResult> {
  const why = atlasOnly(editor);
  if (why) return { changed: false, reason: why };
  const id = await ensureUnexploredLayer(editor);
  const layer = id ? findUnexploredLayer(editor.doc) : undefined;
  if (!layer) return { changed: false, reason: 'No Unexplored layer.' };
  const cur = unexploredParams(layer);
  const next = unexploredParams({ params: { ...cur, ...patch } });
  if (JSON.stringify(cur) === JSON.stringify(next)) return { changed: false };
  const params: Record<string, unknown> = { ...layer.params, ...next };
  if (!next.label) delete params.label;
  await editor.setLayer(layer.id, { params }, 'Unexplored look');
  return { changed: true };
}

/** "Start with everything unexplored" (New Map): hides the whole map once, right after the editor
 * opens, when NewMapDialog asked for it. A normal "Hide everything" undo step. */
export async function applyPendingUnexplored(editor: Editor): Promise<boolean> {
  if (editor.doc.mode !== 'atlas' || !takeStartUnexplored(editor.projectId)) return false;
  return (await hideArea(editor, { kind: 'all' })).changed;
}
