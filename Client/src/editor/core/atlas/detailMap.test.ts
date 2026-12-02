import { describe, expect, it } from 'vitest';
import { tileKey } from '../../../engine/maskTiles';
import { createDocument } from '../document/createDocument';
import { migrate } from '../document/migrate';
import type { MapProjectDoc } from '../document/types';
import { buildDetailDocument, PARENT_TRACE_LAYER_NAME, repullTargets, reprojectTrace, resampledRasterIds, resampleJobFor, withTrace } from './detailMap';
import { frameBounds, frameParentToChild, makeGlobeFrame } from './geoFrame';
import { childCanvasSize, maskResampleSpec } from './detailRect';
import { hashBytes, resampleTiles, type ResampleSource } from './detailResample';

const TS = 512;

/** A deterministic integer pattern: a soft disc plus a ramp, in one 512² R8 tile. */
function patternTile(seed: number): Uint8Array {
  const t = new Uint8Array(TS * TS);
  for (let y = 0; y < TS; y++)
    for (let x = 0; x < TS; x++) {
      const dx = x - 256;
      const dy = y - 256;
      const d = Math.sqrt(dx * dx + dy * dy);
      t[y * TS + x] = Math.max(0, Math.min(255, Math.round(255 - d) ^ ((x * 7 + y * 13 + seed) & 15)));
    }
  return t;
}

function source(tiles: Array<[number, Uint8Array]>, maskWidth = 1024, maskHeight = 512, channels: 1 | 4 = 1): ResampleSource {
  return { tileSize: TS, channels, maskWidth, maskHeight, tiles: new Map(tiles) };
}

describe('detail-map resampling', () => {
  it('identity crop at 1x reproduces the source exactly', () => {
    const t = patternTile(3);
    const out = resampleTiles({ source: source([[tileKey(0, 0), t]]), target: { src: { x: 0, y: 0, width: 512, height: 512 }, dstWidth: 512, dstHeight: 512 } });
    expect(out).toHaveLength(1);
    expect(out[0][0]).toBe(tileKey(0, 0));
    expect(hashBytes(out[0][1])).toBe(hashBytes(t));
  });

  it('upsampling is smooth (bilinear) and stays within the neighbours', () => {
    const t = new Uint8Array(TS * TS);
    for (let y = 0; y < 30; y++) for (let x = 11; x < 30; x++) t[y * TS + x] = 200;
    const out = resampleTiles({ source: source([[0, t]]), target: { src: { x: 10, y: 10, width: 2, height: 1 }, dstWidth: 8, dstHeight: 4 } });
    const tile = out[0][1];
    const row = Array.from(tile.subarray(TS, TS + 8));
    // Monotone ramp from 0 towards 200 and clamped at the edges.
    for (let i = 1; i < row.length; i++) expect(row[i]).toBeGreaterThanOrEqual(row[i - 1]);
    expect(row[0]).toBe(0);
    expect(row[7]).toBe(200);
    expect(row.some((v) => v > 0 && v < 200)).toBe(true);
  });

  it('golden: a 4x crop across a tile seam (byte-identical everywhere)', () => {
    const src = source([
      [tileKey(0, 0), patternTile(1)],
      [tileKey(1, 0), patternTile(2)],
    ]);
    const out = resampleTiles({ source: src, target: { src: { x: 384, y: 128, width: 256, height: 256 }, dstWidth: 1024, dstHeight: 1024 } });
    expect(out.map(([k]) => k)).toEqual([tileKey(0, 0), tileKey(1, 0), tileKey(0, 1), tileKey(1, 1)]);
    let h = 0x811c9dc5;
    for (const [, t] of out) h = hashBytes(t, h);
    expect(h).toBe(GOLDEN);
  });

  it('empty source areas give no tiles; RGBA keeps 4 channels', () => {
    expect(resampleTiles({ source: source([]), target: { src: { x: 0, y: 0, width: 100, height: 100 }, dstWidth: 400, dstHeight: 400 } })).toEqual([]);
    const rgba = new Uint8Array(TS * TS * 4);
    for (let i = 0; i < rgba.length; i += 4) rgba.set([100, 50, 25, 200], i);
    const out = resampleTiles({ source: source([[0, rgba]], 512, 512, 4), target: { src: { x: 0, y: 0, width: 64, height: 64 }, dstWidth: 256, dstHeight: 256 } });
    expect(out[0][1].length).toBe(TS * TS * 4);
    expect(Array.from(out[0][1].subarray(0, 4))).toEqual([100, 50, 25, 200]);
  });
});

