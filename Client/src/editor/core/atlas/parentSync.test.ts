import { describe, expect, it } from 'vitest';
import { tileKey } from '../../../engine/maskTiles';
import type { PathItem, RegionItem } from '../document/vector';
import { maskResampleSpec } from './detailRect';
import { resampleRows, resampleTiles } from './detailResample';
import { frameRows, makeGlobeFrame } from './geoFrame';
import {
  buildSyncBase,
  classifyTiles,
  establishBase,
  extentInParent,
  hashTiles,
  flowDownTiles,
  flowDownVectors,
  itemHash,
  linkGeom,
  mergeOpFor,
  pathDown,
  planRows,
  pushTile,
  pushVectors,
  regionDown,
  rowDestination,
  tileHash,
  toChild,
  toParent,
  type ParentOffer,
  type PushPlan,
  type StoreGeom,
  type Tiles,
} from './parentSync';

const TS = 128;
const S = 0.5;

function emptyGeom(w: number, h: number, ch: 1 | 4 = 1): StoreGeom {
  return { tileSize: TS, channels: ch, scale: S, maskWidth: Math.ceil(w * S), maskHeight: Math.ceil(h * S) };
}

function setPx(tiles: Tiles, g: StoreGeom, x: number, y: number, v: number): void {
  const tx = Math.floor(x / g.tileSize);
  const ty = Math.floor(y / g.tileSize);
  const k = tileKey(tx, ty);
  let t = tiles.get(k);
  if (!t) tiles.set(k, (t = new Uint8Array(g.tileSize * g.tileSize * g.channels)));
  t[((y - ty * g.tileSize) * g.tileSize + (x - tx * g.tileSize)) * g.channels] = v;
}

function getPx(tiles: Tiles, g: StoreGeom, x: number, y: number): number {
  const tx = Math.floor(x / g.tileSize);
  const ty = Math.floor(y / g.tileSize);
  const t = tiles.get(tileKey(tx, ty));
  return t ? t[((y - ty * g.tileSize) * g.tileSize + (x - tx * g.tileSize)) * g.channels] : 0;
}

const clone = (t: Tiles): Tiles => new Map([...t].map(([k, v]) => [k, v.slice()]));

// Parent 1024², child = the 256² crop at (256, 256) at 2x (512²).
/** What the parent gives: plain resample hashes + the final (detailed) tiles. */
const offer = (plain: Tiles, final: Tiles): ParentOffer => ({ plain: hashTiles(plain), final, finalHashes: hashTiles(final) });

const PARENT = { width: 1024, height: 1024 };
const CHILD = { width: 512, height: 512 };
const RECT = { x: 256, y: 256, width: 256, height: 256 };
const pg = emptyGeom(PARENT.width, PARENT.height);
const cg = emptyGeom(CHILD.width, CHILD.height);
const g = linkGeom({ rect: RECT }, CHILD, PARENT);

/** A parent with a disc of land in the crop. */
function parentDisc(): Tiles {
  const t: Tiles = new Map();
  for (let y = 0; y < pg.maskHeight; y++) for (let x = 0; x < pg.maskWidth; x++) if ((x - 200) ** 2 + (y - 200) ** 2 < 50 ** 2) setPx(t, pg, x, y, 255);
  return t;
}

function resample(parent: Tiles): Tiles {
  const spec = maskResampleSpec(RECT, CHILD, S);
  return new Map(resampleTiles({ source: { tileSize: TS, channels: 1, maskWidth: pg.maskWidth, maskHeight: pg.maskHeight, tiles: parent }, target: { src: spec.src, dstWidth: spec.dstWidth, dstHeight: spec.dstHeight } }));
}

