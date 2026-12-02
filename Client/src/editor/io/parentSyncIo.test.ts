/** parentSyncIo against an in-memory server: flow down, push up, clash, the 409 retry. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tileKey } from '../../engine/maskTiles';
import { Editor, ConflictError, type ProjectApi } from '../core/Editor';
import { MemorySpillStore } from '../core/commands/History';
import { createDocument } from '../core/document/createDocument';
import type { MapProjectDoc, TileRef } from '../core/document/types';
import { MemoryJournalStore } from '../core/io/journal';
import { syncCodec } from '../core/raster/codec';
import { encodeTile, inflateTile } from '../core/raster/tileCodec';
import { childResampleJob } from '../core/atlas/detailMap';
import { detailChildTiles } from '../core/atlas/childDetail';
import { detailSeedFor } from './detailMapIo';
import { resampleTiles } from '../core/atlas/detailResample';
import type { ResampleJob } from '../core/atlas/detailResample';

interface Row {
  id: string;
  name: string;
  revision: number;
  document: MapProjectDoc;
}
const server = { rows: new Map<string, Row>(), blobs: new Map<string, Uint8Array>(), conflictOnce: new Set<string>() };

vi.mock('../../api/resources/mapProjects', () => ({
  getMapProject: async (id: string) => {
    const r = server.rows.get(id)!;
    return { id: r.id, name: r.name, revision: r.revision, document: JSON.parse(JSON.stringify(r.document)) };
  },
  fetchTiles: async (_id: string, hashes: string[]) => new Map(hashes.filter((h) => server.blobs.has(h)).map((h) => [h, server.blobs.get(h)!])),
  missingTiles: async (_id: string, hashes: string[]) => hashes.filter((h) => !server.blobs.has(h)),
  putTile: async (_id: string, h: string, b: Uint8Array) => void server.blobs.set(h, b),
  patchMapProject: async (id: string, revision: number, body: { document: MapProjectDoc }) => {
    const r = server.rows.get(id)!;
    if (server.conflictOnce.delete(id)) {
      r.revision++;
      throw new ConflictError(r.revision);
    }
    if (revision !== r.revision) throw new ConflictError(r.revision);
    r.document = JSON.parse(JSON.stringify(body.document));
    r.revision++;
    return { id, name: r.name, revision: r.revision };
  },
}));
vi.mock('../../api/adapters', () => ({ apiMapProjectToSummary: (p: unknown) => p }));
vi.mock('../../store/useMapProjectStore', () => ({ useMapProjectStore: { getState: () => ({ upsert: () => undefined }) } }));

const { applyPushUp, childHasEdits, flowDown, planPushUp } = await import('./parentSyncIo');

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async (_id, hashes) => new Map(hashes.filter((h) => server.blobs.has(h)).map((h) => [h, server.blobs.get(h)!])),
};

const PW = 4096;
const RECT = { x: 1024, y: 1024, width: 1024, height: 1024 };
const CHILD = { width: 2048, height: 2048 };
const TS = 512;

/** Parent land mask (scale 0.5 -> 2048², 4x4 tiles): a disc at mask (800, 800). */
function parentLand(): Map<number, Uint8Array> {
  const tiles = new Map<number, Uint8Array>();
  for (let y = 600; y < 1000; y++)
    for (let x = 600; x < 1000; x++) {
      if ((x - 800) ** 2 + (y - 800) ** 2 >= 150 ** 2) continue;
      const k = tileKey(Math.floor(x / TS), Math.floor(y / TS));
      let t = tiles.get(k);
      if (!t) tiles.set(k, (t = new Uint8Array(TS * TS)));
      t[(y % TS) * TS + (x % TS)] = 255;
    }
  return tiles;
}

async function storeTiles(tiles: Map<number, Uint8Array>, layer = 'land'): Promise<TileRef[]> {
  const refs: TileRef[] = [];
  for (const [key, raw] of tiles) {
    const e = await encodeTile(raw);
    if (!e.hash) continue;
    server.blobs.set(e.hash, e.bytes!);
    refs.push({ layer, key, hash: e.hash });
  }
  return refs;
}

