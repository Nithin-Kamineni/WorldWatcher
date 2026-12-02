/** Plan 12 S7 (F16): religions. Founding sites at holy places / capitals spread apart, each faith
 * grown over the land with the shared flood (slow across mountains, seas and - more than anything -
 * culture borders), traced into territories like cultures. The founding site's land sets the aspect
 * (coast -> sea, farmland -> harvest, mines -> forge...). Heresies are towns far from the founding
 * site and of another people; missionary fronts are towns where a larger faith is next door. Pure. */
import { BIOME_IDS } from '../biomes';
import { cellCx, cellCy, cellDist, flood, hash, nb, rnd } from './grid';
import { cultureCost } from './regions';
import { cellOf, TIER_RANK, type SocietyContext } from './societyContext';
import type { Heresy, MissionFront, Religion, ReligionAspect } from './societyTypes';
import { Tracer } from './trace';

const BI = (id: (typeof BIOME_IDS)[number]): number => BIOME_IDS.indexOf(id);

export const FAITH_COLOURS = ['#d9b44a', '#6c8ebf', '#b85c8a', '#5fa37a', '#c9773c', '#8e7cc3'];

const DEITIES: Record<ReligionAspect, string[]> = {
  sea: ['The Tide Mother', 'The Drowned King', 'The Lady of Salt', 'The Deep Father', 'The Wave Singer'],
  harvest: ['The Sheaf Mother', 'The Harvest Lord', 'The Grain Maiden', 'The Bountiful One', 'The Hearth Mother'],
  forge: ['The Forge Father', 'The Anvil Lord', 'The Smith Below', 'The Hammer Saint'],
  sun: ['The Sun Choir', 'The Golden Eye', 'The Dawn Father', 'The Burning Throne'],
  moon: ['The Silver Lady', 'The Night Mother', 'The Pale Watcher', 'The Moon Twins'],
  forest: ['The Green Lady', 'The Antlered One', 'The Oak Father', 'The Hunter in the Wood'],
  storm: ['The Storm Lord', 'The Thunder Hawk', 'The Rain Father', 'The Wild Rider'],
  death: ['The Grey Warden', 'The Last Mother', 'The Keeper of Doors', 'The Silent One'],
  war: ['The Red Captain', 'The Shield Mother', 'The Iron Banner', 'The Lion of Battles'],
  ancestors: ['The Seven Lamps', 'The Elder Hearth', 'The Long Line', 'The Voices Below'],
  sky: ['The Sky Father', 'The Open Heaven', 'The Wind Mother', 'The Star Shepherd'],
  flame: ['The Ash Mother', 'The Undying Flame', 'The Ember King', "The Mountain's Heart"],
};

const HERESY_NOUN: Record<ReligionAspect, string> = {
  sea: 'Tide',
  harvest: 'Sheaf',
  forge: 'Forge',
  sun: 'Sun',
  moon: 'Moon',
  forest: 'Grove',
  storm: 'Storm',
  death: 'Door',
  war: 'Banner',
  ancestors: 'Lamp',
  sky: 'Heaven',
  flame: 'Flame',
};
const HERESY_ADJ = ['Low', 'Ashen', 'Hidden', 'Second', 'Pale', 'Broken', 'Silent', 'Cold', 'True', 'Black', 'Last', 'Inner', 'Red', 'Lesser'];

export interface FaithsOutcome {
  religions: Religion[];
  heresies: Heresy[];
  fronts: MissionFront[];
  /** Per settlement (same order): religion index / heresy index, -1 = none. */
  faith: number[];
  heresy: number[];
}

function aspectAt(ctx: SocietyContext, cell: number, reason: string | null): ReligionAspect {
  const { t, g } = ctx;
  const inp = t.input;
  const seed = ctx.s.seed;
  const h = rnd(cell, 0xa59, seed);
  for (const v of inp.volcanoes) if (cellDist(g, cell, cellOf(ctx, v.x, v.y)) <= 3) return 'flame';
  const b = inp.biome[cell];
  if (t.coast[cell] || reason === 'harbour' || reason === 'river-mouth') return 'sea';
  if (b === BI('desert') || (inp.tMean[cell] >= 20 && inp.rain[cell] < 35)) return 'sun';
  if (b === BI('ice') || b === BI('tundra') || inp.tMean[cell] <= 0) return h < 0.5 ? 'moon' : 'ancestors';
  let ore = reason === 'mine';
  if (!ore) for (const d of inp.deposits) if (cellDist(g, cell, cellOf(ctx, d.x, d.y)) <= 2) ore = true;
  if (inp.elevM[cell] >= 1300 || b === BI('alpine') || ore || reason === 'pass') return 'forge';
  if (inp.forest[cell] >= 150 || b === BI('rainforest') || b === BI('taiga')) return 'forest';
  if ((b === BI('grassland') || b === BI('savanna') || b === BI('shrubland')) && inp.rain[cell] < 55) return h < 0.5 ? 'sky' : 'storm';
  if (reason === 'farmland' || reason === 'confluence' || reason === 'ford' || inp.soil[cell] >= 150) return 'harvest';
  const rest: ReligionAspect[] = ['war', 'death', 'ancestors', 'sky', 'moon', 'sun'];
  return rest[Math.min(rest.length - 1, Math.floor(h * rest.length))];
}

