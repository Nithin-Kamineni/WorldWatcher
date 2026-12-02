/** Plan 12 S6 (NM7): the people stage - habitability -> settlements -> kingdoms, provinces and
 * cultures -> roads -> sea lanes -> names -> strongholds -> landmarks -> territory outlines -> labels.
 * Everything is computed on every run; the editor side decides which parts it writes (a single
 * generator re-makes one part, the rest of the run just reproduces). Pure and seeded.
 * `people.test.ts` pins the whole stage with one golden fingerprint. */
import { findStrongholds, placeLandmarks } from './features';
import { cellCx, cellCy, hash, makeGrid, PathFinder } from './grid';
import { placeLabels, territoryLabel, type PointRequest } from './labels';
import { landmarkName, languageFor, makeName, uniqueName, type Language } from './language';
import { growRegions } from './regions';
import { buildRoads, buildSeaLanes, travelCost } from './roads';
import { autoKingdoms, normalizePeopleSettings } from './settings';
import { buildSociety } from './society';
import { buildTerrain, pickSites, type SiteDraft } from './sites';
import { Tracer } from './trace';
import { SETTLEMENT_TIERS, type Culture, type Kingdom, type Landmark, type PeopleInput, type PeopleResult, type PeopleSettings, type PlacedLabel, type Settlement, type Stronghold, type Territory } from './types';

const KINGDOM_COLOURS = ['#c8553d', '#5b8e7d', '#e0a458', '#4f6d7a', '#9c6644', '#7d5ba6', '#b5838d', '#6a994e', '#d4a373', '#3d5a80', '#a44a3f', '#8a9a5b'];
const CULTURE_COLOURS = ['#8d7b68', '#6b8f71', '#a3866a', '#7a7fa8', '#a87a8f', '#7f9c96'];

