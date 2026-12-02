/** Plan 12 S6 document side: nested borders and domains (vector.ts), landmark tiers (pins.ts) and
 * `doc.people` kept by migrate(). */
import { describe, expect, it } from 'vitest';
import { createDocument, makeLayer } from './createDocument';
import { migrate } from './migrate';
import { layerShowFromTier, normalizePin, pinShownAtTier } from './pins';
import { domainFade, isDomainLayer, normalizeRegion, regionLayerShowsBorder, regionLayerShowsFill, regionLevelBorder } from './vector';
import { normalizePeopleRecord } from '../worldgen/people/record';

const REGION = { id: 'r1', layer: 'L', points: [0, 0, 10, 0, 10, 10], colour: '#112233', borderWidth: 4, borderStyle: 'solid', innerOpacity: 0.25 };

describe('nested borders (RegionItem level / parentId)', () => {
  it('keeps a valid level and parent, omits them otherwise', () => {
    expect(normalizeRegion({ ...REGION, level: 'province', parentId: 'k1' })).toMatchObject({ level: 'province', parentId: 'k1' });
    const plain = normalizeRegion(REGION)!;
    expect('level' in plain).toBe(false);
    expect('parentId' in plain).toBe(false);
    const bad = normalizeRegion({ ...REGION, level: 'empire', parentId: '' })!;
    expect('level' in bad).toBe(false);
    expect('parentId' in bad).toBe(false);
    // A territory cannot contain itself.
    expect('parentId' in normalizeRegion({ ...REGION, parentId: 'r1' })!).toBe(false);
  });

  it('borders by level; no level = its own border untouched', () => {
    expect(regionLevelBorder({ borderWidth: 4, borderStyle: 'darkDot' })).toEqual({ width: 4, style: 'darkDot' });
    expect(regionLevelBorder({ level: 'kingdom', borderWidth: 4, borderStyle: 'dash' })).toEqual({ width: 6, style: 'solid' });
    const prov = regionLevelBorder({ level: 'province', borderWidth: 4, borderStyle: 'solid' });
    expect(prov.style).toBe('dash');
    expect(prov.width).toBeLessThan(4);
    const city = regionLevelBorder({ level: 'city', borderWidth: 4, borderStyle: 'solid' });
    expect(city.width).toBeLessThan(prov.width);
  });
});

describe('regions layer switches and domains', () => {
  it('fill / border default on; false hides', () => {
    const l = makeLayer('regions', 'K');
    expect(regionLayerShowsFill(l)).toBe(true);
    expect(regionLayerShowsBorder(l)).toBe(true);
    expect(regionLayerShowsFill({ params: { fill: false } })).toBe(false);
    expect(regionLayerShowsBorder({ params: { border: false } })).toBe(false);
  });

  it('isDomainLayer only for regions layers with domain === true; fade clamped', () => {
    expect(isDomainLayer(makeLayer('regions', 'D', { domain: true }))).toBe(true);
    expect(isDomainLayer(makeLayer('regions', 'D', { domain: 'yes' }))).toBe(false);
    expect(isDomainLayer(makeLayer('paths', 'D', { domain: true }))).toBe(false);
    expect(isDomainLayer(undefined)).toBe(false);
    expect(domainFade({ params: { domainFade: 2 } })).toBe(1);
    expect(domainFade({ params: { domainFade: -1 } })).toBe(0);
    expect(domainFade({ params: {} })).toBe(0);
  });
});

describe('landmark tiers (PinItem tier, showFromTier)', () => {
  it('normalises tier 1..5 only', () => {
    expect(normalizePin({ id: 'n', layer: 'g', x: 1, y: 2, tier: 3 })!.tier).toBe(3);
    for (const t of [0, 6, 2.5, '2', null]) expect('tier' in normalizePin({ id: 'n', layer: 'g', x: 1, y: 2, tier: t })!).toBe(false);
  });

  it('showFromTier hides finer pins; untiered pins and groups without it always show', () => {
    const group = { params: { showFromTier: 2 } };
    expect(layerShowFromTier(group)).toBe(2);
    expect(layerShowFromTier({ params: {} })).toBeNull();
    expect(pinShownAtTier({ tier: 1 }, group)).toBe(true);
    expect(pinShownAtTier({ tier: 2 }, group)).toBe(true);
    expect(pinShownAtTier({ tier: 3 }, group)).toBe(false);
    expect(pinShownAtTier({}, group)).toBe(true);
    expect(pinShownAtTier({ tier: 5 }, { params: {} })).toBe(true);
    expect(pinShownAtTier({ tier: 5 }, undefined)).toBe(true);
  });
});

describe('doc.people', () => {
  const people = {
    version: 1,
    settings: { seed: 3, kingdoms: 2, provinces: 2, followRidges: true, followRivers: true, settlements: 1, cultures: 2, roads: true, seaLanes: true, strongholds: true, landmarks: 1, landmarkTier: 3, landmarkKinds: ['lair'], labels: true, factions: false },
    settlements: [{ pinId: 'n1', name: 'Valdhold', tier: 'capital', reason: 'harbour', population: 40000, port: true, culture: 0, kingdom: 0, province: 0 }],
    kingdoms: [{ regionIds: ['k1'], name: 'Valdmark', culture: 0, areaKm2: 100, provinces: [{ regionIds: ['p1'], name: 'Low March' }] }],
    cultures: [{ name: 'Valdic', language: 'Valdic', regionIds: [] }],
    strongholds: [],
    landmarks: [{ pinId: 'n3', name: 'Hollow', kind: 'lair', tier: 2, why: 'deep' }],
    roads: 4,
    seaLanes: 1,
    generatedAt: '2026-12-02T00:00:00Z',
  };

  it('migrate keeps a record and omits a missing / unusable one', () => {
    const base = createDocument({ mode: 'atlas', width: 1024, height: 512 });
    const kept = migrate({ ...base, people });
    expect(kept.people?.settlements[0].pinId).toBe('n1');
    expect(kept.people?.kingdoms[0].provinces[0].name).toBe('Low March');
    expect('people' in migrate(base)).toBe(false);
    expect('people' in migrate({ ...base, people: 'nonsense' })).toBe(false);
  });

  it('normalizePeopleRecord never throws on junk', () => {
    for (const junk of [null, 1, [], { settings: {}, settlements: 'x', kingdoms: [1, null, { provinces: 'no' }] }]) expect(() => normalizePeopleRecord(junk)).not.toThrow();
  });
});
