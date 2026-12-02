/** Plan 12 S6: the people stage - determinism, ONE golden for the whole stage, and the structural
 * rules (on land, nesting, roads off the sea, lanes off the land, unique names, labels apart, tiers,
 * globe wrap, the area polygon, record normalising). */
import { describe, expect, it } from 'vitest';
import { buildPeople, peopleFingerprint } from './build';
import { cellAt, makeGrid } from './grid';
import { boxesOverlap, labelBox } from './labels';
import { languageFor, makeName } from './language';
import { synth } from './peopleTestWorld';
import { normalizePeopleRecord, peopleSummaryText } from './record';
import { growRegions } from './regions';
import { autoKingdoms, normalizePeopleSettings, PEOPLE_DEFAULTS, tierForScale } from './settings';
import { buildTerrain, pickSites } from './sites';
import type { PeopleInput, PeopleResult } from './types';

const FLAT_SETTINGS = { seed: 7, kingdoms: 4, landmarks: 40, landmarkTier: 5 as const };

let cached: { inp: PeopleInput; r: PeopleResult } | null = null;
function flatRun(): { inp: PeopleInput; r: PeopleResult } {
  if (!cached) {
    const inp = synth();
    cached = { inp, r: buildPeople(inp, FLAT_SETTINGS) };
  }
  return cached;
}

function samples(g: ReturnType<typeof makeGrid>, pts: number[], cb: (cell: number) => void, trim = 0): void {
  for (let k = 2; k + 1 < pts.length; k += 2) {
    const x0 = pts[k - 2];
    const y0 = pts[k - 1];
    const x1 = pts[k];
    const y1 = pts[k + 1];
    const len = Math.sqrt(((x1 - x0) / g.sx) ** 2 + ((y1 - y0) / g.sy) ** 2);
    const steps = Math.max(1, Math.ceil(len * 4));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      if (trim && ((k === 2 && t * len < trim) || (k === pts.length - 2 && (1 - t) * len < trim))) continue;
      cb(cellAt(g, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t));
    }
  }
}

