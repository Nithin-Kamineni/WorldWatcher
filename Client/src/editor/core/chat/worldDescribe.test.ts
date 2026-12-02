import { describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { createAutomationRegistry, type AutomationHost } from '../automation';
import { SparseMaskTiles } from '../../../engine/maskTiles';
import type { RegionItem } from '../document/vector';
import { describeWorld, landmasses, polygonArea, round3, sampleMaskGrid, type MaskGrid, type MaskSource } from './worldDescribe';

/** A fake R8 mask, one 64² tile per 64 mask px, scale 1 (mask px = image px). */
function fakeMask(w: number, h: number, land: (x: number, y: number) => boolean): MaskSource {
  const ts = 64;
  const tiles = new Map<string, Uint8Array>();
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!land(x, y)) continue;
      const k = `${Math.floor(x / ts)},${Math.floor(y / ts)}`;
      let t = tiles.get(k);
      if (!t) tiles.set(k, (t = new Uint8Array(ts * ts)));
      t[(y % ts) * ts + (x % ts)] = 255;
    }
  return { tileSize: ts, scale: 1, maskWidth: w, maskHeight: h, getTile: (tx, ty) => tiles.get(`${tx},${ty}`) };
}

const disc = (cx: number, cy: number, r: number) => (x: number, y: number) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;

describe('world.describe core', () => {
  it('samples a mask on a coarse grid, never finer than the mask', () => {
    const src = fakeMask(256, 128, disc(64, 64, 30));
    const g = sampleMaskGrid(src, 256, 128, 64);
    expect([g.w, g.h, g.cell]).toEqual([64, 32, 4]);
    expect(g.data[16 * 64 + 16]).toBe(255); // the disc's centre
    expect(g.data[0]).toBe(0);
    expect(sampleMaskGrid(src, 256, 128, 4096).cell).toBe(1);
    const sub = sampleMaskGrid(src, 256, 128, 32, { x: 32, y: 32, width: 64, height: 64 });
    expect([sub.ox, sub.oy, sub.w, sub.h]).toEqual([32, 32, 32, 32]);
  });

  it('finds landmasses, largest first, with ids, areas and boxes', () => {
    const src = fakeMask(512, 256, (x, y) => disc(120, 128, 80)(x, y) || disc(380, 100, 40)(x, y) || disc(470, 220, 6)(x, y));
    const g = sampleMaskGrid(src, 512, 256, 256);
    const r = landmasses(g, 2, { max: 2 });
    expect(r.list.map((l) => l.id)).toEqual(['L1', 'L2']);
    expect(r.list[0].centre.x).toBeGreaterThan(100);
    expect(r.list[0].centre.x).toBeLessThan(140);
    expect(r.list[0].area).toBeGreaterThan(r.list[1].area);
    // ~pi*80² image px² * 2² units per px² = ~80k units²
    expect(r.list[0].area).toBeGreaterThan(70000);
    expect(r.list[0].area).toBeLessThan(90000);
    expect(r.list[1].bbox.x).toBeGreaterThanOrEqual(336);
    expect(r.smaller).toEqual({ count: 1, area: expect.any(Number) });
  });

  it('joins land across the seam on a globe', () => {
    const src = fakeMask(256, 128, (x, y) => y > 40 && y < 80 && (x < 20 || x > 236));
    const g = sampleMaskGrid(src, 256, 128, 128);
    expect(landmasses(g, 1).list.length).toBe(2);
    const wrapped = landmasses(g, 1, { wrapX: true });
    expect(wrapped.list.length).toBe(1);
    expect(wrapped.list[0].wraps).toBe(true);
  });

  it('describes territories, pins and labels, filters by area and stays under budget', () => {
    const grid: MaskGrid = sampleMaskGrid(fakeMask(1000, 500, disc(500, 250, 200)), 1000, 500, 250);
    const region: RegionItem = { id: 'r1', layer: 'regions', points: [400, 200, 600, 200, 600, 300, 400, 300], name: 'Varn', colour: '#f00', borderWidth: 2, borderStyle: 'solid' as RegionItem['borderStyle'], innerOpacity: 0.3 };
    const labels = Array.from({ length: 300 }, (_, i) => ({ id: `l${i}`, layer: 'labels', text: `Place number ${i}`, x: (i * 37) % 1000, y: (i * 53) % 500 })) as never[];
    const out = describeWorld({
      canvas: { width: 1000, height: 500, units: { name: 'mi', perPixel: 1 } },
      land: grid,
      regions: [region],
      pins: [{ id: 'n1', layer: 'g1', x: 500, y: 250, link: { type: 'article', id: 'a' } }],
      labels,
      pinGroupName: () => 'Cities',
    });
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(4000);
    expect((out.labels as { list: unknown[] }).list.length).toBe(40); // capped; count says 300
    const tight = describeWorld({ canvas: { width: 1000, height: 500, units: { name: 'mi', perPixel: 1 } }, land: grid, labels }, 1200);
    expect(JSON.stringify(tight).length).toBeLessThanOrEqual(1200);
    expect(tight.truncated).toBe(true);
    const t = (out.territories as { list: Array<Record<string, unknown>> }).list[0];
    expect(t).toMatchObject({ id: 'r1', name: 'Varn', area: 20000, centre: { x: 500, y: 250 }, landmass: 'L1' });
    expect((out.pins as { list: unknown[] }).list[0]).toEqual({ id: 'n1', x: 500, y: 250, link: 'article', group: 'Cities' });
    expect((out.labels as { count: number }).count).toBe(300);

    const inArea = describeWorld({ canvas: { width: 1000, height: 500, units: { name: 'mi', perPixel: 1 } }, land: null, labels, regions: [region], area: { x: 0, y: 0, width: 100, height: 100 } });
    expect(inArea.territories).toBeUndefined();
    expect((inArea.labels as { list: Array<{ x: number; y: number }> }).list.every((l) => l.x <= 100 && l.y <= 100)).toBe(true);
    expect((inArea.land as { note: string }).note).toBe('No land yet.');
  });

  it('helpers', () => {
    expect(polygonArea([0, 0, 10, 0, 10, 10, 0, 10])).toBe(100);
    expect(round3(123456)).toBe(123000);
    expect(round3(0.012345)).toBe(0.0123);
  });
});