async function serverTiles(id: string, layer = 'land'): Promise<Map<number, Uint8Array>> {
  const out = new Map<number, Uint8Array>();
  for (const r of server.rows.get(id)!.document.raster.tiles) if (r.layer === layer) out.set(r.key, inflateTile(server.blobs.get(r.hash)!));
  return out;
}

const px = (tiles: Map<number, Uint8Array>, x: number, y: number) => tiles.get(tileKey(Math.floor(x / TS), Math.floor(y / TS)))?.[(y % TS) * TS + (x % TS)] ?? 0;

/** `mode` set = made the way S5 creation makes it (detailMapIo): detailed child tiles, and a base
 * of tiles = sha(final), parentTiles = sha(plain resample), items {}. */
async function setup(mode?: 'resample' | 'context'): Promise<Editor> {
  server.rows.clear();
  server.blobs.clear();
  const parentDoc = createDocument({ mode: 'atlas', width: PW, height: PW });
  const land = parentLand();
  server.rows.set('P', { id: 'P', name: 'Lowmarch', revision: 1, document: { ...parentDoc, raster: { ...parentDoc.raster, tiles: await storeTiles(land) } } });
  const layer = parentDoc.groups.flatMap((g) => g.layers).find((l) => l.id === 'land')!;
  const job = childResampleJob(parentDoc, layer, { rect: RECT }, CHILD, land) as ResampleJob;
  const plain = new Map(resampleTiles(job));
  let childTiles = plain;
  let parent: MapProjectDoc['parent'] = { projectId: 'P', rect: RECT };
  if (mode) {
    if (mode === 'resample') childTiles = detailChildTiles(plain, null, TS, { seed: detailSeedFor('P', RECT, CHILD), zoom: 2, mode }).land;
    const refs = await storeTiles(childTiles);
    const tiles = Object.fromEntries(refs.map((r) => [String(r.key), r.hash]));
    const parentTiles = mode === 'context' ? {} : Object.fromEntries((await storeTiles(plain)).map((r) => [String(r.key), r.hash]));
    parent = { ...parent, mode, sync: { revision: 1, tiles: { land: tiles }, parentTiles: mode === 'context' ? {} : { land: parentTiles }, items: {} } };
  }
  const childDoc: MapProjectDoc = { ...parentDoc, canvas: { ...parentDoc.canvas, width: CHILD.width, height: CHILD.height }, raster: { ...parentDoc.raster, tiles: await storeTiles(childTiles) }, parent };
  server.rows.set('C', { id: 'C', name: 'Saltmere Bay', revision: 1, document: childDoc });
  return Editor.open(
    { id: 'C', name: 'Saltmere Bay', revision: 1, document: childDoc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 1 << 26, diskCapBytes: 1 << 27, autosaveMs: 0 },
  );
}

/** Fill a child IMAGE-px box with `v` on the land layer (one undo step). */
async function paintChild(ed: Editor, x: number, y: number, w: number, h: number, v: number) {
  const ok = await ed.editRaster('land', 'paint', (s) => s.writeRegion(x / 2, y / 2, w / 2, h / 2, new Uint8Array((w / 2) * (h / 2)).fill(v)));
  expect(ok).toBe(true);
}

/** Fill a parent MASK-px box on the server, bumping its revision. */
async function paintParent(x0: number, y0: number, x1: number, y1: number, v: number) {
  const tiles = await serverTiles('P');
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const k = tileKey(Math.floor(x / TS), Math.floor(y / TS));
      let t = tiles.get(k);
      if (!t) tiles.set(k, (t = new Uint8Array(TS * TS)));
      t[(y % TS) * TS + (x % TS)] = v;
    }
  const row = server.rows.get('P')!;
  row.document = { ...row.document, raster: { ...row.document.raster, tiles: await storeTiles(tiles) } };
  row.revision++;
}

beforeEach(() => server.conflictOnce.clear());