describe('parentSync: tiles', () => {
  it('hashes: empty and all-zero tiles have no hash; equal bytes equal hashes', () => {
    expect(tileHash(null)).toBeNull();
    expect(tileHash(new Uint8Array(16))).toBeNull();
    const a = new Uint8Array(16);
    a[3] = 9;
    expect(tileHash(a)).toBe(tileHash(a.slice()));
    const b = a.slice();
    b[4] = 1;
    expect(tileHash(b)).not.toBe(tileHash(a));
  });

  it('a push of an edited child tile changes exactly the parent pixels under the edit', () => {
    const parent = parentDisc();
    const fresh = resample(parent);
    const child = clone(fresh);
    // Child mask block [20,40) x [30,50) - top-left child tile, sea in the parent.
    for (let y = 30; y < 50; y++) for (let x = 20; x < 40; x++) setPx(child, cg, x, y, 255);
    const before = clone(parent);
    const out = pushTile({ g, childGeom: cg, child, fresh, parentGeom: pg, parent, key: tileKey(0, 0), op: 'replace' });
    // Child mask px -> parent mask px: 128 + c / 2.
    const changed: Array<[number, number]> = [];
    for (let y = 0; y < pg.maskHeight; y++) for (let x = 0; x < pg.maskWidth; x++) if (getPx(parent, pg, x, y) !== getPx(before, pg, x, y)) changed.push([x, y]);
    expect(changed.length).toBe(10 * 10);
    for (const [x, y] of changed) {
      expect(x >= 138 && x < 148 && y >= 143 && y < 153, `${x},${y}`).toBe(true);
      expect(getPx(parent, pg, x, y)).toBe(255);
    }
    expect(out.written).toBe(100);
    expect(out.bbox).toEqual({ x: 276, y: 286, width: 20, height: 20 });
    expect(out.edited).toEqual({ x: 40, y: 60, width: 40, height: 40 });
    // The caller's tile objects were not mutated (copy on write).
    expect(before.get(tileKey(1, 1))).not.toBe(parent.get(tileKey(1, 1)));
  });

  it('a tile that matches the parent resample pushes nothing', () => {
    const parent = parentDisc();
    const fresh = resample(parent);
    const out = pushTile({ g, childGeom: cg, child: clone(fresh), fresh, parentGeom: pg, parent, key: tileKey(1, 1), op: 'replace' });
    expect(out.written).toBe(0);
    expect(out.edited).toBeNull();
  });

  it('merge: max for coverage masks, average for paint and heights', () => {
    expect(mergeOpFor('land')).toBe('max');
    expect(mergeOpFor('unexplored')).toBe('max');
    expect(mergeOpFor('elevation')).toBe('avg');
    expect(mergeOpFor('texturePaint')).toBe('avg');
    const parent: Tiles = new Map();
    for (let y = 140; y < 150; y++) for (let x = 140; x < 150; x++) setPx(parent, pg, x, y, 100);
    const fresh = resample(new Map());
    const child = clone(fresh);
    for (let y = 24; y < 44; y++) for (let x = 24; x < 44; x++) setPx(child, cg, x, y, 50);
    const p1 = clone(parent);
    pushTile({ g, childGeom: cg, child, fresh, parentGeom: pg, parent: p1, key: 0, op: 'max' });
    expect(getPx(p1, pg, 141, 141)).toBe(100);
    const p2 = clone(parent);
    pushTile({ g, childGeom: cg, child, fresh, parentGeom: pg, parent: p2, key: 0, op: 'avg' });
    expect(getPx(p2, pg, 141, 141)).toBe(75);
    const p3 = clone(parent);
    pushTile({ g, childGeom: cg, child, fresh, parentGeom: pg, parent: p3, key: 0, op: 'replace' });
    expect(getPx(p3, pg, 141, 141)).toBe(50);
  });

  it('flow down replaces tiles only the parent changed and keeps tiles both changed (clash)', () => {
    const parent = parentDisc();
    const fresh0 = resample(parent);
    const child = clone(fresh0);
    const base = establishBase(hashTiles(child), hashTiles(fresh0));
    // Nothing changed: nothing to do.
    expect(flowDownTiles(hashTiles(child), offer(fresh0, fresh0), base).replace).toEqual([]);
    // Parent edits under child tile (0,0) and (1,0); the child edits (1,0) too.
    for (let y = 130; y < 140; y++) for (let x = 130; x < 140; x++) setPx(parent, pg, x, y, 200);
    for (let y = 130; y < 140; y++) for (let x = 200; x < 210; x++) setPx(parent, pg, x, y, 200);
    for (let y = 10; y < 20; y++) for (let x = 150; x < 160; x++) setPx(child, cg, x, y, 99);
    const fresh1 = resample(parent);
    const states = classifyTiles(hashTiles(child), hashTiles(fresh1), base);
    const st = (k: number) => states.find((s) => s.key === k)!;
    expect(st(tileKey(0, 0))).toMatchObject({ parentChanged: true, childChanged: false });
    expect(st(tileKey(1, 0))).toMatchObject({ parentChanged: true, childChanged: true });
    expect(st(tileKey(0, 1))).toMatchObject({ parentChanged: false, childChanged: false });
    const down = flowDownTiles(hashTiles(child), offer(fresh1, fresh1), base);
    expect(down.replace.map(([k]) => k)).toEqual([tileKey(0, 0)]);
    expect(tileHash(down.replace[0][1])).toBe(tileHash(fresh1.get(tileKey(0, 0))));
    expect(down.kept).toEqual([tileKey(1, 0)]);
    // The kept tile's base is untouched (the next push-up sees the clash); the replaced one moved.
    expect(down.tiles[String(tileKey(1, 0))]).toBe(base.tiles[String(tileKey(1, 0))]);
    expect(down.parentTiles[String(tileKey(0, 0))]).toBe(tileHash(fresh1.get(tileKey(0, 0))));
  });

  it('buildSyncBase records both sides per store', () => {
    const fresh = resample(parentDisc());
    const b = buildSyncBase(7, [{ rasterId: 'land', live: hashTiles(fresh), plain: hashTiles(fresh) }], { p1: 'x' }, '2026-12-02T00:00:00.000Z');
    expect(b.revision).toBe(7);
    expect(b.tiles.land).toEqual(b.parentTiles.land);
    expect(Object.keys(b.tiles.land).length).toBeGreaterThan(0);
    expect(b.items).toEqual({ p1: 'x' });
  });

  it('with child detail: parentChanged reads the PLAIN resample, flow-down puts the DETAILED tile, pushes ignore the detail', () => {
    const parent = parentDisc();
    const plain0 = resample(parent);
    // "Detail": every coast px (0 < v < 255) nudged - the stand-in for childDetail.detailLandTile.
    const detail = (t: Tiles): Tiles => new Map([...t].map(([k, v]) => [k, v.map((b) => (b > 0 && b < 255 ? Math.min(254, b + 7) : b))]));
    const final0 = detail(plain0);
    const child = clone(final0);
    const base = establishBase(hashTiles(child), hashTiles(plain0));
    // Unchanged parent: nothing to do, though child != plain everywhere along the coast.
    expect(flowDownTiles(hashTiles(child), offer(plain0, final0), base).replace).toEqual([]);
    // A push of the unedited child writes nothing (measured against the detailed offer).
    const p = clone(parent);
    expect(pushTile({ g, childGeom: cg, child, fresh: final0, parentGeom: pg, parent: p, key: tileKey(1, 1), op: 'replace' }).written).toBe(0);
    // Parent edit -> the child gets the detailed version; base: tiles = final, parentTiles = plain.
    for (let y = 130; y < 140; y++) for (let x = 130; x < 140; x++) setPx(parent, pg, x, y, 200);
    const plain1 = resample(parent);
    const final1 = detail(plain1);
    const down = flowDownTiles(hashTiles(child), offer(plain1, final1), base);
    expect(down.replace.map(([k]) => k)).toEqual([tileKey(0, 0)]);
    expect(down.replace[0][1]).toBe(final1.get(tileKey(0, 0)));
    expect(down.tiles[String(tileKey(0, 0))]).toBe(tileHash(final1.get(tileKey(0, 0))));
    expect(down.parentTiles[String(tileKey(0, 0))]).toBe(tileHash(plain1.get(tileKey(0, 0))));
  });
});

