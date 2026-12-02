/** Plan 12 S7 (NM8): the society stage - determinism, ONE golden (`societyFingerprint`), S6 untouched,
 * and the structural rules (an economy per settlement, plausible exports, routes on the net,
 * religions over the land, lairs on fitting terrain away from towns, dragon names by age, ruins away
 * from the living, demographics monotone, settings). */
import { describe, expect, it } from 'vitest';
import { BIOME_IDS } from '../biomes';
import { buildPeople, peopleFingerprint, societyFingerprint } from './build';
import { cellAt, cellDist, makeGrid } from './grid';
import { synth } from './peopleTestWorld';
import { landStatsOf, normalizePeopleSettings, PEOPLE_DEFAULTS } from './settings';
import { demographicsFor, GOOD_INFO, GOODS, LAIR_CREATURES, surveyRadius } from './society';
import type { PeopleInput, PeopleResult } from './types';

const B = (id: (typeof BIOME_IDS)[number]): number => BIOME_IDS.indexOf(id);
const FLAT_SETTINGS = { seed: 7, kingdoms: 4, landmarks: 40, landmarkTier: 5 as const };
const S6_GOLDEN = '5a13a2d6:1qhs';
const SOCIETY_STAGES = ['economy', 'trade', 'faiths', 'lairs', 'ruins'];

let cached: { inp: PeopleInput; r: PeopleResult } | null = null;
function flatRun(): { inp: PeopleInput; r: PeopleResult } {
  if (!cached) {
    const inp = synth();
    cached = { inp, r: buildPeople(inp, FLAT_SETTINGS) };
  }
  return cached;
}

const societyMs = (r: PeopleResult): number => r.timings.filter((t) => SOCIETY_STAGES.includes(t.id)).reduce((a, t) => a + t.ms, 0);

