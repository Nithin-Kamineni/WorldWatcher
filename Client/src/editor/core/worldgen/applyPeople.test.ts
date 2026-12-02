/** Plan 12 S6: the people stage against a real Editor - layers made, items written as ONE undo step,
 * a single generator replacing only its part (hand-made items kept), locked layers refused, the
 * record keyed by document ids, pin facts, factions, areas, and a real engine run. */
import { afterEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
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
  type FactionSink,
  type PeopleRunner,
} from './applyPeople';
import { normalizePeopleSettings } from './people/settings';
import type { Kingdom, PeopleResult, PeopleSettings, PlacedLabel } from './people/types';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

/** 1024 x 512 atlas map with land in [128, 896) x [64, 448). */
async function open(withLand = true): Promise<Editor> {
  const doc = createDocument({ mode: 'atlas', width: 1024, height: 512 });
  const ed = await Editor.open(
    { id: 'p1', name: 'World', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  if (withLand) {
    const land = ed.rasterFor('land');
    const x0 = Math.round(128 * land.scale);
    const y0 = Math.round(64 * land.scale);
    const w = Math.round(768 * land.scale);
    const h = Math.round(384 * land.scale);
    land.writeRegion(x0, y0, w, h, new Uint8Array(w * h).fill(255));
  }
  return ed;
}

const sq = (x: number, y: number, s: number) => [x, y, x + s, y, x + s, y + s, x, y + s];

function kingdom(i: number, x: number, name: string, capital: string): Kingdom {
  return {
    rings: i === 0 ? [sq(x, 100, 200), sq(x + 20, 360, 40)] : [sq(x, 100, 200)],
    name,
    colour: i === 0 ? '#aa3322' : '#2244aa',
    area: 1000 + i,
    cx: x + 100,
    cy: 200,
    capital,
    culture: 0,
    provinces: [
      { rings: [sq(x, 100, 100)], name: `${name} North`, colour: '#aa3322', area: 500, cx: x + 50, cy: 150 },
      { rings: [sq(x + 100, 100, 100)], name: `${name} South`, colour: '#aa3322', area: 500, cx: x + 150, cy: 150 },
    ],
  };
}

/** A hand-made result: `kingdoms` kingdoms side by side. */
function fakeResult(settings: Partial<PeopleSettings>, kingdoms = 2): PeopleResult {
  const s = normalizePeopleSettings(settings);
  const ks = Array.from({ length: kingdoms }, (_, i) => kingdom(i, 150 + i * 230, ['Asterra', 'Varn', 'Esk', 'Ruth'][i] ?? `K${i}`, i === 0 ? 's0' : 's1'));
  const lab = (kind: PlacedLabel['kind'], ref: string, text: string, x: number, y: number, tier: number): PlacedLabel => ({ kind, ref, text, x, y, size: 20, tier, ...(kind === 'kingdom' ? { spline: [-40, 0, 0, -5, 40, 0] } : {}) });
  return {
    settings: s,
    settlements: [
      { id: 's0', x: 200, y: 150, tier: 'capital', reason: 'harbour', population: 41234, port: true, name: 'Harrowford', culture: 0, kingdom: 0, province: 0, score: 0.9 },
      { id: 's1', x: 420, y: 160, tier: 'city', reason: 'confluence', population: 12000, port: false, name: 'Kell', culture: 0, kingdom: 1, province: 1, score: 0.8 },
      { id: 's2', x: 300, y: 260, tier: 'village', reason: 'ford', population: 420, port: false, name: 'Ditch', culture: 0, kingdom: 0, province: 1, score: 0.4 },
    ],
    roads: [{ id: 'r0', points: [200, 150, 300, 260, 420, 160], class: 'road', from: 's0', to: 's1' }],
    seaLanes: [{ id: 'l0', points: [130, 150, 100, 300, 130, 420], from: 's0', to: 's0' }],
    strongholds: [{ id: 'h0', x: 380, y: 200, kind: 'castle', reason: 'pass', name: 'Gravewatch', kingdom: 1 }],
    kingdoms: ks,
    cultures: [{ rings: [sq(140, 90, 600)], name: 'Valdic lands', colour: '#558855', area: 9000, cx: 400, cy: 300, language: 'Valdic', hx: 300, hy: 200 }],
    landmarks: [{ id: 'm0', x: 600, y: 300, kind: 'ruins', tier: 3, name: 'Old Kelm', why: 'on the old road' }],
    labels: [
      ...ks.map((k, i) => lab('kingdom', `k${i}`, k.name, k.cx, k.cy, 1)),
      lab('province', 'k0p0', 'Asterra North', 200, 150, 2),
      lab('culture', 'c0', 'Valdic', 400, 300, 2),
      lab('capital', 's0', 'Harrowford', 200, 140, 3),
      lab('city', 's1', 'Kell', 420, 150, 3),
      lab('village', 's2', 'Ditch', 300, 250, 5),
      lab('stronghold', 'h0', 'Gravewatch', 380, 190, 4),
      lab('landmark', 'm0', 'Old Kelm', 600, 290, 4),
    ],
    timings: [{ id: 'settlements', ms: 1 }],
  };
}

function fakeRunner(kingdoms: () => number = () => 2): PeopleRunner & { calls: Array<Partial<PeopleSettings>> } {
  const calls: Array<Partial<PeopleSettings>> = [];
  return {
    calls,
    async build(_input, settings) {
      calls.push(settings);
      return fakeResult(settings, settings.kingdoms ?? kingdoms());
    },
  };
}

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
    expect(out.counts).toMatchObject({ settlements: 3, roads: 1, seaLanes: 1, strongholds: 1, kingdoms: 2, provinces: 4, cultures: 1, landmarks: 1, labels: 9 });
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
    expect(pins).toHaveLength(5);
    expect(pins.every((p) => !('name' in p) && !p.link)).toBe(true);
    expect(pins.find((p) => p.layer === peopleLayer(ed, 'landmarks')!.id)).toMatchObject({ glyph: 'ruins', tier: 3 });
    expect(pins.filter((p) => p.layer === peopleLayer(ed, 'settlements')!.id).map((p) => p.glyph).sort()).toEqual(['city', 'city', 'town']);
    expect(ed.doc.paths.map((p) => p.layer).sort()).toEqual([peopleLayer(ed, 'roads')!.id, peopleLayer(ed, 'seaLanes')!.id].sort());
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
