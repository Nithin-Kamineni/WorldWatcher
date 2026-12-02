/** Plan 12 S6: the people stage against a real Editor - layers made, items written as ONE undo step,
 * a single generator replacing only its part (hand-made items kept), locked layers refused, the
 * record keyed by document ids, pin facts, factions, areas, and a real engine run.
 * Plan 12 S7: the society parts - trade routes, religions, lairs + ranges, ruins, economy / faith /
 * arms facts, edits kept, the creature sink. Fixtures in peopleFixtures.ts. */
import { afterEach, describe, expect, it } from 'vitest';
import { allLayers } from '../document/createDocument';
import type { RegionItem } from '../document/vector';
import { newVectorId } from '../document/vector';
import {
  isPeopleId,
  peopleFactsForPin,
  peopleLabelMinZoom,
  settlementShowFromTier,
  peopleLayer,
  peopleRecordOf,
  setPeopleRunner,
  settleWorld,
  splitAtSeam,
  syncPeopleRunner,
  type CreatureSink,
  type FactionSink,
} from './applyPeople';
import { fakeRunner, open, sq } from './peopleFixtures';

afterEach(() => setPeopleRunner(syncPeopleRunner));

describe('settleWorld (editor writes)', () => {
  it('makes the layers, writes every part as ONE undo step, and undo removes it all', async () => {
    const ed = await open();
    setPeopleRunner(fakeRunner());
    const before = ed.history.snapshot().labels.length;
    const layersBefore = allLayers(ed.doc).length;
    const out = await settleWorld(ed, { settings: { seed: 7 }, factionSink: null });
    await ed.idle();
    expect(out.applied).toBe(true);
    expect(out.counts).toMatchObject({ settlements: 3, roads: 1, seaLanes: 1, strongholds: 1, kingdoms: 2, provinces: 4, cultures: 1, landmarks: 1, labels: 9, tradeRoutes: 1, religions: 2, lairs: 1, ruins: 1 });
    expect(ed.history.snapshot().labels.length).toBe(before + 1);
    expect(ed.history.snapshot().labels.at(-1)).toBe('Settle the world');

    for (const key of ['kingdoms', 'provinces', 'cultures', 'settlements', 'strongholds', 'landmarks', 'roads', 'seaLanes', 'realmLabels', 'townLabels', 'localLabels', 'cultureLabels', 'landmarkLabels'] as const) expect(peopleLayer(ed, key), key).toBeTruthy();
    expect(peopleLayer(ed, 'cultures')).toMatchObject({ visible: false, gmOnly: true, params: { domain: true } });
    expect(peopleLayer(ed, 'provinces')!.params.fill).toBe(false);
    expect(peopleLayer(ed, 'landmarks')!.gmOnly).toBe(true);
    expect(peopleLayer(ed, 'realmLabels')!.params.minZoom).toBeUndefined();
    expect(peopleLayer(ed, 'townLabels')!.params.minZoom).toBe(peopleLabelMinZoom('townLabels', 1024));
    expect((peopleLayer(ed, 'localLabels')!.params.minZoom as number) > (peopleLayer(ed, 'townLabels')!.params.minZoom as number)).toBe(true);

    const kingdoms = ed.doc.regions.filter((r) => r.layer === peopleLayer(ed, 'kingdoms')!.id);
    expect(kingdoms).toHaveLength(3); // the first kingdom has an island
    expect(kingdoms.every((r) => r.level === 'kingdom' && r.borderStyle === 'solid' && !!r.name)).toBe(true);
    const provinces = ed.doc.regions.filter((r) => r.level === 'province');
    expect(provinces).toHaveLength(4);
    expect(provinces.every((p) => kingdoms.some((k) => k.id === p.parentId))).toBe(true);
    // pins carry no names; landmark pins carry their tier
    const pins = ed.doc.pins;
    expect(pins).toHaveLength(7); // + a lair and a ruin (S7)
    expect(pins.every((p) => !('name' in p) && !p.link)).toBe(true);
    expect(pins.find((p) => p.layer === peopleLayer(ed, 'landmarks')!.id)).toMatchObject({ glyph: 'ruins', tier: 3 });
    expect(pins.filter((p) => p.layer === peopleLayer(ed, 'settlements')!.id).map((p) => p.glyph).sort()).toEqual(['city', 'city', 'town']);
    expect(ed.doc.paths.map((p) => p.layer).sort()).toEqual([peopleLayer(ed, 'roads')!.id, peopleLayer(ed, 'seaLanes')!.id, peopleLayer(ed, 'tradeRoutes')!.id].sort());
    const realm = ed.doc.labels.find((l) => l.text === 'Asterra')!;
    expect(realm.layer).toBe(peopleLayer(ed, 'realmLabels')!.id);
    expect(realm.spline).toEqual([-40, 0, 0, -5, 40, 0]);
    expect(realm.preset).toBe('country');
    expect(ed.doc.labels.find((l) => l.text === 'Ditch')!.layer).toBe(peopleLayer(ed, 'localLabels')!.id);
    expect(ed.doc.labels.find((l) => l.text === 'Old Kelm')!.layer).toBe(peopleLayer(ed, 'landmarkLabels')!.id);

    // the record is keyed by the document ids
    const rec = peopleRecordOf(ed)!;
    expect(rec.settlements.map((s) => s.pinId).every((id) => pins.some((p) => p.id === id))).toBe(true);
    expect(rec.kingdoms[0].regionIds).toHaveLength(2);
    expect(rec.kingdoms[0].provinces.map((p) => p.name)).toEqual(['Asterra North', 'Asterra South']);
    expect(rec.kingdoms[0].capital).toBe(rec.settlements[0].pinId);
    expect(rec.roads).toBe(1);
    expect(rec.settings.seed).toBe(7);

    await ed.undo();
    await ed.idle();
    expect(ed.doc.regions).toHaveLength(0);
    expect(ed.doc.pins).toHaveLength(0);
    expect(ed.doc.paths).toHaveLength(0);
    expect(ed.doc.labels).toHaveLength(0);
    expect(ed.doc.people).toBeUndefined();
    expect(allLayers(ed.doc).length).toBe(layersBefore);
  });

  it('a kingdoms-only re-run replaces the kingdoms and keeps hand-made territories and the settlements', async () => {
    const ed = await open();
    setPeopleRunner(fakeRunner());
    await settleWorld(ed, { settings: { seed: 3 }, factionSink: null });
    await ed.idle();
    const kLayer = peopleLayer(ed, 'kingdoms')!.id;
    const hand: RegionItem = { id: newVectorId('regions'), layer: kLayer, points: sq(700, 300, 50), colour: '#123456', borderWidth: 4, borderStyle: 'dash', innerOpacity: 0.2, name: 'My march' };
    await ed.editVector('regions', 'Add territory', { put: [hand], remove: [] });
    const pinsBefore = ed.doc.pins.map((p) => p.id).sort();
    const settlementLabels = ed.doc.labels.filter((l) => l.text === 'Kell').map((l) => l.id);

    const out = await settleWorld(ed, { settings: { kingdoms: 3 }, parts: ['kingdoms'], factionSink: null });
    await ed.idle();
    expect(out.applied).toBe(true);
    expect(ed.history.snapshot().labels.at(-1)).toBe('Generate kingdoms');
    const kingdoms = ed.doc.regions.filter((r) => r.level === 'kingdom');
    expect(new Set(kingdoms.map((k) => k.name))).toEqual(new Set(['Asterra', 'Varn', 'Esk']));
    expect(ed.doc.regions.some((r) => r.id === hand.id)).toBe(true);
    expect(ed.doc.pins.map((p) => p.id).sort()).toEqual(pinsBefore);
    expect(ed.doc.labels.filter((l) => l.text === 'Kell').map((l) => l.id)).toEqual(settlementLabels);
    expect(ed.doc.labels.filter((l) => l.text === 'Esk')).toHaveLength(1);
    const rec = peopleRecordOf(ed)!;
    expect(rec.kingdoms).toHaveLength(3);
    expect(rec.settlements).toHaveLength(3);
    expect(rec.settings.kingdoms).toBe(3);
    // the seed was kept from the first run, so the same settlements line up
    expect(rec.settings.seed).toBe(3);
  });

  it('refuses a locked layer without writing anything', async () => {
    const ed = await open();
    setPeopleRunner(fakeRunner());
    await settleWorld(ed, { settings: { seed: 1 }, factionSink: null });
    await ed.idle();
    await ed.setLayer(peopleLayer(ed, 'kingdoms')!.id, { locked: true });
    const doc = ed.doc;
    const steps = ed.history.snapshot().labels.length;
    const out = await settleWorld(ed, { parts: ['kingdoms'], factionSink: null });
    expect(out.applied).toBe(false);
    expect(out.message).toMatch(/Kingdoms.*locked/);
    expect(ed.notice?.message).toMatch(/locked/);
    expect(ed.doc).toBe(doc);
    expect(ed.history.snapshot().labels.length).toBe(steps);
    // a part that doesn't touch the locked layer still runs
    expect((await settleWorld(ed, { parts: ['roads'], factionSink: null })).applied).toBe(true);
  });

  it('says why when there is no land or the map is a battlemap', async () => {
    const ed = await open(false);
    setPeopleRunner(fakeRunner());
    const out = await settleWorld(ed, { factionSink: null });
    expect(out.applied).toBe(false);
    expect(out.message).toMatch(/no land/);
    const ed2 = await open();
    const out2 = await settleWorld(ed2, { area: sq(0, 0, 60), factionSink: null });
    expect(out2.message).toMatch(/no land inside/);
  });

  it('peopleFactsForPin reads the record', async () => {
    const ed = await open();
    setPeopleRunner(fakeRunner());
    await settleWorld(ed, { factionSink: null });
    await ed.idle();
    const rec = peopleRecordOf(ed)!;
    const facts = peopleFactsForPin(ed, rec.settlements[0].pinId)!;
    expect(facts.title).toBe('Harrowford');
    expect(facts.lines[0]).toBe('Capital · harbour');
    expect(facts.lines[1]).toBe('Valdic · Asterra North, Asterra');
    expect(facts.lines[2]).toBe('≈ 41,000 people');
    expect(peopleFactsForPin(ed, rec.strongholds[0].pinId)).toEqual({ title: 'Gravewatch', lines: ['Castle · guards a pass', 'Varn'] });
    expect(peopleFactsForPin(ed, rec.landmarks[0].pinId)).toEqual({ title: 'Old Kelm', lines: ['Ruins · tier 3', 'on the old road'] });
    expect(peopleFactsForPin(ed, 'nope')).toBeNull();
  });

  it('creates factions through the sink, links them, and reuses them on a re-run', async () => {
    const ed = await open();
    setPeopleRunner(fakeRunner());
    const made: string[] = [];
    const updated: string[] = [];
    let n = 0;
    const sink: FactionSink = {
      async create(list) {
        return list.map((d) => {
          made.push(d.name);
          return `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
        });
      },
      async update(id) {
        updated.push(id);
        return true;
      },
    };
    const out = await settleWorld(ed, { factionSink: sink });
    await ed.idle();
    expect(out.counts.factions).toBe(2);
    expect(made).toEqual(['Asterra', 'Varn']);
    const ks = ed.doc.regions.filter((r) => r.level === 'kingdom');
    expect(ks.filter((k) => k.name === 'Asterra').every((k) => k.factionId === '00000000-0000-4000-8000-000000000001')).toBe(true);
    expect(peopleRecordOf(ed)!.kingdoms.map((k) => k.factionId)).toEqual(['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002']);

    await settleWorld(ed, { settings: { kingdoms: 3 }, parts: ['kingdoms'], factionSink: sink });
    await ed.idle();
    expect(updated).toHaveLength(2);
    expect(made).toEqual(['Asterra', 'Varn', 'Esk']);
    expect(peopleRecordOf(ed)!.kingdoms.map((k) => k.factionId)).toEqual([
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000003',
    ]);
    // factions off / no sink: kingdoms still made
    const out3 = await settleWorld(ed, { parts: ['kingdoms'], factionSink: null });
    expect(out3.applied).toBe(true);
    expect(out3.message).toMatch(/factions skipped/);
  });

  it('an area run replaces only the generated items inside it', async () => {
    const ed = await open();
    setPeopleRunner(fakeRunner());
    await settleWorld(ed, { settings: { seed: 5 }, factionSink: null });
    await ed.idle();
    const outside = ed.doc.pins.filter((p) => p.x > 500).map((p) => p.id);
    expect(outside.length).toBeGreaterThan(0);
    await settleWorld(ed, { parts: ['settlements', 'landmarks'], area: sq(150, 100, 320), factionSink: null });
    await ed.idle();
    for (const id of outside) expect(ed.doc.pins.some((p) => p.id === id)).toBe(true);
    // the inside settlements were re-made with area-tagged ids (no clash with the old ones)
    const ids = ed.doc.pins.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.some((id) => /^pps\w+a\w+\./.test(id))).toBe(true);
  });

  it('pure helpers: ids, seam split, min zoom', () => {
    expect(isPeopleId('ppk5.0.0', 'ppk')).toBe(true);
    expect(isPeopleId('ppkabc', 'ppk')).toBe(false);
    expect(splitAtSeam([10, 0, 1000, 0, 1010, 5, 20, 5], 1024, true)).toEqual([[1000, 0, 1010, 5]]);
    expect(splitAtSeam([10, 0, 20, 0, 1000, 0, 1010, 0], 1024, true)).toEqual([
      [10, 0, 20, 0],
      [1000, 0, 1010, 0],
    ]);
    expect(splitAtSeam([10, 0, 1000, 0], 1024, false)).toEqual([[10, 0, 1000, 0]]);
    expect(peopleLabelMinZoom('realmLabels', 8192)).toBeNull();
    expect(peopleLabelMinZoom('townLabels', 8192)).toBeCloseTo(0.391, 3);
    expect(settlementShowFromTier(40000)).toBe(2);
    expect(settlementShowFromTier(3000)).toBe(3);
    expect(settlementShowFromTier(600)).toBeNull();
    expect(settlementShowFromTier(null)).toBeNull();
  });
});

describe('settleWorld (Plan 12 S7: economy, faiths, heraldry, monsters)', () => {
  it('writes trade routes, religions, lairs + ranges and ruins on their own layers', async () => {
    const ed = await open();
    setPeopleRunner(fakeRunner());
    const out = await settleWorld(ed, { settings: { seed: 7 }, factionSink: null, creatureSink: null });
    await ed.idle();
    expect(out.message).toMatch(/2 religions, 1 trade route, 1 lair, 1 ruin/);
    expect(peopleLayer(ed, 'tradeRoutes')).toMatchObject({ kind: 'paths', name: 'Trade routes', visible: true });
    expect(peopleLayer(ed, 'religions')).toMatchObject({ kind: 'regions', visible: false, params: { domain: true } });
    expect(peopleLayer(ed, 'religions')!.gmOnly).toBeFalsy();
    expect(peopleLayer(ed, 'lairs')).toMatchObject({ kind: 'pins', gmOnly: true, params: { glyph: 'skull' } });
    expect(peopleLayer(ed, 'monsterRanges')).toMatchObject({ kind: 'regions', gmOnly: true, visible: false, params: { domain: true } });
    expect(peopleLayer(ed, 'ruins')).toMatchObject({ kind: 'pins', name: 'Ruins' });

    const trade = ed.doc.paths.find((p) => p.layer === peopleLayer(ed, 'tradeRoutes')!.id)!;
    expect(trade.id).toMatch(/^ppt\w+\.t0$/);
    expect(trade.style).toBe('dashed');
    expect(ed.doc.regions.filter((r) => r.layer === peopleLayer(ed, 'religions')!.id).map((r) => r.name)).toEqual(['The Tide Mother', 'The Forge Father']);
    expect(ed.doc.pins.find((p) => p.layer === peopleLayer(ed, 'lairs')!.id)).toMatchObject({ glyph: 'skull', tier: 4 });
    expect(ed.doc.regions.filter((r) => r.layer === peopleLayer(ed, 'monsterRanges')!.id)).toHaveLength(1);
    expect(ed.doc.pins.find((p) => p.layer === peopleLayer(ed, 'ruins')!.id)).toMatchObject({ glyph: 'ruins' });
  });

  it('keeps v2 facts in the record, keyed by document ids', async () => {
    const ed = await open();
    setPeopleRunner(fakeRunner());
    await settleWorld(ed, { settings: { seed: 7 }, factionSink: null, creatureSink: null });
    await ed.idle();
    const rec = peopleRecordOf(ed)!;
    expect(rec.version).toBe(2);
    const [harrow, kell, ditch] = rec.settlements;
    expect(harrow).toMatchObject({ export: 'salt', imports: ['timber', 'tools'], exportSource: { what: 'Salt pans' }, demographics: { soldiers: 1031 } });
    expect(rec.religions[harrow.faith!].name).toBe('The Tide Mother');
    expect(rec.heresies[kell.heresy!].name).toBe('The Low Tide');
    expect(rec.heresies[0].pinIds).toEqual([kell.pinId]);
    expect(harrow.trade).toEqual([{ withPinId: kell.pinId, withName: 'Kell', good: 'salt', dir: 'out', days: 3, by: 'road' }]);
    expect(rec.fronts).toEqual([expect.objectContaining({ pinId: ditch.pinId, religion: 1, into: 0 })]);
    expect(rec.religions[0].holySites[0]).toBe(harrow.pinId);
    expect(rec.religions[0].holySites[1]).toBe(rec.landmarks[0].pinId);
    expect(rec.religions[0].regionIds).toHaveLength(1);
    // heraldry: kingdoms and towns, never villages; a town's arms difference its kingdom's
    expect(rec.kingdoms[0].arms).toBeTruthy();
    expect(harrow.arms).toBeTruthy();
    expect(ditch.arms).toBeUndefined();
    expect(rec.kingdoms[0]).toMatchObject({ population: 50000, soldiers: 1200, chiefExport: 'salt', faith: 0 });
    // lairs / ruins / trade routes
    expect(rec.lairs[0]).toMatchObject({ name: 'Ssarith’s Lair', creatureName: 'Young Black Dragon', family: 'black dragon', age: 'young', rangeKm: 40, terrain: 'swamp' });
    expect(rec.lairs[0].creatureId).toBeUndefined();
    expect(rec.lairs[0].regionIds).toHaveLength(1);
    expect(rec.ruins[0]).toMatchObject({ name: 'Old Wade', reason: 'river-moved', wasTier: 'town', yearsAgo: 312 });
    expect(rec.tradeRoutes[0]).toMatchObject({ fromPinId: harrow.pinId, toPinId: kell.pinId, good: 'salt', back: 'iron', volume: 3, days: 3 });
    expect(rec.tradeRoutes[0].pathIds.every((id) => ed.doc.paths.some((p) => p.id === id))).toBe(true);

    // pin facts: the economy line, lairs and ruins
    expect(peopleFactsForPin(ed, harrow.pinId)!.lines.at(-1)).toMatch(/^Exports .* · Faith: The Tide Mother$/);
    expect(peopleFactsForPin(ed, rec.lairs[0].pinId)).toEqual({ title: 'Ssarith’s Lair', lines: ['Young Black Dragon · swamp', 'a drowned fen', 'Hunts up to 40 km away'] });
    expect(peopleFactsForPin(ed, rec.ruins[0].pinId)).toEqual({ title: 'Old Wade', lines: ['Ruins of a town · the river moved away', 'Abandoned when the river moved east', 'Abandoned ~300 years ago'] });
  });

  it('links lair creatures through the sink, and says so when it fails', async () => {
    const ed = await open();
    setPeopleRunner(fakeRunner());
    const asked: string[][] = [];
    const sink: CreatureSink = {
      async resolve(names) {
        asked.push(names);
        return names.map((n) => (n === 'Young Black Dragon' ? 'c-123' : null));
      },
    };
    await settleWorld(ed, { factionSink: null, creatureSink: sink });
    await ed.idle();
    expect(asked).toEqual([['Young Black Dragon']]);
    expect(peopleRecordOf(ed)!.lairs[0].creatureId).toBe('c-123');
    const out = await settleWorld(ed, { parts: ['lairs'], factionSink: null, creatureSink: { resolve: async () => Promise.reject(new Error('offline')) } });
    expect(out.applied).toBe(true);
    expect(out.message).toMatch(/stat blocks not linked \(offline\)/);
    expect(peopleRecordOf(ed)!.lairs).toHaveLength(1);
    expect(peopleRecordOf(ed)!.lairs[0].creatureId).toBeUndefined();
  });

  it('a single society part replaces only its own items; town edits survive re-runs', async () => {
    const ed = await open();
    setPeopleRunner(fakeRunner());
    await settleWorld(ed, { settings: { seed: 2 }, factionSink: null, creatureSink: null });
    await ed.idle();
    const pin = peopleRecordOf(ed)!.settlements[0].pinId;
    // a hand edit on the town card's record
    const rec0 = peopleRecordOf(ed)!;
    await ed.patch('Edit town', [{ path: ['people'], value: { ...rec0, settlements: rec0.settlements.map((s, i) => (i === 0 ? { ...s, edits: { why: 'The salt road' } } : s)) } }]);
    const pinsBefore = ed.doc.pins.map((p) => p.id).sort();
    const roadsBefore = ed.doc.paths.filter((p) => p.id.startsWith('ppr')).map((p) => p.id);

    const out = await settleWorld(ed, { parts: ['religions'], factionSink: null });
    await ed.idle();
    expect(out.applied).toBe(true);
    expect(ed.history.snapshot().labels.at(-1)).toBe('Generate religions');
    expect(ed.doc.pins.map((p) => p.id).sort()).toEqual(pinsBefore);
    expect(ed.doc.paths.filter((p) => p.id.startsWith('ppr')).map((p) => p.id)).toEqual(roadsBefore);
    let rec = peopleRecordOf(ed)!;
    expect(rec.religions).toHaveLength(2);
    expect(rec.settlements[0].edits).toEqual({ why: 'The salt road' });
    expect(rec.religions[rec.settlements[0].faith!].name).toBe('The Tide Mother');

    await settleWorld(ed, { parts: ['settlements'], factionSink: null });
    await ed.idle();
    rec = peopleRecordOf(ed)!;
    expect(rec.settlements.find((s) => s.pinId === pin)!.edits).toEqual({ why: 'The salt road' });
    expect(rec.settlements.find((s) => s.pinId === pin)!.export).toBe('salt');
    expect(rec.lairs).toHaveLength(1);
    expect(rec.ruins).toHaveLength(1);
    expect(rec.tradeRoutes).toHaveLength(1);
  });

  it('heraldry off: no arms', async () => {
    const ed = await open();
    setPeopleRunner(fakeRunner());
    await settleWorld(ed, { settings: { heraldry: false }, factionSink: null, creatureSink: null });
    await ed.idle();
    const rec = peopleRecordOf(ed)!;
    expect(rec.kingdoms.every((k) => !k.arms)).toBe(true);
    expect(rec.settlements.every((s) => !s.arms)).toBe(true);
  });

  it('an engine result without society still settles (no S7 layers made)', async () => {
    const ed = await open();
    const base = fakeRunner();
    setPeopleRunner({ build: async (i, s) => ({ ...(await base.build(i, s)), society: undefined as never }) });
    const out = await settleWorld(ed, { factionSink: null });
    expect(out.applied, out.message).toBe(true);
    expect(peopleLayer(ed, 'tradeRoutes')).toBeUndefined();
    expect(peopleLayer(ed, 'lairs')).toBeUndefined();
    expect(peopleRecordOf(ed)!.religions).toEqual([]);
  });
});

describe('settleWorld (real engine)', () => {
  it('settles a plain land map with the sync runner', async () => {
    const ed = await open();
    const out = await settleWorld(ed, { settings: { seed: 11, kingdoms: 2 }, factionSink: null });
    await ed.idle();
    expect(out.applied, out.message).toBe(true);
    expect(out.counts.settlements).toBeGreaterThan(0);
    expect(out.counts.kingdoms).toBe(2);
    // one territory per traced ring
    expect(ed.doc.regions.filter((r) => r.level === 'kingdom').length).toBeGreaterThan(0);
    expect(ed.doc.regions.filter((r) => r.level === 'kingdom').length).toBe(ed.doc.people!.kingdoms.reduce((n, k) => n + k.regionIds.length, 0));
    // no land / height / water writes
    expect(ed.history.snapshot().labels).toEqual(['Settle the world']);
    const rec = peopleRecordOf(ed)!;
    expect(rec.settlements.length).toBe(out.counts.settlements);
    expect(peopleFactsForPin(ed, rec.settlements[0].pinId)?.title).toBe(rec.settlements[0].name);
  });
});