// Pinned once; changing the resampler changes every detail map made from now on - do it on purpose.
const GOLDEN = 1770701459;

function parentDoc(): MapProjectDoc {
  const d = createDocument({ mode: 'atlas', width: 4096, height: 2048 });
  d.groups.find((g) => g.id === 'paths')!.layers.push({ id: 'paths_a', kind: 'paths', name: 'Roads', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: false, params: {} });
  d.groups.find((g) => g.id === 'regions')!.layers.push({ id: 'regions_a', kind: 'regions', name: 'Realms', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: false, params: {} });
  d.groups.find((g) => g.id === 'overlay')!.layers.push({ id: 'pins_a', kind: 'pins', name: 'Cities', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: true, params: { glyph: 'city' } });
  d.groups.find((g) => g.id === 'objects')!.layers.push({ id: 'stamps_a', kind: 'stamps', name: 'Forest', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: false, params: {} });
  d.paths = [
    { id: 'p_in', layer: 'paths_a', points: [1100, 600, 1500, 700], style: 'wd:dashed', colour: '#553311', width: 4 } as unknown as MapProjectDoc['paths'][number],
    { id: 'p_out', layer: 'paths_a', points: [10, 10, 50, 50], style: 'wd:dashed', colour: '#553311', width: 4 } as unknown as MapProjectDoc['paths'][number],
  ];
  d.regions = [{ id: 'r1', layer: 'regions_a', points: [900, 400, 1300, 400, 1300, 800], colour: '#aa0000', borderWidth: 10, borderStyle: 'solid', innerOpacity: 0.25, factionId: '11111111-1111-4111-8111-111111111111', detailProjectId: '22222222-2222-4222-8222-222222222222' }];
  d.pins = [{ id: 'n1', layer: 'pins_a', x: 1200, y: 600 }];
  d.objects = { stamps_a: [{ id: 'o1', asset: 'x', x: 1200, y: 600 } as never] };
  d.labels = [{ id: 'l1' } as never];
  d.themeId = 'paper';
  d.themeOverrides = { waterStain: 0.3 };
  return d;
}

