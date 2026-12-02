import { describe, expect, it } from 'vitest';
import cases from './playerFilter.cases.json';
import { migrate } from '../document/migrate';
import { isPinPlayerVisible, playerDocument } from './visibility';
import { collectLinks, createLinkResolver, factionFallbackColour, fnv1a, pinTitle, territoryColour, type ResolvedEntity } from './links';
import { childCanvasSize, childToParent, clampRect, mapPoints, MIN_CROP, parentToChild, pointsTouchRect, rectFromDrag } from './detailRect';
import { normalizePin, normalizePins, pinGlyph, validatePinLink } from '../document/pins';
import { normalizeRegion } from '../document/vector';
import type { MapProjectDoc } from '../document/types';

const A = '33333333-3333-4333-8333-333333333333';
const F = '11111111-1111-4111-8111-111111111111';

describe('player filter (shared cases with pytest)', () => {
  for (const c of cases.cases) {
    it(c.name, () => {
      const doc = migrate(c.doc);
      const before = JSON.stringify(doc);
      // Plan/10 GLB2: the case's inline mask as a sampler (same rule as the pytest harness).
      const m = (c as { unexplored?: { cell: number; rows: string[] } }).unexplored;
      const isUnexplored = m ? (x: number, y: number) => m.rows[Math.floor(y / m.cell)]?.[Math.floor(x / m.cell)] === '1' : undefined;
      const out = playerDocument(doc, { isUnexplored });
      expect(JSON.stringify(doc)).toBe(before); // never mutates
      const e = c.expect;
      expect(out.groups.flatMap((g) => g.layers.map((l) => l.id))).toEqual(e.layers);
      expect(Object.keys(out.objects)).toEqual(e.objects);
      expect(out.paths.map((p) => p.id)).toEqual(e.paths);
      expect(out.shapes.map((p) => p.id)).toEqual(e.shapes);
      expect(out.labels.map((p) => p.id)).toEqual(e.labels);
      expect(out.overlays.map((p) => p.id)).toEqual(e.overlays);
      expect(out.pins.map((p) => p.id)).toEqual(e.pins);
      expect(out.regions.map((r) => ({ id: r.id, name: r.name ?? null, factionId: r.factionId ?? null }))).toEqual(e.regions);
      expect(out.raster.tiles.map((t) => `${t.layer}:${t.key}`)).toEqual(e.tiles);
      expect('raw' in out).toBe(e.raw);
      const json = JSON.stringify(out);
      expect(/"gmOnly":true/.test(json)).toBe(e.anyGmOnlyFlag);
      // Plan 12 S6: the people record never reaches players; tiers, levels and layer params pass.
      const s6 = e as { people?: boolean; pinTiers?: Record<string, number>; regionLevels?: Record<string, [string | null, string | null]>; layerParams?: Record<string, Record<string, unknown>> };
      if (s6.people !== undefined) expect('people' in out).toBe(s6.people);
      // Plan 12 S8: nor does the magic record (ley nexuses, zones and why they are there)
      const s8 = e as { magic?: boolean };
      if (s8.magic !== undefined) expect('magic' in out).toBe(s8.magic);
      // Plan 12 S12: nor does the city record
      const s12 = e as { city?: boolean };
      if (s12.city !== undefined) expect('city' in out).toBe(s12.city);
      if (s6.pinTiers) expect(Object.fromEntries(out.pins.map((p) => [p.id, p.tier]))).toEqual(s6.pinTiers);
      if (s6.regionLevels) expect(Object.fromEntries(out.regions.map((r) => [r.id, [r.level ?? null, r.parentId ?? null]]))).toEqual(s6.regionLevels);
      if (s6.layerParams) {
        const params = new Map(out.groups.flatMap((g) => g.layers.map((l) => [l.id, l.params] as const)));
        for (const [id, want] of Object.entries(s6.layerParams)) expect(params.get(id)).toEqual(want);
      }
    });
  }

  it('battle data never rides in a player document (Phase 7: floors have their own filter)', () => {
    const doc = migrate({ ...cases.cases[0].doc, mode: 'battlemap' });
    doc.walls = [{ id: 'w1', layer: 'x', points: [0, 0, 1, 1] }];
    doc.doors = [{ id: 'd1', layer: 'x', points: [0, 0, 1, 1], secret: true }];
    doc.lights = [{ id: 'q1', layer: 'y', x: 0, y: 0, bright: 5, dim: 10, colour: '#ffffff', gmOnly: true }];
    const out = playerDocument(doc);
    expect([out.walls, out.doors, out.lights]).toEqual([[], [], []]);
  });

  it('isPinPlayerVisible: GM-only pin, GM-only group, note link, missing group', () => {
    const pin = { id: 'n', layer: 'g', x: 0, y: 0 };
    expect(isPinPlayerVisible(pin, { gmOnly: false })).toBe(true);
    expect(isPinPlayerVisible({ ...pin, gmOnly: true }, { gmOnly: false })).toBe(false);
    expect(isPinPlayerVisible(pin, { gmOnly: true })).toBe(false);
    expect(isPinPlayerVisible({ ...pin, link: { type: 'note', id: A } }, { gmOnly: false })).toBe(false);
    expect(isPinPlayerVisible(pin, undefined)).toBe(false);
  });
});