describe('society stage', () => {
  it('is deterministic, matches its golden, and leaves S6 untouched', () => {
    const { r } = flatRun();
    const again = buildPeople(synth(), FLAT_SETTINGS);
    expect(societyFingerprint(again)).toBe(societyFingerprint(r));
    expect(societyFingerprint(r)).toBe('043fbbb7:1q6x');
    // S6's golden does not move, whatever the S7 settings say
    expect(peopleFingerprint(r)).toBe(S6_GOLDEN);
    const off = buildPeople(synth(), { ...FLAT_SETTINGS, religions: 0, trade: false, lairs: 0, ruins: 0, heraldry: false });
    expect(peopleFingerprint(off)).toBe(S6_GOLDEN);
    expect(off.society.tradeRoutes.length).toBe(0);
    expect(off.society.religions.length).toBe(0);
    expect(off.society.lairs.length).toBe(0);
    expect(off.society.ruins.length).toBe(0);
    expect(off.society.economy.every((e) => e.faith === -1 && e.trade.length === 0)).toBe(true);
    // every stage reports, with the ids the editor maps to progress rows
    for (const id of SOCIETY_STAGES) expect(r.timings.some((t) => t.id === id)).toBe(true);
  });

  it('runs the society stage within budget', () => {
    const { r } = flatRun();
    const ms = societyMs(r);
    console.log(`[society] synth 256x128, ${r.settlements.length} settlements: ${r.timings.filter((t) => SOCIETY_STAGES.includes(t.id)).map((t) => `${t.id} ${t.ms.toFixed(1)}`).join(', ')} = ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(300);
  });

  it('gives every settlement an economy with plausible exports and imports', () => {
    const { inp, r } = flatRun();
    const g = makeGrid(inp);
    const R = surveyRadius(g) + 1;
    const eco = r.society.economy;
    expect(eco.length).toBe(r.settlements.length);
    expect(GOODS.length).toBe(Object.keys(GOOD_INFO).length);
    for (const gd of GOODS) expect(GOOD_INFO[gd].id).toBe(gd);
    eco.forEach((e, k) => {
      const st = r.settlements[k];
      expect(e.settlement).toBe(st.id);
      expect(GOOD_INFO[e.export]).toBeDefined();
      expect(e.imports.length).toBeGreaterThanOrEqual(1);
      expect(e.imports.length).toBeLessThanOrEqual(3);
      expect(e.imports).not.toContain(e.export);
      expect(new Set(e.imports).size).toBe(e.imports.length);
      expect(e.wealth).toBeGreaterThanOrEqual(0);
      expect(e.wealth).toBeLessThanOrEqual(1);
      if (e.export === 'cloth' || e.export === 'tools') {
        expect(e.exportSource).toBeNull();
        expect(['capital', 'city']).toContain(st.tier);
        return;
      }
      expect(e.exportSource).not.toBeNull();
      const src = e.exportSource!;
      expect(src.what.length).toBeGreaterThan(3);
      const sc = cellAt(g, src.x, src.y);
      expect(cellDist(g, cellAt(g, st.x, st.y), sc)).toBeLessThanOrEqual(R);
      if (e.export === 'timber') expect(inp.forest[sc]).toBeGreaterThanOrEqual(150);
      if (e.export === 'grain') expect(inp.soil[sc]).toBeGreaterThanOrEqual(110);
      if (e.export === 'fish') {
        let water = false;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (inp.land[sc + dy * g.w + dx] !== 1) water = true;
        expect(water).toBe(true);
      }
      if (['silver', 'gold', 'iron', 'copper', 'tin', 'coal', 'gems', 'mithril', 'adamantine'].includes(e.export)) expect(inp.deposits.some((d) => d.ore === e.export && d.x === src.x && d.y === src.y)).toBe(true);
    });
    // the synth world is temperate farmland with forests and coasts
    const exports = new Set(eco.map((e) => e.export));
    for (const gd of ['grain', 'fish', 'timber']) expect(exports.has(gd as never)).toBe(true);
    for (const gd of ['spices', 'pearls', 'silk']) expect(exports.has(gd as never)).toBe(false);
  });

  it('lays trade routes between real settlements along the net', () => {
    const { inp, r } = flatRun();
    const g = makeGrid(inp);
    const byId = new Map(r.settlements.map((s, k) => [s.id, k]));
    const routes = r.society.tradeRoutes;
    expect(routes.length).toBeGreaterThan(5);
    const majors = r.settlements.filter((s) => s.tier !== 'village').length;
    expect(routes.length).toBeLessThanOrEqual(3 * majors);
    const out = new Map<string, number>();
    for (const t of routes) {
      const a = byId.get(t.from)!;
      const b = byId.get(t.to)!;
      expect(a).toBeDefined();
      expect(b).toBeDefined();
      expect(a).not.toBe(b);
      expect(r.settlements[a].tier).not.toBe('village');
      expect(r.settlements[b].tier).not.toBe('village');
      out.set(t.from, (out.get(t.from) ?? 0) + 1);
      expect(t.good).toBe(r.society.economy[a].export);
      expect(r.society.economy[b].imports).toContain(t.good);
      if (t.back) expect(r.society.economy[a].imports).toContain(t.back);
      expect(t.days).toBeGreaterThanOrEqual(1);
      expect(t.km).toBeGreaterThan(0);
      expect([1, 2, 3]).toContain(t.volume);
      // starts at the exporter, ends at the importer
      expect(cellDist(g, cellAt(g, t.points[0], t.points[1]), cellAt(g, r.settlements[a].x, r.settlements[a].y))).toBeLessThanOrEqual(1.5);
      const n = t.points.length;
      expect(cellDist(g, cellAt(g, t.points[n - 2], t.points[n - 1]), cellAt(g, r.settlements[b].x, r.settlements[b].y))).toBeLessThanOrEqual(1.5);
      if (t.by === 'road' && !r.seaLanes.length) {
        // (roads only) every sample on land
        for (let k = 2; k < n; k += 2) {
          for (let s = 0; s <= 8; s++) {
            const x = t.points[k - 2] + ((t.points[k] - t.points[k - 2]) * s) / 8;
            const y = t.points[k - 1] + ((t.points[k + 1] - t.points[k - 1]) * s) / 8;
            expect(inp.land[cellAt(g, x, y)]).toBe(1);
          }
        }
      }
      expect(r.society.economy[a].trade.some((x) => x.with === t.to && x.good === t.good && x.dir === 'out')).toBe(true);
      expect(r.society.economy[b].trade.some((x) => x.with === t.from && x.good === t.good && x.dir === 'in')).toBe(true);
    }
    for (const v of out.values()) expect(v).toBeLessThanOrEqual(2);
    // villages (only on a small map) feed a town, never a route of their own
    const small = buildPeople(synth({ kmPerPx: 0.4 }), { seed: 1, kingdoms: 1 });
    const sId = new Map(small.settlements.map((s, k) => [s.id, k]));
    const villages = small.settlements.map((s, k) => [s, k] as const).filter(([s]) => s.tier === 'village');
    expect(villages.length).toBeGreaterThan(0);
    expect(villages.some(([, k]) => small.society.economy[k].trade.length > 0)).toBe(true);
    for (const [, k] of villages) for (const x of small.society.economy[k].trade) expect(small.settlements[sId.get(x.with)!].tier).not.toBe('village');
    for (const t of small.society.tradeRoutes) expect(small.settlements[sId.get(t.from)!].tier).not.toBe('village');
  });

  it('keeps road routes on land when there are no sea lanes, and copes with no net at all', () => {
    const r = buildPeople(synth(), { ...FLAT_SETTINGS, seaLanes: false });
    expect(r.society.tradeRoutes.length).toBeGreaterThan(0);
    expect(r.society.tradeRoutes.every((t) => t.by === 'road')).toBe(true);
    const none = buildPeople(synth(), { ...FLAT_SETTINGS, roads: false, seaLanes: false });
    expect(none.society.tradeRoutes.length).toBe(0);
    expect(none.society.economy.length).toBe(none.settlements.length);
  });

  it('derives demographics monotone in population, and kingdom stats', () => {
    const pops = [50, 300, 1000, 4000, 20000, 60000, 150000];
    for (const tier of ['village', 'town', 'city', 'capital'] as const)
      for (const w of [0, 0.5, 1]) {
        let prev = demographicsFor(0, tier, w, 2, 1);
        for (const p of pops) {
          const d = demographicsFor(p, tier, w, 2, 1);
          for (const key of ['soldiers', 'inns', 'temples', 'casters'] as const) expect(d[key]).toBeGreaterThanOrEqual(prev[key]);
          prev = d;
        }
      }
    const v = demographicsFor(300, 'village', 0.3, 0, 1);
    expect(v.inns).toBeLessThanOrEqual(1);
    expect(v.temples).toBe(1);
    expect(v.casters).toBe(0);
    expect(demographicsFor(60000, 'capital', 0.5, 0, 0).soldiers).toBeGreaterThan(demographicsFor(60000, 'city', 0.5, 0, 0).soldiers);
    const { r } = flatRun();
    r.society.economy.forEach((e, k) => expect(e.demographics.population).toBe(r.settlements[k].population));
    expect(r.society.kingdoms.length).toBe(r.kingdoms.length);
    r.society.kingdoms.forEach((ks, kg) => {
      const pop = r.settlements.filter((s) => s.kingdom === kg).reduce((a, s) => a + s.population, 0);
      expect(ks.population).toBe(pop);
      expect(ks.soldiers).toBeGreaterThan(0);
      expect(ks.chiefExport).not.toBeNull();
      expect(ks.faith).toBeGreaterThanOrEqual(0);
    });
  });

  it('spreads religions over the land, with heresies and fronts that make sense', () => {
    const { inp, r } = flatRun();
    const so = r.society;
    expect(so.religions.length).toBe(PEOPLE_DEFAULTS.religions);
    const ids = new Set([...r.settlements.map((s) => s.id), ...r.landmarks.map((l) => l.id)]);
    const deities = so.religions.map((x) => x.deity);
    expect(new Set(deities).size).toBe(deities.length);
    let area = 0;
    for (const rel of so.religions) {
      expect(rel.name).toBe(rel.deity);
      expect(rel.deity).toMatch(/^The [A-Z]/);
      expect(rel.rings.length).toBeGreaterThan(0);
      expect(rel.holySites.length).toBeGreaterThan(0);
      for (const h of rel.holySites) expect(ids.has(h)).toBe(true);
      area += rel.area;
    }
    // religions cover the land (lakes are counted too)
    expect(area).toBeGreaterThanOrEqual(0.95 * (landStatsOf(inp).km2 ?? 0));
    expect(so.economy.every((e) => e.faith >= 0 && e.faith < so.religions.length)).toBe(true);
    for (const h of so.heresies) {
      expect(h.religion).toBeGreaterThanOrEqual(0);
      expect(h.settlements.length).toBeGreaterThan(0);
      for (const sid of h.settlements) {
        const k = r.settlements.findIndex((s) => s.id === sid);
        expect(so.economy[k].faith).toBe(h.religion);
        expect(so.economy[k].heresy).toBe(so.heresies.indexOf(h));
      }
    }
    for (const f of so.fronts) {
      expect(f.religion).not.toBe(f.into);
      const k = r.settlements.findIndex((s) => s.id === f.settlement);
      expect(so.economy[k].faith).toBe(f.into);
    }
    // never more religions than settlements, 0 = none
    expect(buildPeople(synth(), { ...FLAT_SETTINGS, religions: 6 }).society.religions.length).toBe(6);
  });

  it('puts lairs on fitting terrain away from towns, with exact 5e names', () => {
    const inp = synth();
    const r = buildPeople(inp, { ...FLAT_SETTINGS, lairs: 3 });
    const g = makeGrid(inp);
    expect(r.society.lairs.length).toBeGreaterThan(0);
    const names = new Set([...r.settlements.map((s) => s.name), ...r.landmarks.map((l) => l.name), ...r.strongholds.map((s) => s.name)]);
    for (const l of r.society.lairs) {
      const c = cellAt(g, l.x, l.y);
      expect(inp.land[c]).toBe(1);
      expect(names.has(l.name)).toBe(false);
      for (const s of r.settlements) expect(cellDist(g, c, cellAt(g, s.x, s.y))).toBeGreaterThanOrEqual(2);
      expect(l.range.length).toBeGreaterThanOrEqual(32);
      expect(l.why.length).toBeGreaterThan(10);
      const defs = LAIR_CREATURES[l.terrain as keyof typeof LAIR_CREATURES];
      expect(defs).toBeDefined();
      if (l.terrain === 'desert') expect(inp.biome[c]).toBe(B('desert'));
      if (l.terrain === 'volcano') expect(inp.volcanoes.some((v) => cellDist(g, c, cellAt(g, v.x, v.y)) <= 1.5)).toBe(true);
      if (l.terrain === 'mountains') expect(inp.elevM[c] >= 2200 || inp.biome[c] === B('alpine')).toBe(true);
      if (l.terrain === 'old forest') expect(inp.forest[c]).toBeGreaterThanOrEqual(200);
      if (l.age) {
        const colour = l.creature.family.split(' ')[0];
        expect(defs.some((d) => d.dragon && d.kind === colour)).toBe(true);
        const C = colour[0].toUpperCase() + colour.slice(1);
        const expected = { wyrmling: `${C} Dragon Wyrmling`, young: `Young ${C} Dragon`, adult: `Adult ${C} Dragon`, ancient: `Ancient ${C} Dragon` }[l.age];
        expect(l.creature.name).toBe(expected);
        expect(l.rangeKm).toBe({ wyrmling: 15, young: 30, adult: 80, ancient: 160 }[l.age]);
      } else {
        expect(defs.some((d) => !d.dragon && d.kind === l.creature.name)).toBe(true);
        expect(l.rangeKm).toBeGreaterThanOrEqual(10);
        expect(l.rangeKm).toBeLessThanOrEqual(60);
      }
    }
    // a red dragon (or a fire giant / chimera) holds the volcano
    expect(r.society.lairs.some((l) => l.terrain === 'volcano')).toBe(true);
    // density scales with the setting
    expect(buildPeople(synth(), { ...FLAT_SETTINGS, lairs: 1 }).society.lairs.length).toBeLessThanOrEqual(r.society.lairs.length);
  });

  it('keeps ancient dragons rare on a globe and their ranges wider than they are tall at latitude', () => {
    const inp = synth({ sphere: true, canvasW: 8192 });
    const r = buildPeople(inp, { seed: 3, kingdoms: 2 });
    const dragons = r.society.lairs.filter((l) => l.age);
    expect(dragons.length).toBeGreaterThan(0);
    expect(dragons.filter((l) => l.age === 'ancient').length).toBeLessThanOrEqual(Math.ceil(dragons.length * 0.4));
    for (const l of r.society.lairs) {
      let x0 = Infinity;
      let x1 = -Infinity;
      let y0 = Infinity;
      let y1 = -Infinity;
      for (let k = 0; k < l.range.length; k += 2) {
        x0 = Math.min(x0, l.range[k]);
        x1 = Math.max(x1, l.range[k]);
        y0 = Math.min(y0, l.range[k + 1]);
        y1 = Math.max(y1, l.range[k + 1]);
      }
      expect(x1 - x0).toBeGreaterThanOrEqual((y1 - y0) * 0.99);
    }
  });

  it('places ruins a day or more from the living, each with a reason', () => {
    const { inp, r } = flatRun();
    const g = makeGrid(inp);
    const ruins = r.society.ruins;
    expect(ruins.length).toBe(Math.min(60, Math.max(1, Math.round(r.settlements.length / 8))));
    const used = new Set([...r.settlements.map((s) => s.name), ...r.landmarks.map((l) => l.name), ...r.strongholds.map((s) => s.name), ...r.society.lairs.map((l) => l.name)]);
    const names = new Set<string>();
    for (const u of ruins) {
      const c = cellAt(g, u.x, u.y);
      expect(inp.land[c]).toBe(1);
      for (const s of r.settlements) expect(cellDist(g, c, cellAt(g, s.x, s.y))).toBeGreaterThanOrEqual(2);
      expect(['river-moved', 'climate-dried', 'mine-exhausted', 'kingdom-fell', 'plague', 'war', 'volcano', 'flood']).toContain(u.reason);
      expect(u.why.length).toBeGreaterThan(10);
      expect(u.yearsAgo).toBeGreaterThan(0);
      expect(used.has(u.name)).toBe(false);
      expect(names.has(u.name)).toBe(false);
      names.add(u.name);
    }
    expect(new Set(ruins.map((u) => u.reason)).size).toBeGreaterThan(1);
    expect(buildPeople(synth(), { ...FLAT_SETTINGS, ruins: 0 }).society.ruins.length).toBe(0);
  });

  it('runs on a map without km', () => {
    const r = buildPeople(synth({ kmPerPx: null }), { seed: 7, kingdoms: 4 });
    expect(r.society.economy.length).toBe(r.settlements.length);
    expect(r.society.lairs.length).toBeGreaterThan(0);
    expect(r.society.ruins.length).toBeGreaterThan(0);
  });

  it('normalises the S7 settings', () => {
    const d = normalizePeopleSettings(null);
    expect(d.religions).toBe(3);
    expect(d.trade).toBe(true);
    expect(d.lairs).toBe(1);
    expect(d.ruins).toBe(1);
    expect(d.heraldry).toBe(true);
    const s = normalizePeopleSettings({ religions: 9.4, lairs: 7, ruins: -2, trade: 'yes' as never, heraldry: false });
    expect(s.religions).toBe(6);
    expect(s.lairs).toBe(3);
    expect(s.ruins).toBe(0);
    expect(s.trade).toBe(true);
    expect(s.heraldry).toBe(false);
    expect(normalizePeopleSettings({ religions: -1 }).religions).toBe(0);
    expect(normalizePeopleSettings({ lairs: 0.5 }).lairs).toBe(0.5);
  });
});