describe('detail-map document', () => {
  const rect = { x: 1000, y: 500, width: 1000, height: 500 };
  const P = '33333333-3333-4333-8333-333333333333';

  it('copies layers (same ids), touching paths / territories scaled, pin groups not pins, no stamps / labels', () => {
    const parent = parentDoc();
    const plan = buildDetailDocument(parent, P, rect, '8k');
    const doc = plan.doc;
    expect(plan.child).toEqual(childCanvasSize(rect, '8k'));
    expect(doc.canvas.width).toBe(8192);
    expect(doc.parent).toEqual({ projectId: P, rect });
    const ids = (d: MapProjectDoc) => d.groups.flatMap((g) => g.layers.map((l) => l.id));
    for (const id of ids(parent)) expect(ids(doc)).toContain(id);
    const trace = doc.groups.flatMap((g) => g.layers).find((l) => l.name === PARENT_TRACE_LAYER_NAME)!;
    expect(trace.kind).toBe('overlays');
    expect(doc.groups.flatMap((g) => g.layers).find((l) => l.id === 'pins_a')!.gmOnly).toBe(true);
    expect(doc.pins).toEqual([]);
    expect(doc.objects).toEqual({});
    expect(doc.labels).toEqual([]);
    expect(doc.paths.map((p) => p.id)).toEqual(['p_in']);
    expect(doc.paths[0].points).toEqual([819.2, 819.2, 4096, 1638.4]);
    expect(doc.paths[0].width).toBeCloseTo(4 * 8.192, 9);
    expect(doc.regions[0].factionId).toBe('11111111-1111-4111-8111-111111111111');
    expect('detailProjectId' in doc.regions[0]).toBe(false);
    expect(doc.regions[0].borderWidth).toBeCloseTo(81.92, 9);
    expect(doc.themeId).toBe('paper');
    expect(doc.themeOverrides).toEqual({ waterStain: 0.3 });
    expect(doc.canvas.units.perPixel).toBeCloseTo(0.5 / 8.192, 12);
    // Survives migrate (what the editor runs on open).
    const m = migrate(JSON.parse(JSON.stringify(withTrace(plan, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 2048, 1024))));
    expect(m.parent).toEqual({ projectId: P, rect });
    expect(m.overlays).toHaveLength(1);
    expect(m.overlays[0]).toMatchObject({ kind: 'trace', layer: trace.id, cx: 4096, cy: 2048, scale: 4, locked: true });
    // Parent untouched.
    expect(parent.pins).toHaveLength(1);
  });

  it('a detail map of a globe (equirect) map is flat (Plan/10 GLB3)', () => {
    const globe = migrate(createDocument({ mode: 'atlas', width: 8192, height: 4096, projection: 'equirect' }));
    expect(globe.canvas.projection).toBe('equirect');
    const child = buildDetailDocument(globe, P, { x: 1000, y: 1000, width: 1024, height: 512 }, '2x').doc;
    expect(child.canvas.projection).toBeUndefined();
  });

  it('resampled raster ids and jobs follow each layer\'s store format', () => {
    const parent = parentDoc();
    const colour = parent.groups.find((g) => g.id === 'terrain')!.layers.find((l) => l.kind === 'colourPaint')!;
    const rids = resampledRasterIds(parent, ['land', 'freshwater', colour.id, 'stamps_a', 'gone']);
    expect(rids.map((r) => r.rasterId)).toEqual(['land', 'freshwater', colour.id]);
    const child = childCanvasSize(rect, '8k');
    const land = resampleJobFor(parent, rids[0].layer, rect, child, new Map());
    expect(land.source).toMatchObject({ channels: 1, maskWidth: 2048, maskHeight: 1024 });
    expect(land.target).toEqual({ src: maskResampleSpec(rect, child, 0.5).src, dstWidth: 4096, dstHeight: 2048 });
    const paint = resampleJobFor(parent, rids[2].layer, rect, child, new Map());
    expect(paint.source).toMatchObject({ channels: 4, maskWidth: 1024, maskHeight: 512 });
    expect(paint.target.dstWidth).toBe(2048);
  });

  it('re-pull targets: shared resampled layers only; a child-made layer is left alone', () => {
    const parent = parentDoc();
    const child = buildDetailDocument(parent, P, rect, '2x').doc;
    child.groups.find((g) => g.id === 'terrain')!.layers.push({ id: 'colourPaint_own', kind: 'colourPaint', name: 'Mine', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: false, params: { format: 'rgba', target: 'land' } });
    const t = repullTargets(parent, child, ['land'], ['land', 'freshwater', 'colourPaint_own']);
    expect(t.map((x) => x.rasterId).sort()).toEqual(['freshwater', 'land']);
  });
});