describe('parentSync: framed (globe) children', () => {
  const P = { width: 2048, height: 1024, projection: 'equirect' as const };
  // Centred just west of the date line, so the box wraps.
  const frame = makeGlobeFrame(P, { x: 2040, y: 300 }, 1200, 1200, CHILD);
  const fg = linkGeom({ rect: { x: 0, y: 0, width: 1, height: 1 }, frame }, CHILD, P);
  const fpg = emptyGeom(P.width, P.height);

  it('child -> parent -> child round trips', () => {
    for (const [u, v] of [[0, 0], [256, 256], [511, 17], [100, 480]]) {
      const p = toParent(fg, u, v);
      const c = toChild(fg, p.x, p.y);
      expect(c.x).toBeCloseTo(u, 6);
      expect(c.y).toBeCloseTo(v, 6);
    }
  });

  it('pushes an edit back to the parent px under it, across the date line', () => {
    const rows = frameRows(frame, S, S, cg.maskHeight);
    const parent: Tiles = new Map();
    const fresh = new Map(resampleRows({ source: { tileSize: TS, channels: 1, maskWidth: fpg.maskWidth, maskHeight: fpg.maskHeight, tiles: parent }, dstWidth: cg.maskWidth, dstHeight: cg.maskHeight, rows, wrapX: true }));
    const child = clone(fresh);
    // A block straddling the child's centre column (the date line is near it).
    for (let y = 90; y < 130; y++) for (let x = 80; x < 176; x++) setPx(child, cg, x, y, 255);
    let written = 0;
    const owned = new Set<number>();
    for (const key of [tileKey(0, 0), tileKey(1, 0)]) written += pushTile({ g: fg, childGeom: cg, child, fresh, parentGeom: fpg, parent, owned, key, op: 'replace' }).written;
    expect(written).toBeGreaterThan(30);
    const hits: Array<[number, number]> = [];
    for (const [k, t] of parent) {
      const tx = k % 65536;
      const ty = Math.floor(k / 65536);
      for (let i = 0; i < TS * TS; i++) if (t[i]) hits.push([tx * TS + (i % TS), ty * TS + Math.floor(i / TS)]);
    }
    expect(hits.length).toBe(written);
    // Some written px wrapped to the far (east) edge's opposite side.
    expect(hits.some(([x]) => x < 20)).toBe(true);
    expect(hits.some(([x]) => x > fpg.maskWidth - 20)).toBe(true);
    // Every written parent px's centre maps back inside the edit (+ one footprint).
    for (const [x, y] of hits) {
      const c = toChild(fg, (x + 0.5) / S, (y + 0.5) / S);
      expect(c.x * S).toBeGreaterThan(80 - 6);
      expect(c.x * S).toBeLessThan(176 + 6);
      expect(c.y * S).toBeGreaterThan(90 - 6);
      expect(c.y * S).toBeLessThan(130 + 6);
    }
  });
});

