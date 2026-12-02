/** Test fixtures for the people stage's editor side (applyPeople.test.ts, townCard.test.ts,
 * automation tests): a node Editor with land, a hand-made `PeopleResult` (S6) with a hand-made
 * society (S7), and a fake runner. Not imported by app code. */
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import type { PeopleRunner } from './applyPeople';
import { normalizePeopleSettings } from './people/settings';
import type { SocietyResult } from './people/societyTypes';
import type { Kingdom, PeopleResult, PeopleSettings, PlacedLabel } from './people/types';

export const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

/** 1024 x 512 atlas map with land in [128, 896) x [64, 448). */
export async function open(withLand = true): Promise<Editor> {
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

export const sq = (x: number, y: number, s: number) => [x, y, x + s, y, x + s, y + s, x, y + s];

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
export function fakeResult(settings: Partial<PeopleSettings>, kingdoms = 2): PeopleResult {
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
    society: fakeSociety(kingdoms),
  };
}

/** Plan 12 S7: a hand-made society for the three settlements above. */
export function fakeSociety(kingdoms = 2): SocietyResult {
  const demo = (p: number) => ({ population: p, soldiers: Math.round(p / 40), inns: 3, temples: 2, casters: 1 });
  return {
    economy: [
      { settlement: 's0', export: 'salt', exportSource: { x: 180, y: 140, what: 'Salt pans' }, imports: ['timber', 'tools'], wealth: 0.8, faith: 0, heresy: -1, demographics: demo(41234), trade: [{ with: 's1', good: 'salt', dir: 'out', days: 3, by: 'road' }] },
      { settlement: 's1', export: 'iron', exportSource: { x: 440, y: 170, what: 'Iron mine' }, imports: ['salt'], wealth: 0.6, faith: 0, heresy: 0, demographics: demo(12000), trade: [{ with: 's0', good: 'salt', dir: 'in', days: 3, by: 'road' }] },
      { settlement: 's2', export: 'grain', exportSource: null, imports: [], wealth: 0.2, faith: 1, heresy: -1, demographics: demo(420), trade: [] },
    ],
    tradeRoutes: [{ id: 't0', from: 's0', to: 's1', good: 'salt', back: 'iron', by: 'road', km: 90, days: 3, volume: 3, points: [200, 150, 300, 260, 420, 160] }],
    religions: [
      { rings: [sq(140, 90, 300)], name: 'Tide lands', colour: '#336699', area: 500, cx: 250, cy: 200, deity: 'The Tide Mother', aspect: 'sea', holySites: ['s0', 'm0'], hx: 200, hy: 150 },
      { rings: [sq(450, 90, 200)], name: 'Forge lands', colour: '#993333', area: 300, cx: 550, cy: 200, deity: 'The Forge Father', aspect: 'forge', holySites: ['s1'], hx: 420, hy: 160 },
    ],
    heresies: [{ id: 'x0', religion: 0, name: 'The Low Tide', settlements: ['s1'], x: 420, y: 160 }],
    fronts: [{ religion: 1, into: 0, settlement: 's2', x: 300, y: 260 }],
    lairs: [{ id: 'l0', x: 700, y: 300, creature: { name: 'Young Black Dragon', family: 'black dragon' }, age: 'young', rangeKm: 40, range: sq(650, 250, 100), terrain: 'swamp', why: 'a drowned fen', name: 'Ssarith’s Lair' }],
    ruins: [{ id: 'u0', x: 320, y: 220, name: 'Old Wade', reason: 'river-moved', why: 'Abandoned when the river moved east', wasTier: 'town', yearsAgo: 312 }],
    kingdoms: Array.from({ length: kingdoms }, (_, i) => ({ population: 50000 + i, soldiers: 1200, chiefExport: i === 0 ? 'salt' : 'iron', faith: i === 0 ? 0 : 1 }) as const).map((k) => ({ ...k })),
  };
}

export function fakeRunner(kingdoms: () => number = () => 2): PeopleRunner & { calls: Array<Partial<PeopleSettings>> } {
  const calls: Array<Partial<PeopleSettings>> = [];
  return {
    calls,
    async build(_input, settings) {
      calls.push(settings);
      return fakeResult(settings, settings.kingdoms ?? kingdoms());
    },
  };
}
