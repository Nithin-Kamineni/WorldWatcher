/** Re-editing a placed river (Plan/11 UI4, ED3a 5).
 *
 * A river's water lives in the one map-wide freshwater mask, so "change this river" means: take
 * its old coverage back out of the mask, lay the new one in, and put back any OTHER river that
 * ran through the same tiles. `doc.rivers` (document/rivers.ts) is what makes that possible - it
 * remembers the course and the settings, and the rasteriser is a pure function of them, so the
 * bytes a re-draw writes are the bytes a fresh `river.add` would have written. The goldens in
 * river.test.ts are untouched: this file never changes how a river is drawn, only when.
 *
 * **What a re-draw cannot bring back:** freshwater painted by hand, or a lake, UNDER the old
 * river. The mask is one max-composited channel - the old river's bytes are not separable from
 * what was beneath them. Rivers are, because they are recorded. The UI says so.
 *
 * Everything here is ONE undo step: the raster edit and the `doc.rivers` patch go in the same
 * history group. Pure (no React, no Pixi). */
import { ensureFreshwaterLayer } from '../document/freshwater';
import { flattenRiverPoints, newRiverId, riverItemParams, riverPoints, riverRoughBounds, riversOverlap, type RiverItem } from '../document/rivers';
import type { Editor } from '../Editor';
import { addRiver, riverGeometry, riverRunner, type RiverResult } from './applyRiver';
import type { RiverGeometry, RiverParams, RiverPoint } from './river';

export type RiverPatch = Partial<Omit<RiverItem, 'id'>> & { points?: number[] };

export function riversOf(editor: Editor): RiverItem[] {
  return editor.doc.rivers ?? [];
}

export function findRiver(editor: Editor, id: string): RiverItem | undefined {
  return riversOf(editor).find((r) => r.id === id);
}

/** A river item for a course plus the settings a lay used. */
export function riverItemFor(points: ReadonlyArray<RiverPoint>, params: RiverParams, id = newRiverId()): RiverItem {
  return { id, points: flattenRiverPoints(points), width: params.width, roughness: params.roughness, meander: params.meander, fadeIn: params.fadeIn, taper: params.taper, seed: params.seed };
}

/** Run `body` as ONE undo step, joining an open group (an automation batch) rather than nesting.
 * The whole thing is tracked on the editor, so `idle()` and `undo()` wait for it - a group left
 * open when undo runs would simply refuse it. */
function asOneStep(editor: Editor, label: string, body: () => Promise<boolean>): Promise<boolean> {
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

/** Record a laid river in `doc.rivers` (inside whatever step is open). */
export function recordRiver(editor: Editor, item: RiverItem): Promise<void> {
  return editor.patch('River', [{ path: ['rivers'], value: [...riversOf(editor), item] }]);
}

// ------------------------------------------------------------------------------ the mask maths

type Work = Map<number, Uint8Array>;

const tileBytes = (editor: Editor) => editor.doc.raster.tileSize * editor.doc.raster.tileSize;

/** Lay one river into a working set of tiles, writing ONLY keys the set already holds. The
 * rasteriser is max-only, so this composites exactly like a fresh lay. */
async function paintInto(item: RiverItem, geometry: RiverGeometry, work: Work, allowed: Set<number>): Promise<void> {
  const r = riverRunner();
  const plan = await r.plan(riverPoints(item), riverItemParams(item), geometry);
  if (!plan.stroke) return;
  // Copies: the worker transfers the buffers it is handed.
  const tiles: Array<[number, Uint8Array]> = [];
  for (const k of plan.keys) {
    const have = work.get(k);
    if (allowed.has(k) && have) tiles.push([k, have.slice()]);
  }
  const out = await r.run({ geometry, stroke: plan.stroke, tiles });
  for (const [k, t] of out.tiles) if (allowed.has(k)) work.set(k, t);
}

/** The tiles one river covers on an empty mask: its coverage alone. */
async function coverageOf(item: RiverItem, geometry: RiverGeometry): Promise<Work> {
  const r = riverRunner();
  const plan = await r.plan(riverPoints(item), riverItemParams(item), geometry);
  if (!plan.stroke) return new Map();
  const out = await r.run({ geometry, stroke: plan.stroke, tiles: [] });
  return new Map(out.tiles);
}

function subtract(work: Work, cov: Work): void {
  for (const [k, c] of cov) {
    const b = work.get(k);
    if (!b) continue;
    for (let i = 0; i < b.length; i++) b[i] = b[i] > c[i] ? b[i] - c[i] : 0;
  }
}

const allZero = (b: Uint8Array) => !b.some((v) => v !== 0);

/** Take `remove` out of the freshwater mask and lay `add` in its place (either may be null), then
 * put back every other river that ran through the tiles touched. One raster edit = one command. */
async function rewrite(editor: Editor, label: string, remove: RiverItem | null, add: RiverItem | null, others: RiverItem[]): Promise<boolean> {
  const geometry = riverGeometry(editor);
  const layerId = await ensureFreshwaterLayer(editor);
  const size = tileBytes(editor);
  const oldCov = remove ? await coverageOf(remove, geometry) : new Map<number, Uint8Array>();
  const addPlan = add ? await riverRunner().plan(riverPoints(add), riverItemParams(add), geometry) : null;
  if (add && !addPlan?.stroke) {
    editor.notify('That river is too short to draw - spread its points out.', 'warning');
    return false;
  }
  const allowed = new Set<number>([...oldCov.keys(), ...(addPlan?.keys ?? [])]);
  if (!allowed.size) return false;
  return editor.editRasterAsync(layerId, label, async (store) => {
    const work: Work = new Map();
    for (const k of allowed) {
      const t = store.getTileByKey(k);
      work.set(k, t ? t.slice() : new Uint8Array(size));
    }
    subtract(work, oldCov);
    if (add) await paintInto(add, geometry, work, allowed);
    for (const o of others) await paintInto(o, geometry, work, allowed);
    return (s) => {
      for (const [k, bytes] of work) s.replaceTile(k, allZero(bytes) ? null : bytes);
    };
  });
}

/** Rivers other than `skip` whose water could reach `item`'s tiles - re-laid after an erase so a
 * crossing river is not nicked. */
function neighbours(editor: Editor, item: RiverItem, skip: Set<string>): RiverItem[] {
  return riversOf(editor).filter((r) => !skip.has(r.id) && riversOverlap(r, item));
}

// ------------------------------------------------------------------------------ the actions

/** Lay a river AND remember it, as one undo step. This is what the river tool and `river.add`
 * call; `addRiver` alone stays the raster-only path (journal replay, old callers). */
export async function addRecordedRiver(editor: Editor, points: ReadonlyArray<RiverPoint>, partial: Partial<RiverParams> = {}): Promise<RiverResult & { id: string | null }> {
  let id: string | null = null;
  let res: RiverResult | undefined;
  await asOneStep(editor, 'River', async () => {
    res = await addRiver(editor, points, partial);
    if (!res.changed) return false;
    const item = riverItemFor(dedupeForRecord(points), res.params);
    id = item.id;
    await recordRiver(editor, item);
    return true;
  });
  return { ...res!, id };
}

/** The course as it was recorded: the points the rasteriser actually used. */
function dedupeForRecord(points: ReadonlyArray<RiverPoint>): RiverPoint[] {
  const out: RiverPoint[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && Math.hypot(p.x - last.x, p.y - last.y) <= 0.5) continue;
    out.push({ x: p.x, y: p.y });
  }
  return out;
}