describe('parentSyncIo', () => {
  it('first contact records a base and changes nothing', async () => {
    const ed = await setup();
    const out = await flowDown(ed);
    expect(out).toMatchObject({ established: true, changed: 0 });
    expect(ed.doc.parent!.sync!.revision).toBe(1);
    expect(Object.keys(ed.doc.parent!.sync!.tiles.land).length).toBeGreaterThan(0);
    expect(ed.history.snapshot().labels).toEqual([]);
    expect(await childHasEdits(ed)).toBe(false);
  });

  it('push up writes exactly the edited area into the parent, then the child is in sync', async () => {
    const ed = await setup();
    await flowDown(ed);
    // Child image (100..300, 100..200) = parent image (1074..1174, 1074..1124) = parent mask (537..587, 537..562): sea.
    await paintChild(ed, 100, 100, 200, 100, 255);
    expect(await childHasEdits(ed)).toBe(true);
    const plan = await planPushUp(ed);
    expect(plan.levels).toHaveLength(1);
    expect(plan.levels[0].changes.map((c) => [c.what, c.clash])).toEqual([['Land', false]]);
    const before = await serverTiles('P');
    const out = await applyPushUp(ed);
    expect(out.updated).toEqual(['Lowmarch']);
    expect(server.rows.get('P')!.revision).toBe(2);
    const after = await serverTiles('P');
    let changed = 0;
    for (let y = 0; y < 2048; y += 1)
      for (let x = 500; x < 1100; x++) {
        if (px(after, x, y) === px(before, x, y)) continue;
        changed++;
        expect(x >= 537 && x < 587 && y >= 537 && y < 562, `${x},${y}`).toBe(true);
      }
    expect(changed).toBe(50 * 25);
    expect(ed.doc.parent!.sync!.revision).toBe(2);
    expect(await childHasEdits(ed)).toBe(false);
    // The push itself is not an undo step on the child (only the paint is).
    expect(ed.history.snapshot().labels).toEqual(['paint']);
  });

  it('flow down brings the parent edit in as one undo step and keeps a tile both changed', async () => {
    const ed = await setup();
    await flowDown(ed);
    // Parent: a block under child tile (0,0); child + parent both under child tile (1,1).
    await paintParent(520, 520, 560, 560, 255);
    await paintParent(800, 800, 830, 830, 0);
    await paintChild(ed, 1100, 1100, 40, 40, 0);
    const out = await flowDown(ed);
    expect(out.changed).toBe(1);
    expect(out.kept).toBe(1);
    expect(ed.history.snapshot().labels).toEqual(['paint', 'Updated from Lowmarch']);
    const land = ed.raster.get('land')!;
    // Parent mask (530, 530) -> child image ((530.5/0.5 - 1024) * 2) ~ 74.
    expect(land.sample(78, 78)).toBe(255);
    // The kept tile still differs from its base: the next push will ask about it.
    expect(await childHasEdits(ed)).toBe(true);
    const plan = await planPushUp(ed);
    const clash = plan.levels[0].changes.find((c) => c.clash)!;
    expect(clash).toBeTruthy();
    expect(clash.preview?.size).toBe(96);
    // Keep the parent's: the child takes the parent's version back as one undo step.
    await applyPushUp(ed, { [clash.id]: 'parent' });
    expect(ed.history.snapshot().labels.at(-1)).toBe("Kept Lowmarch's version");
    expect(await childHasEdits(ed)).toBe(false);
  });

  it('goes up the whole chain: child -> parent -> grandparent, each with its own base', async () => {
    // P (4096²) becomes a 2x child of G (8192²) at (2048, 2048).
    const ed = await setup();
    const gDoc = createDocument({ mode: 'atlas', width: 8192, height: 8192 });
    server.rows.set('G', { id: 'G', name: 'Varn', revision: 5, document: gDoc });
    const p = server.rows.get('P')!;
    // P's land as G's resample would give it: G is empty, so P's own land counts as P's edit
    // since a base that says "empty" - exactly what a push must carry up.
    p.document = { ...p.document, parent: { projectId: 'G', rect: { x: 2048, y: 2048, width: 2048, height: 2048 }, sync: { revision: 5, tiles: { land: {} }, parentTiles: { land: {} }, items: {} } } };
    await flowDown(ed);
    await paintChild(ed, 100, 100, 200, 100, 255);
    const plan = await planPushUp(ed);
    expect(plan.chain.map((c) => c.name)).toEqual(['Lowmarch', 'Varn']);
    expect(plan.levels.map((l) => l.changes.filter((c) => !c.tooSmall).length > 0)).toEqual([true, true]);
    const out = await applyPushUp(ed);
    expect(out.updated).toEqual(['Lowmarch', 'Varn']);
    // Written top-down: P's base names G's new revision; the child's names P's.
    expect(server.rows.get('G')!.revision).toBe(6);
    expect(server.rows.get('P')!.document.parent!.sync!.revision).toBe(6);
    expect(ed.doc.parent!.sync!.revision).toBe(server.rows.get('P')!.revision);
    // Child (100..300, 100..200) -> P image (1074..1174, 1074..1124) -> G image (2585..2635, 2585..2610) -> G mask (1292.5..1317.5, ..).
    expect(px(await serverTiles('G'), 1300, 1295)).toBe(255);
  });

  it('a resample child made by S5 creation: its coast detail is never pushed, and comes back on flow-down', async () => {
    const ed = await setup('resample');
    const land = ed.raster.get('land')!;
    // The detail really is there (the child differs from the plain resample along the coast).
    expect(server.rows.get('C')!.document.parent!.sync!.tiles.land).not.toEqual(server.rows.get('C')!.document.parent!.sync!.parentTiles.land);
    expect(await childHasEdits(ed)).toBe(false);
    expect((await planPushUp(ed)).levels[0].changes.filter((c) => !c.tooSmall)).toEqual([]);
    // An edit at sea: exactly that goes up, the detailed coast in the same tile does not.
    await paintChild(ed, 100, 100, 200, 100, 255);
    const before = await serverTiles('P');
    await applyPushUp(ed);
    const after = await serverTiles('P');
    let changed = 0;
    for (let y = 512; y < 1024; y++) for (let x = 512; x < 1024; x++) if (px(after, x, y) !== px(before, x, y)) changed++;
    expect(changed).toBe(50 * 25);
    // The parent moves its coast: the child gets the new coast WITH its detail re-applied.
    await paintParent(800, 640, 1000, 700, 0);
    const out = await flowDown(ed);
    expect(out.changed).toBeGreaterThan(0);
    const plain = new Map(resampleTiles(childResampleJob(server.rows.get('P')!.document, server.rows.get('P')!.document.groups.flatMap((g) => g.layers).find((l) => l.id === 'land')!, { rect: RECT }, CHILD, await serverTiles('P')) as ResampleJob));
    const detailed = detailChildTiles(plain, null, TS, { seed: detailSeedFor('P', RECT, CHILD), zoom: 2, mode: 'resample' }).land;
    for (const k of [tileKey(1, 0), tileKey(1, 1)]) expect(land.getTileByKey(k)).toEqual(detailed.get(k));
    expect(await childHasEdits(ed)).toBe(false);
  });

  it('a From-context child syncs no rasters (nothing was resampled into it)', async () => {
    const ed = await setup('context');
    await paintParent(520, 520, 560, 560, 255);
    const before = ed.raster.get('land')!.checksum();
    const out = await flowDown(ed);
    expect(out.changed).toBe(0);
    expect(ed.raster.get('land')!.checksum()).toBe(before);
    await paintChild(ed, 100, 100, 200, 100, 255);
    expect(await childHasEdits(ed)).toBe(false);
  });

  it('a 409 on the parent re-reads it and retries once', async () => {
    const ed = await setup();
    await flowDown(ed);
    await paintChild(ed, 100, 100, 200, 100, 255);
    server.conflictOnce.add('P');
    const out = await applyPushUp(ed);
    expect(out.updated).toEqual(['Lowmarch']);
    expect(px(await serverTiles('P'), 550, 550)).toBe(255);
  });
});
