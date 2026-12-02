/** Plan 12 S6: the people generator commands - what they declare they write, argument handling
 * (settings mapping, parts, areas incl. 'selection'), one undo step per batch, people.info. The
 * engine is faked: applyPeople.test.ts covers the writes. */
import { afterEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { setPeopleRunner, syncPeopleRunner, type PeopleRunner } from '../worldgen/applyPeople';
import { normalizePeopleSettings } from '../worldgen/people/settings';
import type { PeopleInput, PeopleResult, PeopleSettings } from '../worldgen/people/types';
import { createAutomationRegistry } from './index';
import { resolvePeopleArea } from './peopleCommands';
import { fakeRunner } from '../worldgen/peopleFixtures';

const api: ProjectApi = { saveDocument: async () => ({ revision: 2 }), missingTiles: async () => [], putTile: async () => undefined, fetchTiles: async () => new Map() };

async function open(): Promise<Editor> {
  const ed = await Editor.open(
    { id: 'p1', name: 'World', revision: 1, document: createDocument({ mode: 'atlas', width: 1024, height: 512 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  const land = ed.rasterFor('land');
  const w = Math.round(1024 * land.scale);
  const h = Math.round(512 * land.scale);
  land.writeRegion(0, 0, w, h, new Uint8Array(w * h).fill(255));
  return ed;
}

const sq = (x: number, y: number, s: number) => [x, y, x + s, y, x + s, y + s, x, y + s];

/** One kingdom, one town - enough to see what each command asked for. */
function recorder(): PeopleRunner & { calls: Array<{ input: PeopleInput; settings: Partial<PeopleSettings> }> } {
  const calls: Array<{ input: PeopleInput; settings: Partial<PeopleSettings> }> = [];
  return {
    calls,
    async build(input, settings): Promise<PeopleResult> {
      calls.push({ input, settings });
      return {
        settings: normalizePeopleSettings(settings),
        settlements: [{ id: 's0', x: 300, y: 200, tier: 'town', reason: 'ford', population: 900, port: false, name: 'Wade', culture: 0, kingdom: 0, province: -1, score: 0.5 }],
        roads: [{ id: 'r0', points: [300, 200, 500, 300], class: 'track', from: 's0', to: 's0' }],
        seaLanes: [],
        strongholds: [],
        kingdoms: [{ rings: [sq(200, 100, 300)], name: 'Ost', colour: '#884422', area: 10, cx: 350, cy: 250, capital: 's0', culture: 0, provinces: [] }],
        cultures: [{ rings: [sq(200, 100, 300)], name: 'Ostic lands', colour: '#448844', area: 10, cx: 350, cy: 250, language: 'Ostic', hx: 300, hy: 200 }],
        landmarks: [{ id: 'm0', x: 400, y: 300, kind: 'grove', tier: 2, name: 'Elderwood', why: 'old forest' }],
        labels: [{ kind: 'kingdom', ref: 'k0', text: 'Ost', x: 350, y: 250, size: 30, tier: 1 }],
        timings: [],
        society: { economy: [], tradeRoutes: [], religions: [], heresies: [], fronts: [], lairs: [], ruins: [], kingdoms: [] },
      };
    },
  };
}

const host = (ed: Editor) => ({ editor: () => ed, viewSize: () => ({ width: 800, height: 600 }) }) as never;

afterEach(() => setPeopleRunner(syncPeopleRunner));

describe('people commands', () => {
  const registry = createAutomationRegistry();

  it('declare what they write; people.info writes nothing; none writes land', () => {
    expect(registry.writesOf('people.generate')).toEqual(['territories', 'pins', 'paths', 'labels', 'layers']);
    expect(registry.writesOf('kingdoms.generate', {})).toEqual(['territories', 'labels', 'layers']);
    expect(registry.writesOf('kingdoms.generate', { labels: false })).toEqual(['territories', 'layers']);
    expect(registry.writesOf('settlements.generate', {})).toEqual(['pins', 'labels', 'layers']);
    expect(registry.writesOf('roads.generate', {})).toEqual(['paths', 'layers']);
    expect(registry.writesOf('roads.generate', { strongholds: true })).toContain('pins');
    expect(registry.writesOf('landmarks.generate')).toEqual(['pins', 'labels', 'layers']);
    expect(registry.writesOf('cultures.generate')).toEqual(['territories', 'labels', 'layers']);
    expect(registry.writesOf('people.info')).toEqual([]);
    for (const n of ['people.generate', 'kingdoms.generate', 'settlements.generate', 'roads.generate', 'landmarks.generate', 'cultures.generate']) {
      const w = registry.writesOf(n, {}) ?? [];
      for (const bad of ['land', 'elevation', 'water']) expect(w, n).not.toContain(bad);
    }
    const desc = registry.schema().find((c) => c.name === 'kingdoms.generate')!.description;
    expect(desc).toMatch(/Never touches land/);
  });

  it('kingdoms.generate maps its arguments, writes only kingdoms, one undo step', async () => {
    const ed = await open();
    const rec = recorder();
    setPeopleRunner(rec);
    const res = await registry.runBatch(host(ed), [{ name: 'kingdoms.generate', args: { count: 4, provinces: 0, follow: ['rivers'], factions: false, seed: 9 } }], { label: 'test' });
    expect(res.ok, res.error).toBe(true);
    expect(res.steps).toBe(1);
    expect(rec.calls[0].settings).toMatchObject({ kingdoms: 4, provinces: 0, followRidges: false, followRivers: true, factions: false, seed: 9 });
    expect(ed.doc.regions.map((r) => r.level)).toEqual(['kingdom']);
    expect(ed.doc.pins).toHaveLength(0);
    expect(ed.doc.paths).toHaveLength(0);
    expect(ed.doc.labels.map((l) => l.text)).toEqual(['Ost']);
    const r = res.results[0].result as { counts: { kingdoms: number } };
    expect(r.counts.kingdoms).toBe(1);
  });

  it('the other generators write their own part', async () => {
    const ed = await open();
    setPeopleRunner(recorder());
    const run = (name: string, args: Record<string, unknown> = {}) => registry.runBatch(host(ed), [{ name, args }], { label: 'test' });
    expect((await run('settlements.generate', { density: 1.5 })).ok).toBe(true);
    expect(ed.doc.pins).toHaveLength(1);
    expect((await run('roads.generate')).ok).toBe(true);
    expect(ed.doc.paths).toHaveLength(1);
    expect((await run('landmarks.generate', { tier: 3, kinds: ['grove'] })).ok).toBe(true);
    expect(ed.doc.pins).toHaveLength(2);
    expect((await run('cultures.generate', { count: 2 })).ok).toBe(true);
    expect(ed.doc.regions).toHaveLength(1);
    const info = (await run('people.info')).results[0].result as { settled: boolean; summary: string; kingdoms: unknown[]; counts: { settlements: number; landmarks: number } };
    expect(info.settled).toBe(true);
    expect(info.counts).toMatchObject({ settlements: 1, landmarks: 1 });
    expect(info.summary).toMatch(/1 settlement/);
  });

  it('landmarks.generate turns landmarks on when the map had none', async () => {
    const ed = await open();
    const rec = recorder();
    setPeopleRunner(rec);
    await registry.runBatch(host(ed), [{ name: 'landmarks.generate', args: {} }], { label: 'test' });
    expect(rec.calls[0].settings.landmarks).toBe(5);
  });

  it('areas: polygons, selection, and bad input', async () => {
    const ed = await open();
    const rec = recorder();
    setPeopleRunner(rec);
    const res = await registry.runBatch(host(ed), [{ name: 'settlements.generate', args: { area: sq(100, 100, 400) } }], { label: 'test' });
    expect(res.ok, res.error).toBe(true);
    expect(rec.calls[0].input.area).toEqual(sq(100, 100, 400));

    expect(() => resolvePeopleArea(ed, [1, 2, 3])).toThrow(/at least 3 points/);
    expect(() => resolvePeopleArea(ed, 'selection')).toThrow(/Nothing is selected/);
    ed.selection.set([
      [
        { x: 10, y: 10 },
        { x: 20, y: 10 },
        { x: 20, y: 20 },
      ],
      [
        { x: 100, y: 100 },
        { x: 300, y: 100 },
        { x: 300, y: 300 },
        { x: 100, y: 300 },
      ],
    ]);
    expect(resolvePeopleArea(ed, 'selection')).toEqual([100, 100, 300, 100, 300, 300, 100, 300]);
    expect(resolvePeopleArea(ed, undefined)).toBeNull();
    const bad = await registry.runBatch(host(ed), [{ name: 'kingdoms.generate', args: { area: 'everywhere' } }], { label: 'test' });
    expect(bad.ok).toBe(false);
  });

  it('people.info on a map never settled', async () => {
    const ed = await open();
    const res = await registry.runBatch(host(ed), [{ name: 'people.info', args: {} }], { label: 'test' });
    expect(res.results[0].result).toEqual({ settled: false });
  });
});

describe('people commands (Plan 12 S7)', () => {
  const registry = createAutomationRegistry();
  const run = (ed: Editor, name: string, args: Record<string, unknown> = {}) => registry.runBatch(host(ed), [{ name, args }], { label: 'test' });

  it('declare what they write; the reads write nothing', () => {
    expect(registry.writesOf('trade.generate')).toEqual(['paths', 'layers']);
    expect(registry.writesOf('religions.generate')).toEqual(['territories', 'layers']);
    expect(registry.writesOf('lairs.generate')).toEqual(['pins', 'territories', 'layers']);
    expect(registry.writesOf('ruins.generate')).toEqual(['pins', 'layers']);
    expect(registry.writesOf('town.setFact')).toEqual(['pins']);
    expect(registry.writesOf('town.info')).toEqual([]);
    expect(registry.writesOf('heraldry.get')).toEqual([]);
  });

  it('each generator writes only its own part and maps its settings', async () => {
    const ed = await open();
    const rec = fakeRunner();
    setPeopleRunner(rec);
    expect((await run(ed, 'settlements.generate')).ok).toBe(true);
    const pins0 = ed.doc.pins.length;
    const t = await run(ed, 'trade.generate', { seed: 4 });
    expect(t.ok, t.error).toBe(true);
    expect(rec.calls.at(-1)).toMatchObject({ trade: true, seed: 4 });
    expect(ed.doc.paths.every((p) => p.id.startsWith('ppt'))).toBe(true);
    expect(ed.doc.paths.length).toBe(1);
    expect(ed.doc.pins.length).toBe(pins0);
    expect((await run(ed, 'religions.generate', { count: 2 })).ok).toBe(true);
    expect(rec.calls.at(-1)!.religions).toBe(2);
    expect(ed.doc.regions.filter((r) => r.id.startsWith('ppf')).length).toBe(2);
    expect((await run(ed, 'lairs.generate', { density: 2 })).ok).toBe(true);
    expect(rec.calls.at(-1)!.lairs).toBe(2);
    expect(ed.doc.pins.filter((p) => p.id.startsWith('ppx'))).toHaveLength(1);
    expect(ed.doc.regions.filter((r) => r.id.startsWith('ppy'))).toHaveLength(1);
    expect((await run(ed, 'ruins.generate')).ok).toBe(true);
    expect(rec.calls.at(-1)!.ruins).toBe(1);
    expect(ed.doc.pins.filter((p) => p.id.startsWith('ppu'))).toHaveLength(1);

    const info = (await run(ed, 'people.info')).results[0].result as { counts: Record<string, number>; summary: string };
    expect(info.counts).toMatchObject({ tradeRoutes: 1, religions: 2, lairs: 1, ruins: 1, heresies: 1 });
    expect(info.summary).toMatch(/2 religions, 1 trade route, 1 lair, 1 ruin/);
  });

  it('town.info / town.setFact / heraldry.get', async () => {
    const ed = await open();
    setPeopleRunner(fakeRunner());
    expect((await run(ed, 'people.generate', { seed: 3, factions: false })).ok).toBe(true);
    const byName = await run(ed, 'town.info', { name: 'harrowford' });
    expect(byName.ok, byName.error).toBe(true);
    const card = byName.results[0].result as { pinId: string; facts: Array<{ key: string; value: string }> };
    expect(card.facts.find((f) => f.key === 'export')!.value).toBeTruthy();

    const steps = ed.history.snapshot().labels.length;
    const set = await run(ed, 'town.setFact', { pinId: card.pinId, key: 'why', value: 'The old salt road' });
    expect(set.ok, set.error).toBe(true);
    expect(set.results[0].result).toMatchObject({ changed: true, fact: { value: 'The old salt road', edited: true } });
    expect(ed.history.snapshot().labels.length).toBe(steps + 1);
    const reset = await run(ed, 'town.setFact', { pinId: card.pinId, key: 'why', value: null });
    expect(reset.results[0].result).toMatchObject({ changed: true, fact: { edited: false } });
    expect((await run(ed, 'town.setFact', { pinId: 'nope', key: 'why', value: 'x' })).ok).toBe(false);
    expect((await run(ed, 'town.info', { name: 'Atlantis' })).ok).toBe(false);

    const k = await run(ed, 'heraldry.get', { kingdom: 'asterra' });
    expect(k.ok, k.error).toBe(true);
    const arms = k.results[0].result as { name: string; blazon: string | null; arms: unknown };
    expect(arms.name).toBe('Asterra');
    expect(typeof arms.blazon).toBe('string');
    const town = await run(ed, 'heraldry.get', { pinId: card.pinId });
    expect((town.results[0].result as { arms: unknown }).arms).toBeTruthy();
    expect((await run(ed, 'heraldry.get', {})).ok).toBe(false);
  });
});