describe('parentSync: vectors', () => {
  const path: PathItem = { id: 'p1', layer: 'paths', points: [300, 300, 400, 380, 450, 300], style: 'wd:dashed' as PathItem['style'], colour: '#553311', width: 3 };
  const region: RegionItem = { id: 'r1', layer: 'regions', points: [280, 280, 480, 280, 480, 480, 280, 480], name: 'Varn', colour: '#aa3344', borderWidth: 2, borderStyle: 'solid' as RegionItem['borderStyle'], innerOpacity: 0.3, detailProjectId: 'child-x' };

  it('item hashes ignore float noise and the territory detail link', () => {
    const d = pathDown(path, g);
    expect(itemHash({ ...d, points: d.points.map((v) => v + 1e-9) })).toBe(itemHash(d));
    expect(itemHash(regionDown(region, g))).toBe(itemHash({ ...regionDown(region, g), detailProjectId: 'other' }));
  });

  it('flow down: a parent-only change replaces the child copy; a both-sides change keeps the child', () => {
    const childPath = pathDown(path, g);
    const childRegion = regionDown(region, g);
    expect(childRegion.detailProjectId).toBeUndefined();
    const base = { p1: itemHash(childPath), r1: itemHash(childRegion) };
    const moved: PathItem = { ...path, points: [300, 300, 410, 390, 450, 300] };
    const renamed: RegionItem = { ...region, name: 'Varn Reach' };
    const childEdited: RegionItem = { ...childRegion, colour: '#000000' };
    const down = flowDownVectors({ paths: [moved], regions: [renamed] }, { paths: [childPath], regions: [childEdited] }, g, base);
    expect(down.paths.put.map((p) => p.id)).toEqual(['p1']);
    expect(down.paths.put[0].points[2]).toBeCloseTo((410 - 256) * 2);
    expect(down.regions.put).toEqual([]);
    expect(down.kept).toEqual(['r1']);
    expect(down.items.p1).toBe(itemHash(pathDown(moved, g)));
    expect(down.items.r1).toBe(base.r1);
  });

  it('flow down: parent deletions and additions', () => {
    const childPath = pathDown(path, g);
    const fresh: PathItem = { ...path, id: 'p2', points: [260, 260, 300, 290] };
    const far: PathItem = { ...path, id: 'p3', points: [10, 10, 30, 30] };
    const down = flowDownVectors({ paths: [fresh, far], regions: [] }, { paths: [childPath], regions: [] }, g, { p1: itemHash(childPath) });
    expect(down.paths.remove).toEqual(['p1']);
    expect(down.paths.put.map((p) => p.id)).toEqual(['p2']);
    expect(down.items.p1).toBeUndefined();
  });

  it('push up: a child edit maps back to parent px; a parent edit too is a clash; tiny new items stay', () => {
    const childPath = pathDown(path, g);
    const base = { p1: itemHash(childPath) };
    const edited: PathItem = { ...childPath, points: childPath.points.map((v, i) => (i === 2 ? v + 40 : v)) };
    const tiny: PathItem = { ...childPath, id: 'p9', points: [10, 10, 11, 10.5] };
    const big: PathItem = { ...childPath, id: 'p10', points: [10, 10, 200, 10] };
    const layers = new Set(['paths', 'regions']);
    const changes = pushVectors({ paths: [edited, tiny, big], regions: [] }, { paths: [path], regions: [] }, g, base, layers);
    const c1 = changes.find((c) => c.itemId === 'p1')!;
    expect(c1.clash).toBe(false);
    expect((c1.item as PathItem).points[2]).toBeCloseTo(400 + 20);
    expect((c1.item as PathItem).width).toBeCloseTo(3);
    expect(changes.find((c) => c.itemId === 'p9')!.tooSmall).toBe(true);
    expect(changes.find((c) => c.itemId === 'p10')).toMatchObject({ isNew: true, tooSmall: false });
    const parentMoved: PathItem = { ...path, colour: '#ffffff' };
    const clash = pushVectors({ paths: [edited], regions: [] }, { paths: [parentMoved], regions: [] }, g, base, layers);
    expect(clash[0].clash).toBe(true);
    // Deleted on the child -> removed upstream.
    const del = pushVectors({ paths: [], regions: [] }, { paths: [path], regions: [] }, g, base, layers);
    expect(del).toMatchObject([{ itemId: 'p1', op: 'remove', clash: false }]);
  });

  it('footprint size: a few child px are under a parent px', () => {
    expect(extentInParent(g, { x: 0, y: 0, width: 1, height: 1 })).toBeCloseTo(0.5);
    expect(extentInParent(g, { x: 0, y: 0, width: 40, height: 10 })).toBeCloseTo(20);
  });
});