/** Change a placed river: erase its old water, lay the new one, patch the record. One step. */
export async function redrawRiver(editor: Editor, id: string, patch: RiverPatch): Promise<boolean> {
  const old = findRiver(editor, id);
  if (!old) {
    editor.notify('That river is no longer on the map.', 'warning');
    return false;
  }
  const next: RiverItem = { ...old, ...patch, id: old.id };
  if (next.points.length < 4) {
    editor.notify('A river needs at least two points.', 'warning');
    return false;
  }
  if (JSON.stringify(next) === JSON.stringify(old)) return false;
  return asOneStep(editor, 'Re-draw river', async () => {
    const ok = await rewrite(editor, 'Re-draw river', old, next, neighbours(editor, old, new Set([old.id])));
    if (!ok) return false;
    await editor.patch('Re-draw river', [{ path: ['rivers'], value: riversOf(editor).map((r) => (r.id === id ? next : r)) }]);
    return true;
  });
}

/** Erase a placed river and forget it. One step. */
export async function removeRiver(editor: Editor, id: string): Promise<boolean> {
  const old = findRiver(editor, id);
  if (!old) return false;
  return asOneStep(editor, 'Erase river', async () => {
    const ok = await rewrite(editor, 'Erase river', old, null, neighbours(editor, old, new Set([old.id])));
    if (!ok) return false;
    await editor.patch('Erase river', [{ path: ['rivers'], value: riversOf(editor).filter((r) => r.id !== id) }]);
    return true;
  });
}

/** The recorded river nearest (x, y) within `tol` world px of its course, topmost (newest) first.
 * A cheap segment test on the clicked points - close enough to pick one up by its bed. */
export function riverAt(editor: Editor, x: number, y: number, tol: number): RiverItem | null {
  let best: { item: RiverItem; d: number } | null = null;
  for (const item of riversOf(editor)) {
    const reach = Math.max(tol, item.width / 2 + tol);
    const b = riverRoughBounds(item);
    if (x < b.x0 - reach || x > b.x1 + reach || y < b.y0 - reach || y > b.y1 + reach) continue;
    let d = Infinity;
    for (let i = 0; i + 3 < item.points.length; i += 2) d = Math.min(d, distToSegment(x, y, item.points[i], item.points[i + 1], item.points[i + 2], item.points[i + 3]));
    // The drawn course meanders off the clicked one, so allow for that too.
    if (d <= reach + item.meander * 0.75 && (!best || d < best.d)) best = { item, d };
  }
  return best?.item ?? null;
}

export function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