function mixHex(hex: string, toward: number, t: number): string {
  const v = parseInt(hex.slice(1), 16);
  const ch = (s: number): string => {
    const c = (v >> s) & 255;
    const m = Math.round(c + (toward - c) * t);
    return m.toString(16).padStart(2, '0');
  };
  return `#${ch(16)}${ch(8)}${ch(0)}`;
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function buildPeople(input: PeopleInput, settings: Partial<PeopleSettings>, onStage?: (id: string, phase: 'start' | 'done', ms: number) => void): PeopleResult {
  const s = normalizePeopleSettings(settings);
  const timings: Array<{ id: string; ms: number }> = [];
  const stage = <T>(id: string, fn: () => T): T => {
    onStage?.(id, 'start', 0);
    const t0 = now();
    const r = fn();
    const ms = now() - t0;
    timings.push({ id, ms });
    onStage?.(id, 'done', ms);
    return r;
  };
  const g = makeGrid(input);
  const canvasW = input.canvas.width;
  const t = stage('habitability', () => buildTerrain(input, g, s.seed));

  let N = s.kingdoms ?? (input.area && input.area.length >= 6 ? autoFromTerrain(t.landArea, t.landCells, g.n, g.kmKnown) : autoKingdoms(input));
  N = Math.max(0, Math.min(N, t.landCells));

  // settlements, ranked: tier, then score
  const drafts = stage('settlements', () => {
    const d = pickSites(t, s, N);
    const rank = (x: SiteDraft): number => SETTLEMENT_TIERS.indexOf(x.tier);
    return d.sort((a, b) => rank(a) - rank(b) || b.score - a.score || a.cell - b.cell);
  });
  const capitals = drafts.filter((d) => d.tier === 'capital');
  const reg = stage('kingdoms', () => growRegions(t, s, capitals, drafts));
  const cells = drafts.map((d) => d.cell);
  const settlements: Settlement[] = drafts.map((d, k) => {
    const pg = reg.province[d.cell];
    return {
      id: `s${k}`,
      x: cellCx(g, d.cell),
      y: cellCy(g, d.cell),
      tier: d.tier,
      reason: d.reason,
      population: d.population,
      port: d.port,
      name: '',
      culture: reg.culture[d.cell],
      kingdom: reg.kingdom[d.cell],
      province: pg >= 0 ? reg.provinceOf[pg][1] : -1,
      score: Math.round(d.score * 1000) / 1000,
    };
  });

  const pf = new PathFinder(g);
  const net = stage('roads', () => buildRoads(t, settlements, cells, travelCost(t), pf));
  settlements.forEach((x, k) => {
    if (x.reason === 'farmland' && net.degree[k] >= 3 && x.tier !== 'village') x.reason = 'crossroads';
  });
  const seaLanes = stage('seaLanes', () => buildSeaLanes(t, settlements, cells, pf));

  // names: one language per culture, everything inside named from the culture of its cell
  const used = new Set<string>();
  const langs: Language[] = [];
  const kingdomNames: string[] = [];
  const provinceNames: string[] = [];
  stage('names', () => {
    const langNames = new Set<string>();
    for (let c = 0; c < reg.cultureSeeds.length; c++) {
      let L = languageFor(s.seed, c);
      for (let a = 1; a < 20 && (langNames.has(L.name) || langNames.has(L.people) || used.has(L.people)); a++) L = languageFor(s.seed, c + 101 * a);
      langNames.add(L.name);
      langNames.add(L.people);
      used.add(L.people);
      langs.push(L);
    }
    if (!langs.length) langs.push(languageFor(s.seed, 0));
    const langAt = (cell: number): Language => langs[Math.max(0, reg.culture[cell])] ?? langs[0];
    capitals.forEach((c, k) => {
      kingdomNames[k] = uniqueName(used, (a) => makeName(langAt(c.cell), 'kingdom', hash(k, a, s.seed)));
    });
    reg.provinceSeeds.forEach((c, p) => {
      provinceNames[p] = uniqueName(used, (a) => makeName(langAt(c), 'province', hash(c, a, s.seed ^ 0x9a0)));
    });
    settlements.forEach((x, k) => {
      x.name = uniqueName(used, (a) => makeName(langAt(cells[k]), 'settlement', hash(cells[k], a, s.seed), x.reason));
    });
  });
  const langAt = (cell: number): Language => langs[Math.max(0, reg.culture[cell])] ?? langs[0];

  const strongholds: Stronghold[] = stage('strongholds', () =>
    findStrongholds(t, reg, net, settlements, cells, N).map((d, k) => {
      const base = uniqueName(used, (a) => makeName(langAt(d.cell), 'stronghold', hash(d.cell, a, s.seed ^ 0x570)));
      const v = hash(d.cell, 0x5a1, s.seed) % 3;
      const name =
        d.kind === 'toll'
          ? d.reason === 'bridge' || d.reason === 'ford'
            ? `${base} Bridge`
            : `${base} ${v ? 'Gate' : 'Toll'}`
          : d.kind === 'watchtower'
            ? v === 2
              ? `Tower of ${base}`
              : `${base} Watch`
            : v === 0
              ? `Castle ${base}`
              : base;
      used.add(name);
      return { id: `h${k}`, x: cellCx(g, d.cell), y: cellCy(g, d.cell), kind: d.kind, reason: d.reason, name, kingdom: d.kingdom };
    }),
  );

  const landmarks: Landmark[] = stage('landmarks', () =>
    placeLandmarks(t, s, reg, net, settlements, cells, { settlement: (k) => settlements[k]?.name ?? 'the port', kingdom: (k) => kingdomNames[k] ?? 'two realms' })
      .sort((a, b) => a.tier - b.tier)
      .map((d, k) => ({
        id: `m${k}`,
        x: cellCx(g, d.cell),
        y: cellCy(g, d.cell),
        kind: d.kind,
        tier: d.tier,
        name: uniqueName(used, (a) => landmarkName(langAt(d.cell), d.kind, hash(d.cell, a, s.seed ^ 0x1a))),
        why: d.why,
      })),
  );

  // territories
  const tracer = new Tracer(g);
  const terr = stage('territories', () => {
    const areaOf = (lab: Int32Array, count: number): Float64Array => {
      const a = new Float64Array(count);
      for (let y = 0; y < g.h; y++)
        for (let x = 0; x < g.w; x++) {
          const L = lab[y * g.w + x];
          if (L >= 0 && L < count) a[L] += t.rowArea[y];
        }
      return a;
    };
    const kBox = Tracer.boxes(g, reg.kingdom, N);
    const kArea = areaOf(reg.kingdom, N);
    const kShapes = capitals.map((_, k) => tracer.trace(reg.kingdom, k, kBox.subarray(4 * k, 4 * k + 4)));
    const P = reg.provinceSeeds.length;
    const pBox = Tracer.boxes(g, reg.province, P);
    const pArea = areaOf(reg.province, P);
    const pShapes = reg.provinceSeeds.map((_, p) => tracer.trace(reg.province, p, pBox.subarray(4 * p, 4 * p + 4)));
    const C = reg.cultureSeeds.length;
    const cBox = Tracer.boxes(g, reg.culture, C);
    const cArea = areaOf(reg.culture, C);
    const cShapes = reg.cultureSeeds.map((_, c) => tracer.trace(reg.culture, c, cBox.subarray(4 * c, 4 * c + 4)));

    // kingdom colours: distinct from every neighbour
    const adj = Array.from({ length: N }, () => new Set<number>());
    for (let i = 0; i < g.n; i++) {
      const a = reg.kingdom[i];
      if (a < 0) continue;
      const x = i % g.w;
      const r = x + 1 < g.w ? i + 1 : g.wrapX ? i + 1 - g.w : -1;
      const d = i + g.w < g.n ? i + g.w : -1;
      for (const j of [r, d]) {
        if (j < 0) continue;
        const b = reg.kingdom[j];
        if (b >= 0 && b !== a) {
          adj[a].add(b);
          adj[b].add(a);
        }
      }
    }
    const colourIx: number[] = [];
    for (let k = 0; k < N; k++) {
      const taken = new Set<number>();
      for (const o of adj[k]) if (o < k) taken.add(colourIx[o]);
      let c = (k * 5) % KINGDOM_COLOURS.length;
      for (let tries = 0; tries < KINGDOM_COLOURS.length && taken.has(c); tries++) c = (c + 1) % KINGDOM_COLOURS.length;
      colourIx.push(c);
    }

    const round = (v: number): number => Math.round(v * 100) / 100;
    const ringsOf = (sh: ReturnType<Tracer['trace']>): number[][] => (sh ? sh.rings.map((r) => r.map(round)) : []);
    const provincesByK: Territory[][] = Array.from({ length: N }, () => []);
    reg.provinceOf.forEach(([k, j], p) => {
      const sh = pShapes[p];
      provincesByK[k][j] = {
        rings: ringsOf(sh),
        name: provinceNames[p],
        colour: mixHex(KINGDOM_COLOURS[colourIx[k]], j % 2 ? 0 : 255, 0.12 + 0.08 * (j % 3)),
        area: Math.round(pArea[p]),
        cx: sh ? sh.cx : cellCx(g, reg.provinceSeeds[p]),
        cy: sh ? sh.cy : cellCy(g, reg.provinceSeeds[p]),
      };
    });
    const kingdoms: Kingdom[] = capitals.map((c, k) => {
      const sh = kShapes[k];
      return {
        rings: ringsOf(sh),
        name: kingdomNames[k],
        colour: KINGDOM_COLOURS[colourIx[k]],
        area: Math.round(kArea[k]),
        cx: sh ? sh.cx : cellCx(g, c.cell),
        cy: sh ? sh.cy : cellCy(g, c.cell),
        capital: settlements[drafts.indexOf(c)].id,
        culture: reg.culture[c.cell],
        provinces: provincesByK[k],
      };
    });
    const cultures: Culture[] = reg.cultureSeeds.map((seedCell, c) => {
      const sh = cShapes[c];
      return {
        rings: ringsOf(sh),
        name: langs[c].people,
        colour: CULTURE_COLOURS[c % CULTURE_COLOURS.length],
        area: Math.round(cArea[c]),
        cx: sh ? sh.cx : cellCx(g, seedCell),
        cy: sh ? sh.cy : cellCy(g, seedCell),
        language: langs[c].name,
        hx: cellCx(g, seedCell),
        hy: cellCy(g, seedCell),
      };
    });
    return { kingdoms, cultures, kShapes, pShapes };
  });

  const labels: PlacedLabel[] = stage('labels', () => {
    const tl: PlacedLabel[] = [];
    terr.kingdoms.forEach((k, i) => {
      const sh = terr.kShapes[i];
      const l = sh && territoryLabel(g, 'kingdom', `k${i}`, k.name, sh, canvasW, 1);
      if (l) tl.push(l);
    });
    reg.provinceOf.forEach(([k, j], p) => {
      const sh = terr.pShapes[p];
      if (!sh || terr.kingdoms[k].provinces.length < 2) return;
      const l = territoryLabel(g, 'province', `k${k}p${j}`, provinceNames[p], sh, canvasW, 2);
      if (l) tl.push(l);
    });
    const pts: PointRequest[] = [];
    const TIER_OF = { capital: 1, city: 2, town: 3, village: 4 } as const;
    settlements.forEach((x, k) => pts.push({ kind: x.tier, ref: x.id, text: x.name, tier: TIER_OF[x.tier], x: x.x, y: x.y, prio: k }));
    strongholds.forEach((x, k) => pts.push({ kind: 'stronghold', ref: x.id, text: x.name, tier: 3, x: x.x, y: x.y, prio: k }));
    landmarks.forEach((x, k) => pts.push({ kind: 'landmark', ref: x.id, text: x.name, tier: x.tier, x: x.x, y: x.y, prio: k }));
    return placeLabels(tl, pts, canvasW);
  });

  // S7: economy, trade, faiths, lairs, ruins - READS everything above, changes none of it
  const society = buildSociety({ t, g, s, reg, net, seaLanes, settlements, cells, landmarks, kingdoms: terr.kingdoms, langs, used, tracer }, stage);

  return { settings: s, settlements, roads: net.roads, seaLanes, strongholds, kingdoms: terr.kingdoms, cultures: terr.cultures, landmarks, labels, society, timings };
}

function autoFromTerrain(landArea: number, landCells: number, n: number, kmKnown: boolean): number {
  if (!landCells) return 0;
  if (kmKnown) return Math.max(1, Math.min(24, Math.round(landArea / 1_500_000)));
  return Math.max(1, Math.min(12, Math.round((landCells / n) * 20)));
}

const S7_SETTING_KEYS = ['religions', 'trade', 'lairs', 'ruins', 'heraldry'] as const satisfies ReadonlyArray<keyof PeopleSettings>;

function fnvFingerprint(value: unknown): string {
  const json = JSON.stringify(value, (_k, v: unknown) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v));
  let h = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) h = Math.imul(h ^ json.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0') + ':' + json.length.toString(36);
}

/** Golden fingerprint of a run's S6 part: everything but the timings, the S7 `society` and S7's
 * settings keys (so S6's golden never moves with S7), numbers to 0.01. */
export function peopleFingerprint(r: PeopleResult): string {
  const s6Settings: Partial<PeopleSettings> = { ...r.settings };
  for (const k of S7_SETTING_KEYS) delete s6Settings[k];
  return fnvFingerprint({ ...r, settings: s6Settings, society: undefined, timings: undefined });
}

/** Golden fingerprint of the S7 society stage (same FNV scheme over `r.society`). */
export function societyFingerprint(r: PeopleResult): string {
  return fnvFingerprint(r.society);
}