describe('world.describe command', () => {
  it('reads the open editor and writes nothing', async () => {
    const api: ProjectApi = { saveDocument: async () => ({ revision: 2 }), missingTiles: async () => [], putTile: async () => undefined, fetchTiles: async () => new Map() };
    const editor = await Editor.open(
      { id: 'p1', name: 'Isle', revision: 1, document: createDocument({ mode: 'atlas', width: 2048, height: 1024 }) },
      { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
    );
    const registry = createAutomationRegistry();
    const host = { editor: () => editor, viewSize: () => ({ width: 800, height: 600 }) } as unknown as AutomationHost;
    const before = editor.history.snapshot().cursor;
    let res = await registry.runBatch(host, [{ name: 'world.describe', args: {} }], { log: false });
    expect(res.ok).toBe(true);
    expect((res.results[0].result as { land: { note: string } }).land.note).toBe('No land yet.');

    // Paint an island straight into the land store.
    const land = editor.raster.get('land') as SparseMaskTiles;
    const ms = land.maskWidth;
    const block = new Uint8Array(100 * 100).fill(255);
    land.writeRegion(Math.floor(ms / 4), 100, 100, 100, block);
    res = await registry.runBatch(host, [{ name: 'world.describe', args: {} }], { log: false });
    const out = res.results[0].result as { name: string; canvas: { width: number }; land: { landmasses: Array<{ id: string }> } };
    expect(out.name).toBe('Isle');
    expect(out.canvas.width).toBe(2048);
    expect(out.land.landmasses.map((l) => l.id)).toEqual(['L1']);
    expect(editor.history.snapshot().cursor).toBe(before);
    expect(registry.writesOf('world.describe')).toEqual([]);
  });
});

describe('world.describe: people (Plan 12 S6)', () => {
  it('lists kingdoms with capitals and settlement counts from doc.people', () => {
    const people = {
      version: 1,
      settings: {} as never,
      settlements: [
        { pinId: 'pps1.s0', name: 'Harrowford', tier: 'capital' as const, reason: 'harbour' as const, population: 40000, port: true, culture: 0, kingdom: 0, province: 0 },
        { pinId: 'pps1.s1', name: 'Ditch', tier: 'village' as const, reason: 'ford' as const, population: 300, port: false, culture: 0, kingdom: 0, province: 0 },
      ],
      kingdoms: [{ regionIds: ['ppk1.0.0'], name: 'Asterra', capital: 'pps1.s0', culture: 0, areaKm2: 1000, provinces: [{ regionIds: ['ppv1.0.0.0'], name: 'North' }] }],
      cultures: [{ name: 'Valdic lands', language: 'Valdic', regionIds: [] }],
      strongholds: [],
      landmarks: [],
      roads: 3,
      seaLanes: 0,
      generatedAt: '',
    };
    const out = describeWorld({ canvas: { width: 1000, height: 500, units: { name: 'mi', perPixel: 1 } }, land: null, people }) as { people: Record<string, unknown> };
    expect(out.people).toEqual({
      settlements: { count: 2, capital: 1, village: 1 },
      kingdoms: [{ name: 'Asterra', capital: 'Harrowford', settlements: 2, provinces: 1, territory: 'ppk1.0.0' }],
      languages: ['Valdic'],
      roads: 3,
    });
  });
});