describe('reprojected detail maps (Plan 12 S5)', () => {
  const P = '33333333-3333-4333-8333-333333333333';

  function globeParent(): MapProjectDoc {
    const d = migrate(createDocument({ mode: 'atlas', width: 8192, height: 4096, projection: 'equirect' }));
    d.groups.find((g) => g.id === 'paths')!.layers.push({ id: 'paths_a', kind: 'paths', name: 'Roads', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: false, params: {} });
    d.groups.find((g) => g.id === 'overlay')!.layers.push({ id: 'labels_a', kind: 'labels', name: 'Names', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: false, params: {} });
    d.paths = [{ id: 'p1', layer: 'paths_a', points: [4500, 1300, 4600, 1320], style: 'wd:dashed', colour: '#553311', width: 4 } as unknown as MapProjectDoc['paths'][number]];
    d.labels = [
      { id: 'lf', layer: 'labels_a', text: 'Silverrun', x: 4550, y: 1310, font: 'IM Fell DW Pica', size: 30, colour: '#000000', featureId: 'wg1.1' },
      { id: 'lp', layer: 'labels_a', text: 'Plain', x: 4550, y: 1310, font: 'IM Fell DW Pica', size: 30, colour: '#000000' },
      { id: 'lfar', layer: 'labels_a', text: 'Far sea', x: 100, y: 100, font: 'IM Fell DW Pica', size: 30, colour: '#000000', featureId: 'sea1' },
    ];
    d.rivers = [{ id: 'wg1.1', points: [4480, 1250, 4560, 1310, 4640, 1380], width: 6, roughness: 0.4, meander: 10, fadeIn: true, taper: true, seed: 5 }];
    d.featureNames = { 'wg1.1': { kind: 'river', name: 'Silverrun', at: '2026-12-01T00:00:00.000Z' }, sea1: { kind: 'sea', name: 'Far sea', at: '2026-12-01T00:00:00.000Z' } };
    return d;
  }

  it('a framed child is true km, flat, mapped through the frame, and keeps feature names', () => {
    const parent = globeParent();
    const frame = makeGlobeFrame(parent.canvas, { x: 4550, y: 1310 }, 1000, 500, { width: 8192, height: 4096 });
    const plan = buildDetailDocument(parent, P, { x: 0, y: 0, width: 1, height: 1 }, '8k', { frame, mode: 'refine', kind: 'kingdom' });
    const doc = plan.doc;
    expect(plan.child).toEqual({ width: 8192, height: 4096 });
    expect(doc.canvas.projection).toBeUndefined();
    expect(doc.canvas.units).toEqual({ name: 'km', perPixel: frame.kmPerPx });
    expect(doc.parent).toMatchObject({ projectId: P, rect: frameBounds(frame), mode: 'refine', kind: 'kingdom' });
    expect(doc.parent!.frame).toEqual(frame);
    const p = frameParentToChild(frame, 4500, 1300);
    expect(doc.paths[0].points[0]).toBeCloseTo(p.x, 6);
    expect(doc.paths[0].points[1]).toBeCloseTo(p.y, 6);
    // The centre lands in the middle.
    const c = frameParentToChild(frame, 4550, 1310);
    expect(c.x).toBeCloseTo(4096, 0);
    expect(doc.labels.map((l) => l.id)).toEqual(['lf']);
    expect(doc.labels[0].size).toBeLessThanOrEqual(8192 / 12);
    expect(doc.labels[0].size).toBeGreaterThanOrEqual(8192 / 200);
    expect(Object.keys(doc.featureNames ?? {})).toEqual(['wg1.1']);
    // Refine: the river comes along as a record with the same id.
    expect(doc.rivers?.map((r) => r.id)).toEqual(['wg1.1']);
    expect(migrate(JSON.parse(JSON.stringify(doc))).parent!.frame).toEqual(frame);
  });

  it('context mode copies no paths, territories or rivers', () => {
    const parent = globeParent();
    const frame = makeGlobeFrame(parent.canvas, { x: 4550, y: 1310 }, 4, 2, { width: 8192, height: 4096 });
    const doc = buildDetailDocument(parent, P, { x: 0, y: 0, width: 1, height: 1 }, '8k', { frame, mode: 'context', kind: 'city' }).doc;
    expect(doc.paths).toEqual([]);
    expect(doc.regions).toEqual([]);
    expect(doc.rivers).toBeUndefined();
    expect(doc.parent!.mode).toBe('context');
  });

  it('reprojectTrace maps the frame centre to the image centre', () => {
    const parent = globeParent();
    const frame = makeGlobeFrame(parent.canvas, { x: 4550, y: 1310 }, 1000, 500, { width: 8192, height: 4096 });
    const rect = frameBounds(frame);
    const f = 1;
    const w = rect.width;
    const h = rect.height;
    // A picture whose red = parent x - rect.x (mod 256), green = parent y - rect.y.
    const src = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) src.set([x & 255, y & 255, 0, 255], (y * w + x) * 4);
    const out = reprojectTrace(src, w, h, rect, f, frame, 512);
    expect(out.width).toBe(512);
    expect(out.height).toBe(256);
    const o = (128 * 512 + 256) * 4;
    expect(Math.abs(out.data[o] - ((4550 - rect.x) & 255))).toBeLessThanOrEqual(2);
    expect(Math.abs(out.data[o + 1] - ((1310 - rect.y) & 255))).toBeLessThanOrEqual(2);
  });

  it('an unframed child records mode / kind only when given', () => {
    const plain = buildDetailDocument(parentDoc(), P, { x: 1000, y: 500, width: 1000, height: 500 }, '2x', { mode: 'resample', kind: 'province' }).doc;
    expect(plain.parent).toEqual({ projectId: P, rect: { x: 1000, y: 500, width: 1000, height: 500 }, mode: 'resample', kind: 'province' });
  });
});