describe('parentSync: plan rows', () => {
  it('groups changes per kind across the chain, and lists clashes on their own', () => {
    const plan: PushPlan = {
      child: { projectId: 'c', name: 'Saltmere Bay' },
      chain: [
        { projectId: 'a', name: 'Lowmarch' },
        { projectId: 'b', name: 'Varn' },
        { projectId: 'w', name: 'Aerth' },
      ],
      levels: [
        { level: 1, projectId: 'a', name: 'Lowmarch', changes: [
          { id: 'r:land:0', level: 1, kind: 'raster', what: 'Land', clash: false, tooSmall: false, mergeable: true },
          { id: 'v:paths:p1', level: 1, kind: 'vector', what: 'New path', clash: false, tooSmall: false, mergeable: false },
          { id: 'r:land:1', level: 1, kind: 'raster', what: 'Land', clash: true, tooSmall: false, mergeable: true },
        ] },
        { level: 2, projectId: 'b', name: 'Varn', changes: [
          { id: 'L2:r:land:0', level: 2, kind: 'raster', what: 'Land', clash: false, tooSmall: false, mergeable: true },
          { id: 'L2:v:paths:p1', level: 2, kind: 'vector', what: 'New path', clash: false, tooSmall: true, mergeable: false },
        ] },
        { level: 3, projectId: 'w', name: 'Aerth', changes: [{ id: 'L3:r:land:0', level: 3, kind: 'raster', what: 'Land', clash: false, tooSmall: false, mergeable: true }] },
      ],
    };
    const rows = planRows(plan);
    expect(rows.map((r) => r.what)).toEqual(['Land', 'New path', 'Land']);
    expect(rowDestination(rows[0])).toBe('Goes into Lowmarch, Varn and Aerth');
    expect(rowDestination(rows[1])).toBe('Goes into Lowmarch only (too small for Varn)');
    expect(rows[2].clash?.id).toBe('r:land:1');
  });
});