describe('pins document', () => {
  it('validates links: type and uuid, lower-cased', () => {
    expect(validatePinLink({ type: 'npc', id: A.toUpperCase() })).toEqual({ type: 'npc', id: A });
    expect(validatePinLink({ type: 'creature', id: A })).toBeNull();
    expect(validatePinLink({ type: 'npc', id: 'not-a-uuid' })).toBeNull();
    expect(validatePinLink(null)).toBeNull();
  });

  it('a bad link leaves the pin, unlinked (flagged, never dropped)', () => {
    const p = normalizePin({ id: 'n1', layer: 'g', x: 1, y: 2, link: { type: 'npc', id: 'x' }, gmOnly: true, glyph: 'nope' });
    expect(p).toEqual({ id: 'n1', layer: 'g', x: 1, y: 2, gmOnly: true });
    expect(normalizePins([{ id: 'a', layer: 'g', x: 0, y: 0 }, { id: 'a', layer: 'g', x: 9, y: 9 }, { id: 'b', layer: 'g' }])).toHaveLength(1);
  });

  it('glyph: own, then group, then link type', () => {
    expect(pinGlyph({ id: 'n', layer: 'g', x: 0, y: 0, glyph: 'skull' }, { params: { glyph: 'city' } })).toBe('skull');
    expect(pinGlyph({ id: 'n', layer: 'g', x: 0, y: 0, link: { type: 'npc', id: A } }, { params: { glyph: 'city' } })).toBe('city');
    expect(pinGlyph({ id: 'n', layer: 'g', x: 0, y: 0, link: { type: 'npc', id: A } }, { params: {} })).toBe('person');
  });

  it('territory faction / gmOnly / detail map survive normalisation; bad ids dropped', () => {
    const base = { id: 'r', layer: 'l', points: [0, 0, 1, 0, 1, 1] };
    expect(normalizeRegion({ ...base, factionId: F, gmOnly: true, detailProjectId: A })).toMatchObject({ factionId: F, gmOnly: true, detailProjectId: A });
    const r = normalizeRegion({ ...base, factionId: 'Aldmark' })!;
    expect('factionId' in r).toBe(false);
  });

  it('pins round-trip through migrate', () => {
    const doc = migrate({ mode: 'atlas', pins: [{ id: 'n1', layer: 'pins_a', x: 5, y: 6, link: { type: 'article', id: A } }], groups: [{ id: 'overlay', layers: [{ id: 'pins_a', kind: 'pins', name: 'Pins' }] }] });
    expect(doc.pins).toEqual([{ id: 'n1', layer: 'pins_a', x: 5, y: 6, link: { type: 'article', id: A } }]);
    expect(doc.groups.find((g) => g.id === 'overlay')!.layers[0].kind).toBe('pins');
    expect(migrate(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  });
});

describe('links', () => {
  const ok = (type: ResolvedEntity['type'], id: string, name: string, extra: Partial<ResolvedEntity> = {}): ResolvedEntity => ({ type, id, name, missing: false, playerVisible: true, ...extra });

  it('collectLinks: pins, territory factions and detail maps, deduplicated', () => {
    const doc = {
      pins: [
        { id: 'a', layer: 'g', x: 0, y: 0, link: { type: 'faction' as const, id: F } },
        { id: 'b', layer: 'g', x: 0, y: 0 },
        { id: 'c', layer: 'g', x: 0, y: 0, link: { type: 'article' as const, id: A } },
      ],
      regions: [{ id: 'r', layer: 'l', points: [], colour: '#000000', borderWidth: 1, borderStyle: 'solid' as const, innerOpacity: 0.2, factionId: F, detailProjectId: A }],
    } as unknown as Pick<MapProjectDoc, 'pins' | 'regions'>;
    expect(collectLinks(doc)).toEqual([
      { type: 'faction', id: F },
      { type: 'article', id: A },
      { type: 'project', id: A },
    ]);
  });

  it('pinTitle: live name, missing, unlinked, loading - never stored text', () => {
    const link = { type: 'npc' as const, id: A };
    expect(pinTitle({ link }, ok('npc', A, 'Mirela Voss'))).toEqual({ text: 'Mirela Voss', state: 'ok' });
    expect(pinTitle({ link }, { type: 'npc', id: A, missing: true, name: null, playerVisible: false }).state).toBe('missing');
    expect(pinTitle({}, undefined).state).toBe('unlinked');
    expect(pinTitle({ link }, undefined).state).toBe('loading');
  });

  it('faction colours: explicit wins; hashed fallback is stable (golden, mirrored in pytest)', () => {
    expect(fnv1a('abc')).toBe(0x1a47e90b);
    expect(factionFallbackColour(F)).toBe(factionFallbackColour(F.toUpperCase()));
    expect(factionFallbackColour(F)).toBe('#8a2f4f');
    const region = { colour: '#123456', factionId: F };
    expect(territoryColour(region, ok('faction', F, 'Aldmark', { colour: '#ff0000' }))).toBe('#ff0000');
    expect(territoryColour(region, ok('faction', F, 'Aldmark'))).toBe(factionFallbackColour(F));
    expect(territoryColour(region, { type: 'faction', id: F, missing: true, name: null, playerVisible: false })).toBe('#123456');
    expect(territoryColour({ colour: '#123456' }, undefined)).toBe('#123456');
  });

  it('resolver batches one tick into one call, caches, marks unanswered as missing', async () => {
    const calls: string[][] = [];
    const r = createLinkResolver(async (links) => {
      calls.push(links.map((l) => l.id));
      return links.filter((l) => l.id !== F).map((l) => ok(l.type, l.id, 'Thing'));
    });
    let fired = 0;
    r.subscribe(() => fired++);
    r.request([{ type: 'article', id: A }]);
    r.request([{ type: 'faction', id: F }, { type: 'article', id: A }]);
    await new Promise((res) => setTimeout(res, 0));
    expect(calls).toEqual([[A, F]]);
    expect(fired).toBe(1);
    expect(r.get({ type: 'article', id: A })?.name).toBe('Thing');
    expect(r.get({ type: 'faction', id: F })?.missing).toBe(true);
    r.request([{ type: 'article', id: A }]);
    await new Promise((res) => setTimeout(res, 0));
    expect(calls).toHaveLength(1);
    r.invalidate([`article:${A}`]);
    r.request([{ type: 'article', id: A }]);
    await new Promise((res) => setTimeout(res, 0));
    expect(calls).toHaveLength(2);
  });
});

describe('detail-map rect maths', () => {
  const canvas = { width: 8192, height: 4096 };

  it('drag corners in any order; clamped inside; min size', () => {
    expect(rectFromDrag(500, 400, 100, 100, canvas)).toEqual({ x: 100, y: 100, width: 400, height: 300 });
    expect(rectFromDrag(8000, 4000, 9000, 5000, canvas)).toEqual({ x: 8000, y: 4000, width: 192, height: 96 });
    const tiny = rectFromDrag(10, 10, 12, 12, canvas);
    expect(tiny.width).toBe(MIN_CROP);
    expect(tiny.height).toBe(MIN_CROP);
    expect(clampRect({ x: -50, y: -50, width: 99999, height: 10 }, canvas)).toEqual({ x: 0, y: 0, width: 8192, height: 64 });
  });

  it('child size: 8K long edge default, 2x/4x, aspect kept, capped at 16K', () => {
    expect(childCanvasSize({ x: 0, y: 0, width: 2000, height: 1000 }, '8k')).toEqual({ width: 8192, height: 4096 });
    expect(childCanvasSize({ x: 0, y: 0, width: 1000, height: 2000 }, '2x')).toEqual({ width: 2000, height: 4000 });
    expect(childCanvasSize({ x: 0, y: 0, width: 6000, height: 3000 }, '4x')).toEqual({ width: 16384, height: 8192 });
    expect(childCanvasSize({ x: 0, y: 0, width: 64, height: 64 }, '2x')).toEqual({ width: 256, height: 256 });
  });

  it('points map parent -> child -> parent', () => {
    const crop = { x: 1000, y: 500, width: 2000, height: 1000 };
    const child = childCanvasSize(crop, '8k');
    expect(parentToChild({ x: 1000, y: 500 }, crop, child)).toEqual({ x: 0, y: 0 });
    expect(parentToChild({ x: 3000, y: 1500 }, crop, child)).toEqual({ x: 8192, y: 4096 });
    const back = childToParent(parentToChild({ x: 1234.5, y: 987.25 }, crop, child), crop, child);
    expect(back.x).toBeCloseTo(1234.5, 9);
    expect(back.y).toBeCloseTo(987.25, 9);
    expect(mapPoints([1000, 500, 2000, 1000], crop, child)).toEqual([0, 0, 4096, 2048]);
    expect(pointsTouchRect([0, 0, 999, 499], crop)).toBe(false);
    expect(pointsTouchRect([0, 0, 1001, 501], crop)).toBe(true);
  });
});