export function buildFaiths(ctx: SocietyContext): FaithsOutcome {
  const { t, g, settlements, landmarks, reg } = ctx;
  const seed = ctx.s.seed;
  const n = settlements.length;
  const faith = new Array<number>(n).fill(-1);
  const heresyOf = new Array<number>(n).fill(-1);
  const R = Math.min(ctx.s.religions, n, t.landCells);
  if (R <= 0) return { religions: [], heresies: [], fronts: [], faith, heresy: heresyOf };

  // founding sites: holy towns and holy landmarks first, then capitals and cities, spread apart
  const cand: Array<{ cell: number; ref: string; reason: string | null; base: number }> = [];
  settlements.forEach((s, k) => {
    const base = s.reason === 'holy' ? 1 : s.tier === 'capital' ? 0.75 : s.tier === 'city' ? 0.45 : s.tier === 'town' ? 0.25 : 0.1;
    cand.push({ cell: ctx.cells[k], ref: s.id, reason: s.reason, base });
  });
  for (const l of landmarks) if (l.kind === 'holy') cand.push({ cell: cellOf(ctx, l.x, l.y), ref: l.id, reason: null, base: 0.9 });
  const dT = Math.sqrt(t.landCells / R) * 0.9;
  const md = new Float64Array(cand.length).fill(Infinity);
  const chosen: number[] = [];
  for (let r = 0; r < R; r++) {
    let best = -1;
    let bv = -Infinity;
    for (let a = 0; a < cand.length; a++) {
      if (md[a] === 0) continue;
      const sp = md[a] === Infinity ? 1 : Math.min(1, md[a] / dT);
      const v = (cand[a].base + 0.15 * rnd(cand[a].cell, 0xfa17, seed)) * sp * sp;
      if (v > bv) {
        bv = v;
        best = a;
      }
    }
    if (best < 0) break;
    chosen.push(best);
    for (let a = 0; a < cand.length; a++) md[a] = Math.min(md[a], cellDist(g, cand[best].cell, cand[a].cell));
  }

  // grow: culture cost, three times slower on a culture border
  const cost = cultureCost(t);
  for (let i = 0; i < g.n; i++) {
    const c = reg.culture[i];
    if (c < 0 || cost[i] === Infinity) continue;
    for (let d = 0; d < 4; d++) {
      const j = nb(g, i, d);
      if (j >= 0 && reg.culture[j] >= 0 && reg.culture[j] !== c) {
        cost[i] *= 3;
        break;
      }
    }
  }
  const f = flood(
    g,
    chosen.map((a, r) => ({ cell: cand[a].cell, label: r })),
    cost,
  );
  const lab = new Int32Array(g.n).fill(-1);
  const size = new Float64Array(chosen.length);
  for (let i = 0; i < g.n; i++)
    if (t.input.land[i] !== 0 && t.allowed[i] && f.label[i] >= 0) {
      lab[i] = f.label[i];
      size[f.label[i]]++;
    }
  for (let k = 0; k < n; k++) faith[k] = lab[ctx.cells[k]];

  // deities (unique), territories
  const usedDeity = new Set<string>();
  const tracer: Tracer = ctx.tracer;
  const box = Tracer.boxes(g, lab, chosen.length);
  const area = new Float64Array(chosen.length);
  for (let y = 0; y < g.h; y++)
    for (let x = 0; x < g.w; x++) {
      const L = lab[y * g.w + x];
      if (L >= 0) area[L] += t.rowArea[y];
    }
  const round = (v: number): number => Math.round(v * 100) / 100;
  const religions: Religion[] = chosen.map((a, r) => {
    const c = cand[a];
    const aspect = aspectAt(ctx, c.cell, c.reason);
    const list = DEITIES[aspect];
    const start = hash(c.cell, 0xde1, seed) % list.length;
    let deity = '';
    for (let k = 0; k < list.length && !deity; k++) if (!usedDeity.has(list[(start + k) % list.length])) deity = list[(start + k) % list.length];
    if (!deity) deity = `${list[start]} of ${settlements.find((s) => s.id === c.ref)?.name ?? 'the Hills'}`;
    usedDeity.add(deity);
    const holy: string[] = [c.ref];
    for (const l of landmarks) if (l.kind === 'holy' && l.id !== c.ref && lab[cellOf(ctx, l.x, l.y)] === r && holy.length < 6) holy.push(l.id);
    settlements.forEach((s, k) => {
      if (s.reason === 'holy' && s.id !== c.ref && faith[k] === r && holy.length < 6) holy.push(s.id);
    });
    const sh = tracer.trace(lab, r, box.subarray(4 * r, 4 * r + 4));
    return {
      rings: sh ? sh.rings.map((ring) => ring.map(round)) : [],
      name: deity,
      colour: FAITH_COLOURS[r % FAITH_COLOURS.length],
      area: Math.round(area[r]),
      cx: sh ? sh.cx : cellCx(g, c.cell),
      cy: sh ? sh.cy : cellCy(g, c.cell),
      deity,
      aspect,
      holySites: holy,
      hx: cellCx(g, c.cell),
      hy: cellCy(g, c.cell),
    };
  });

  // heresies: 0-2 per faith, far (in cost) from the founding site, among another people
  const heresies: Heresy[] = [];
  const usedNames = new Set<string>([...ctx.used, ...usedDeity]);
  const near = Math.max(3, g.kmKnown ? 80 / g.cellKm : 3);
  religions.forEach((rel, r) => {
    const seedCulture = reg.culture[cand[chosen[r]].cell];
    let maxD = 0;
    settlements.forEach((_, k) => {
      if (faith[k] === r) maxD = Math.max(maxD, f.dist[ctx.cells[k]]);
    });
    const pool = settlements
      .map((s, k) => ({ s, k, d: f.dist[ctx.cells[k]] }))
      .filter(({ s, k, d }) => faith[k] === r && s.tier !== 'village' && s.culture >= 0 && s.culture !== seedCulture && d > 0.5 * maxD && heresyOf[k] < 0)
      .sort((a, b) => b.d - a.d || a.k - b.k);
    const want = hash(r, 0x4e5, seed) % 3;
    const seeds: number[] = [];
    for (const p of pool) {
      if (seeds.length >= want) break;
      if (seeds.some((q) => cellDist(g, ctx.cells[q], ctx.cells[p.k]) < near * 1.5)) continue;
      seeds.push(p.k);
    }
    for (const k of seeds) {
      const noun = HERESY_NOUN[rel.aspect];
      let name = '';
      for (let a = 0; a < HERESY_ADJ.length * 2 && !name; a++) {
        const adj = HERESY_ADJ[(hash(ctx.cells[k], a, seed ^ 0x4e6) % HERESY_ADJ.length + a) % HERESY_ADJ.length];
        const cand2 = a < HERESY_ADJ.length ? `The ${adj} ${noun}` : `The ${adj} ${noun} of ${settlements[k].name}`;
        if (!usedNames.has(cand2)) name = cand2;
      }
      if (!name) continue;
      usedNames.add(name);
      ctx.used.add(name);
      const hIx = heresies.length;
      const members: string[] = [];
      settlements.forEach((s, j) => {
        if (faith[j] === r && heresyOf[j] < 0 && s.culture === settlements[k].culture && cellDist(g, ctx.cells[j], ctx.cells[k]) <= near) {
          heresyOf[j] = hIx;
          members.push(s.id);
        }
      });
      heresies.push({ id: `x${hIx}`, religion: r, name, settlements: members, x: settlements[k].x, y: settlements[k].y });
    }
  });

  // missionary fronts: a town with a larger faith right next door
  const fronts: MissionFront[] = [];
  const rr = Math.max(2, Math.min(6, g.kmKnown ? 40 / g.cellKm : 2));
  const Ri = Math.ceil(rr);
  const order = settlements.map((_, k) => k).sort((a, b) => TIER_RANK[settlements[b].tier] - TIER_RANK[settlements[a].tier] || a - b);
  const perPair = new Map<number, number>();
  const capTotal = Math.max(4, religions.length * 4);
  for (const k of order) {
    if (fronts.length >= capTotal) break;
    const fk = faith[k];
    if (fk < 0) continue;
    const c = ctx.cells[k];
    const cx = c % g.w;
    const cy = (c / g.w) | 0;
    let best = -1;
    for (let dy = -Ri; dy <= Ri; dy++) {
      const y = cy + dy;
      if (y < 0 || y >= g.h) continue;
      for (let dx = -Ri; dx <= Ri; dx++) {
        let x = cx + dx;
        if (x < 0 || x >= g.w) {
          if (!g.wrapX) continue;
          x = (x + g.w) % g.w;
        }
        const o = lab[y * g.w + x];
        if (o < 0 || o === fk) continue;
        if (best < 0 || size[o] > size[best] || (size[o] === size[best] && o < best)) best = o;
      }
    }
    if (best < 0 || !(size[best] > size[fk])) continue;
    const key = best * 16 + fk;
    const cnt = perPair.get(key) ?? 0;
    if (cnt >= 4) continue;
    perPair.set(key, cnt + 1);
    fronts.push({ religion: best, into: fk, settlement: settlements[k].id, x: settlements[k].x, y: settlements[k].y });
  }

  return { religions, heresies, fronts, faith, heresy: heresyOf };
}