describe('people stage', () => {
  it('is deterministic and matches the golden', () => {
    const { inp, r } = flatRun();
    const again = buildPeople(synth(), FLAT_SETTINGS);
    expect(peopleFingerprint(again)).toBe(peopleFingerprint(r));
    expect(inp.w).toBe(256);
    expect(peopleFingerprint(r)).toBe('5a13a2d6:1qhs');
  });

  it('settles land only, with the asked kingdom count and unique names', () => {
    const { inp, r } = flatRun();
    const g = makeGrid(inp);
    expect(r.kingdoms.length).toBe(4);
    expect(r.settlements.filter((s) => s.tier === 'capital').length).toBe(4);
    expect(r.settlements.length).toBeGreaterThan(20);
    for (const s of r.settlements) expect(inp.land[cellAt(g, s.x, s.y)]).toBe(1);
    for (const s of r.strongholds) expect(inp.land[cellAt(g, s.x, s.y)]).toBe(1);
    for (const s of r.landmarks) expect(inp.land[cellAt(g, s.x, s.y)]).toBe(1);
    const names = [...r.settlements.map((s) => s.name), ...r.kingdoms.map((k) => k.name), ...r.kingdoms.flatMap((k) => k.provinces.map((p) => p.name)), ...r.strongholds.map((s) => s.name), ...r.landmarks.map((l) => l.name), ...r.cultures.map((c) => c.name)];
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^[A-Z]/);
    for (const k of r.kingdoms) {
      expect(k.rings.length).toBeGreaterThan(0);
      for (const ring of k.rings) expect(ring.length).toBeGreaterThanOrEqual(6);
      expect(k.area).toBeGreaterThan(0);
      expect(r.settlements.find((s) => s.id === k.capital)?.tier).toBe('capital');
    }
    expect(r.cultures.length).toBe(3);
    expect(r.roads.length).toBeGreaterThan(5);
    expect(r.seaLanes.length).toBeGreaterThan(0);
    expect(r.strongholds.length).toBeGreaterThan(0);
    expect(new Set(r.settlements.map((s) => s.reason)).size).toBeGreaterThan(2);
  });

  it('nests provinces inside kingdoms', () => {
    const inp = synth();
    const s = normalizePeopleSettings(FLAT_SETTINGS);
    const t = buildTerrain(inp, makeGrid(inp), s.seed);
    const sites = pickSites(t, s, 4);
    const reg = growRegions(
      t,
      s,
      sites.filter((x) => x.tier === 'capital'),
      sites,
    );
    let n = 0;
    for (let i = 0; i < reg.province.length; i++) {
      if (reg.province[i] < 0) continue;
      n++;
      expect(reg.provinceOf[reg.province[i]][0]).toBe(reg.kingdom[i]);
    }
    expect(n).toBeGreaterThan(1000);
    for (let i = 0; i < reg.kingdom.length; i++) if (reg.kingdom[i] >= 0 && inp.land[i] === 1) expect(reg.province[i]).toBeGreaterThanOrEqual(0);
  });

  it('keeps roads off the sea and sea lanes off the land', () => {
    const { inp, r } = flatRun();
    const g = makeGrid(inp);
    for (const road of r.roads) {
      expect(road.points.length).toBeGreaterThanOrEqual(4);
      samples(g, road.points, (c) => expect(inp.land[c]).toBe(1));
    }
    for (const lane of r.seaLanes) samples(g, lane.points, (c) => expect(inp.land[c]).toBe(0));
  });

  it('places labels without overlaps, most important first', () => {
    const { r } = flatRun();
    expect(r.labels.length).toBeGreaterThan(10);
    expect(r.labels.filter((l) => l.kind === 'kingdom').length).toBeGreaterThan(0);
    const boxes = r.labels.map(labelBox);
    for (let a = 0; a < boxes.length; a++) for (let b = a + 1; b < boxes.length; b++) expect(boxesOverlap(boxes[a], boxes[b])).toBe(false);
    for (const l of r.labels.filter((x) => x.spline)) expect(l.spline!.length).toBeGreaterThanOrEqual(6);
  });

  it('respects landmark tiers and kinds', () => {
    const inp = synth();
    const r = buildPeople(inp, { ...FLAT_SETTINGS, landmarkTier: 3, landmarkKinds: ['lair', 'ruins', 'mine'] });
    expect(r.landmarks.length).toBeGreaterThan(0);
    for (const l of r.landmarks) {
      expect(l.tier).toBeLessThanOrEqual(3);
      expect(['lair', 'ruins', 'mine']).toContain(l.kind);
      expect(l.why.length).toBeGreaterThan(5);
    }
    expect(buildPeople(inp, { ...FLAT_SETTINGS, landmarks: 0 }).landmarks.length).toBe(0);
  });

  it('wraps on globes (a kingdom may cross the seam)', () => {
    const inp = synth({ sphere: true, canvasW: 8192 });
    expect(inp.wrapX).toBe(true);
    const r = buildPeople(inp, { seed: 3, kingdoms: 2 });
    expect(r.kingdoms.length).toBe(2);
    const g = makeGrid(inp);
    for (const s of r.settlements) expect(inp.land[cellAt(g, s.x, s.y)]).toBe(1);
    // the seam continent is one land mass: some kingdom has rings on both edges
    const touches = r.kingdoms.some((k) => k.rings.some((ring) => ring.some((v, j) => j % 2 === 0 && v <= g.sx)) && k.rings.some((ring) => ring.some((v, j) => j % 2 === 0 && v >= 8192 - g.sx)));
    expect(touches).toBe(true);
    for (const road of r.roads) {
      for (let k = 2; k < road.points.length; k += 2) expect(Math.abs(road.points[k] - road.points[k - 2])).toBeLessThan(4096);
      samples(g, road.points, (c) => expect(inp.land[c]).toBe(1));
    }
  });

  it('respects the area polygon', () => {
    const inp = synth();
    // the left half of the first continent only
    inp.area = [100, 100, 600, 100, 600, 1000, 100, 1000];
    const r = buildPeople(inp, { seed: 2, kingdoms: 2 });
    expect(r.settlements.length).toBeGreaterThan(0);
    for (const s of r.settlements) {
      expect(s.x).toBeGreaterThanOrEqual(100);
      expect(s.x).toBeLessThanOrEqual(600);
      expect(s.y).toBeGreaterThanOrEqual(100);
      expect(s.y).toBeLessThanOrEqual(1000);
    }
    for (const k of r.kingdoms) for (const ring of k.rings) for (let j = 0; j < ring.length; j += 2) expect(ring[j]).toBeLessThanOrEqual(600 + 8);
  });

  it('chooses kingdoms and tiers from the scale', () => {
    expect(autoKingdoms(synth({ kmPerPx: 20 }))).toBeGreaterThan(autoKingdoms(synth({ kmPerPx: 1 })));
    expect(autoKingdoms(synth({ kmPerPx: 1 }))).toBeGreaterThanOrEqual(1);
    expect(autoKingdoms(synth({ kmPerPx: null }))).toBeGreaterThanOrEqual(1);
    expect(tierForScale(40000)).toBe(1);
    expect(tierForScale(5000)).toBe(2);
    expect(tierForScale(900)).toBe(3);
    expect(tierForScale(200)).toBe(4);
    expect(tierForScale(4)).toBe(5);
    expect(tierForScale(null)).toBe(3);
    // a world-wide map shows capitals and cities only
    const world = buildPeople(synth({ kmPerPx: 20 }), { seed: 1 });
    expect(world.settlements.every((s) => s.tier === 'capital' || s.tier === 'city')).toBe(true);
    const small = buildPeople(synth({ kmPerPx: 0.4 }), { seed: 1, kingdoms: 1 });
    expect(small.settlements.some((s) => s.tier === 'village')).toBe(true);
    expect(small.settlements.length).toBeLessThanOrEqual(600);
  });

  it('normalises settings', () => {
    const s = normalizePeopleSettings({ kingdoms: 99, cultures: 0, settlements: 5, landmarkKinds: ['lair', 'nope' as never] });
    expect(s.seed).toBe(1);
    expect(s.kingdoms).toBe(24);
    expect(s.cultures).toBe(1);
    expect(s.settlements).toBe(2);
    expect(s.landmarkKinds).toEqual(['lair']);
    expect(normalizePeopleSettings(null).kingdoms).toBeNull();
    expect(normalizePeopleSettings(undefined).landmarks).toBe(PEOPLE_DEFAULTS.landmarks);
  });

  it('makes languages whose places sound alike and names that read', () => {
    const a = languageFor(5, 0);
    const b = languageFor(5, 1);
    expect(a.name).not.toBe(b.name);
    expect(a.name).toMatch(/^[A-Z][a-z]+$/);
    const seen = new Set<string>();
    for (let k = 0; k < 40; k++) {
      const n = makeName(a, 'settlement', k, 'ford');
      expect(n).toMatch(/^[A-Z][a-z' ]+$/);
      expect(n.length).toBeLessThanOrEqual(16);
      seen.add(n);
    }
    expect(seen.size).toBeGreaterThan(30);
    expect(makeName(a, 'kingdom', 3)).toBe(makeName(a, 'kingdom', 3));
    // the reason's morpheme ends many of a culture's ford towns
    const m = a.morphemes.ford;
    let hits = 0;
    for (let k = 0; k < 40; k++) if (makeName(a, 'settlement', k, 'ford').endsWith(m)) hits++;
    expect(hits).toBeGreaterThan(10);
  });

  it('normalises a stored record, dropping junk', () => {
    expect(normalizePeopleRecord(null)).toBeNull();
    expect(normalizePeopleRecord('x')).toBeNull();
    const rec = normalizePeopleRecord({
      version: 1,
      settings: { seed: 4, kingdoms: 3 },
      settlements: [{ pinId: 'p1', name: 'Ford', tier: 'town', reason: 'ford', population: 4000, port: false, culture: 0, kingdom: 1, province: 0 }, { pinId: 'p2', tier: 'nope' }, 5, null],
      kingdoms: [{ regionIds: ['r1', 3], name: 'Valdia', culture: 0, areaKm2: 1200, provinces: [{ regionIds: [], name: 'East' }, {}] }, { nope: 1 }],
      cultures: [{ name: 'Valdi', language: 'Valdic', regionIds: [] }],
      strongholds: [{ pinId: 'h', name: 'Keep', kind: 'castle', reason: 'pass', kingdom: 0 }, { pinId: 'h2', name: 'X', kind: 'fort' }],
      landmarks: [{ pinId: 'm', name: 'The Ashen Spire', kind: 'lair', tier: 9, why: 'peak' }],
      roads: 12,
      seaLanes: -3,
      generatedAt: '2026-12-02',
    });
    expect(rec).not.toBeNull();
    expect(rec!.settlements.length).toBe(1);
    expect(rec!.kingdoms.length).toBe(1);
    expect(rec!.kingdoms[0].regionIds).toEqual(['r1']);
    expect(rec!.kingdoms[0].provinces.length).toBe(1);
    expect(rec!.strongholds.length).toBe(1);
    expect(rec!.landmarks[0].tier).toBe(5);
    expect(rec!.seaLanes).toBe(0);
    expect(rec!.settings.kingdoms).toBe(3);
    expect(peopleSummaryText(rec!)).toBe('1 kingdom, 1 province, 1 culture, 1 settlement, 12 roads, 1 stronghold, 1 landmark');
  });
});
