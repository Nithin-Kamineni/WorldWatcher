/** Plan 12 S7 (RR20, F10): what each settlement sells, what it lacks, how rich it is and how many
 * soldiers / inns / temples / casters it has. A settlement looks at what lies within a day or two
 * (ore deposits, farmland, forest, pasture, coast, mountains) and sells the best of it - rarity
 * sets the value. Pure, seeded, integer hashes only. */
import { BIOME_IDS } from '../biomes';
import { cellDist, clamp01, type Grid, rnd } from './grid';
import { TIER_RANK, type SocietyContext } from './societyContext';
import type { Demographics, Good, GoodInfo, SettlementEconomy } from './societyTypes';
import type { SettlementTier } from './types';

export const GOODS: readonly Good[] = [
  'grain',
  'wool',
  'cattle',
  'horses',
  'fish',
  'salt',
  'timber',
  'furs',
  'wine',
  'olive-oil',
  'cotton',
  'spices',
  'dyes',
  'silk',
  'pearls',
  'amber',
  'marble',
  'coal',
  'iron',
  'copper',
  'tin',
  'silver',
  'gold',
  'gems',
  'mithril',
  'adamantine',
  'cloth',
  'tools',
];

const gi = (id: Good, name: string, rarity: 1 | 2 | 3, value: number, source: string): GoodInfo => ({ id, name, rarity, value, source });

export const GOOD_INFO: Record<Good, GoodInfo> = {
  grain: gi('grain', 'Grain', 1, 1, 'Farmland'),
  wool: gi('wool', 'Wool', 1, 4, 'Pastures'),
  cattle: gi('cattle', 'Cattle', 1, 5, 'Pastures'),
  horses: gi('horses', 'Horses', 2, 12, 'Horse runs'),
  fish: gi('fish', 'Fish', 1, 3, 'Fishing grounds'),
  salt: gi('salt', 'Sea salt', 1, 6, 'Salt pans'),
  timber: gi('timber', 'Timber', 1, 3, 'Timber camps'),
  furs: gi('furs', 'Furs', 2, 14, 'Trapping grounds'),
  wine: gi('wine', 'Wine', 2, 10, 'Vineyards'),
  'olive-oil': gi('olive-oil', 'Olive oil', 2, 9, 'Olive groves'),
  cotton: gi('cotton', 'Cotton', 2, 8, 'Cotton fields'),
  spices: gi('spices', 'Spices', 3, 30, 'Spice gardens'),
  dyes: gi('dyes', 'Dyes', 2, 16, 'Dye plantations'),
  silk: gi('silk', 'Silk', 3, 35, 'Silk farms'),
  pearls: gi('pearls', 'Pearls', 3, 40, 'Pearl beds'),
  amber: gi('amber', 'Amber', 3, 25, 'Amber shores'),
  marble: gi('marble', 'Marble', 2, 12, 'Marble quarry'),
  coal: gi('coal', 'Coal', 1, 5, 'Coal pits'),
  iron: gi('iron', 'Iron', 1, 8, 'Iron mine'),
  copper: gi('copper', 'Copper', 2, 10, 'Copper mine'),
  tin: gi('tin', 'Tin', 2, 12, 'Tin mine'),
  silver: gi('silver', 'Silver', 3, 30, 'Silver mine'),
  gold: gi('gold', 'Gold', 3, 50, 'Gold mine'),
  gems: gi('gems', 'Gems', 3, 60, 'Gem mines'),
  mithril: gi('mithril', 'Mithril', 3, 100, 'Mithril delve'),
  adamantine: gi('adamantine', 'Adamantine', 3, 90, 'Adamantine delve'),
  cloth: gi('cloth', 'Cloth', 1, 7, 'Weavers'),
  tools: gi('tools', 'Tools', 1, 8, 'Smithies'),
};

/** Ore names (featureLists.ts ORES) -> goods. */
const ORE_GOOD: Record<string, Good> = { copper: 'copper', gold: 'gold', silver: 'silver', iron: 'iron', coal: 'coal', salt: 'salt', gems: 'gems', tin: 'tin', mithril: 'mithril', adamantine: 'adamantine' };

const GI = new Map<Good, number>(GOODS.map((g, k) => [g, k]));
const ix = (g: Good): number => GI.get(g) as number;

const BI = (id: (typeof BIOME_IDS)[number]): number => BIOME_IDS.indexOf(id);
const B_TUNDRA = BI('tundra');
const B_ALPINE = BI('alpine');
const B_TAIGA = BI('taiga');
const B_TEMPF = BI('temperate-forest');
const B_GRASS = BI('grassland');
const B_SHRUB = BI('shrubland');
const B_DESERT = BI('desert');
const B_SAVANNA = BI('savanna');
const B_RAIN = BI('rainforest');

/** Land categories surveyed around a settlement (nearest cell of each is the export's source). */
const Cat = {
  Farm: 0,
  Forest: 1,
  ColdForest: 2,
  Pasture: 3,
  Mount: 4,
  Tropic: 5,
  Med: 6,
  Olive: 7,
  Cotton: 8,
  Silk: 9,
  Coast: 10,
  CoastWarmDry: 11,
  CoastWarm: 12,
  CoastCold: 13,
  LakeShore: 14,
  COUNT: 15,
} as const;
type Cat = number;

/** Which category a good's source cell is taken from (-1 = deposits / none). */
const CAT_OF: Partial<Record<Good, Cat>> = {
  grain: Cat.Farm,
  wool: Cat.Pasture,
  cattle: Cat.Pasture,
  horses: Cat.Pasture,
  fish: Cat.Coast,
  timber: Cat.Forest,
  furs: Cat.ColdForest,
  wine: Cat.Med,
  'olive-oil': Cat.Olive,
  cotton: Cat.Cotton,
  spices: Cat.Tropic,
  dyes: Cat.Tropic,
  silk: Cat.Silk,
  pearls: Cat.CoastWarm,
  amber: Cat.CoastCold,
  marble: Cat.Mount,
};

export interface Survey {
  /** 0..1+ how much of each good (GOODS order) the land around offers. */
  presence: Float64Array;
  /** Source per good: image px + what (deposits), or a category cell. */
  srcX: Float64Array;
  srcY: Float64Array;
  srcWhat: string[];
}

/** Survey radius in cells: a day or two (~45 km), a few cells when the map has no km. */
export function surveyRadius(g: Grid): number {
  if (!g.kmKnown) return 3;
  return Math.max(1.5, Math.min(12, 45 / g.cellKm));
}

export function surveyAround(ctx: SocietyContext, k: number, R: number): Survey {
  const { t, g } = ctx;
  const inp = t.input;
  const seed = ctx.s.seed;
  const c = ctx.cells[k];
  const cx = c % g.w;
  const cy = (c / g.w) | 0;
  const cnt = new Float64Array(Cat.COUNT);
  const near = new Int32Array(Cat.COUNT).fill(-1);
  const nearD = new Float64Array(Cat.COUNT).fill(Infinity);
  let nL = 0;
  let soilSum = 0;
  let pDry = 0;
  let pHill = 0;
  let medHill = 0;
  const Ry = Math.ceil(R);
  const mark = (cat: Cat, j: number, d: number, wgt = 1): void => {
    cnt[cat] += wgt;
    if (d < nearD[cat] || (d === nearD[cat] && j < near[cat])) {
      nearD[cat] = d;
      near[cat] = j;
    }
  };
  for (let dy = -Ry; dy <= Ry; dy++) {
    const y = cy + dy;
    if (y < 0 || y >= g.h) continue;
    const Rx = Math.min(Math.ceil(R / g.cosLat[y]), g.wrapX ? (g.w >> 1) - 1 : g.w);
    for (let dx = -Rx; dx <= Rx; dx++) {
      let x = cx + dx;
      if (x < 0 || x >= g.w) {
        if (!g.wrapX) continue;
        x = (x + g.w) % g.w;
      }
      const j = y * g.w + x;
      if (!t.isLand[j]) continue;
      const d = cellDist(g, c, j);
      if (d > R) continue;
      nL++;
      const b = inp.biome[j];
      const f = inp.forest[j];
      const e = inp.elevM[j];
      const sl = t.slope[j];
      const tm = inp.tMean[j];
      const rn = inp.rain[j];
      const open = b === B_GRASS || b === B_SHRUB || b === B_SAVANNA || b === B_TEMPF || b === 255;
      if (open && inp.soil[j] >= 110 && sl < 35 && f < 170 && tm >= 3) {
        mark(Cat.Farm, j, d);
        soilSum += inp.soil[j];
      }
      if (f >= 150 || b === B_TAIGA) {
        if (b === B_TAIGA || b === B_TUNDRA || tm <= 2) mark(Cat.ColdForest, j, d);
        else mark(Cat.Forest, j, d);
      } else if (b === B_TUNDRA) mark(Cat.ColdForest, j, d, 0.5);
      if ((b === B_GRASS || b === B_SHRUB || b === B_SAVANNA || b === 255) && f < 120) {
        mark(Cat.Pasture, j, d);
        if (rn < 60) pDry++;
        if (sl >= 15 || e >= 500 || tm < 8) pHill++;
      }
      if (e >= 1300 || b === B_ALPINE) mark(Cat.Mount, j, d);
      if ((tm >= 21 && rn >= 100 && b !== B_DESERT) || b === B_RAIN) mark(Cat.Tropic, j, d);
      if (tm >= 12 && tm <= 22 && rn >= 25 && rn <= 75 && b !== B_DESERT) {
        mark(Cat.Med, j, d);
        if (sl >= 10) medHill++;
      }
      if (tm >= 15 && tm <= 24 && rn >= 20 && rn <= 65 && b !== B_DESERT) mark(Cat.Olive, j, d);
      if (tm >= 18 && rn >= 40 && rn <= 140 && sl < 25 && (t.freshDist[j] <= 2 || rn >= 70)) mark(Cat.Cotton, j, d);
      if (tm >= 14 && tm <= 26 && rn >= 90) mark(Cat.Silk, j, d);
      if (t.coast[j]) {
        mark(Cat.Coast, j, d);
        if (tm >= 16 && rn < 70) mark(Cat.CoastWarmDry, j, d);
        if (tm >= 22) mark(Cat.CoastWarm, j, d);
        if (tm <= 8) mark(Cat.CoastCold, j, d);
      } else if (t.freshDist[j] === 0 && inp.river[j] === 0) mark(Cat.LakeShore, j, d);
    }
  }
  const share = (cat: Cat, mul: number): number => Math.min(1, (cnt[cat] / Math.max(1, nL)) * mul);
  const h = (salt: number): number => rnd(c, salt, seed);
  const p = new Float64Array(GOODS.length);
  const srcX = new Float64Array(GOODS.length).fill(NaN);
  const srcY = new Float64Array(GOODS.length).fill(NaN);
  const srcWhat: string[] = GOODS.map((gd) => GOOD_INFO[gd].source);

  const farm = share(Cat.Farm, 1.5);
  p[ix('grain')] = farm * (0.5 + (cnt[Cat.Farm] ? soilSum / cnt[Cat.Farm] / 255 : 0));
  const med = share(Cat.Med, 2);
  p[ix('wine')] = med * (0.6 + 0.4 * Math.min(1, (medHill / Math.max(1, cnt[Cat.Med])) * 4)) * (h(0xe01) < 0.65 ? 1 : 0.6);
  p[ix('olive-oil')] = share(Cat.Olive, 2) * (h(0xe02) < 0.6 ? 1 : 0.5);
  p[ix('cotton')] = share(Cat.Cotton, 1.5);
  const trop = share(Cat.Tropic, 1.6);
  p[ix('spices')] = trop * (h(0xe03) < 0.6 ? 1 : 0.5);
  p[ix('dyes')] = trop * (h(0xe04) < 0.5 ? 0.9 : 0.3);
  p[ix('silk')] = share(Cat.Silk, 1.4) * (h(0xe05) < 0.3 ? 1.1 : 0.25);
  p[ix('timber')] = share(Cat.Forest, 1.4);
  p[ix('furs')] = share(Cat.ColdForest, 1.6);
  const past = share(Cat.Pasture, 1.4);
  const nP = Math.max(1, cnt[Cat.Pasture]);
  const dry = pDry / nP;
  const hill = pHill / nP;
  p[ix('horses')] = past * dry;
  p[ix('wool')] = past * hill * (1 - 0.5 * dry);
  p[ix('cattle')] = past * Math.max(0, 1 - Math.max(dry, hill));
  if (cnt[Cat.Coast] > 0) p[ix('fish')] = Math.min(1, 0.45 + share(Cat.Coast, 2)) * (ctx.settlements[k].port ? 1.15 : 1);
  else if (cnt[Cat.LakeShore] > 0) p[ix('fish')] = 0.4;
  if (cnt[Cat.CoastWarmDry] > 0) p[ix('salt')] = 0.5 + share(Cat.CoastWarmDry, 2) * 0.5;
  if (cnt[Cat.CoastWarm] > 0 && h(0xe06) < 0.4) p[ix('pearls')] = 0.55;
  if (cnt[Cat.CoastCold] > 0 && h(0xe07) < 0.4) p[ix('amber')] = 0.5;
  p[ix('marble')] = share(Cat.Mount, 1.2) * (h(0xe08) < 0.5 ? 1 : 0.4);
  for (const [gd, cat] of Object.entries(CAT_OF) as Array<[Good, Cat]>) {
    const j = near[cat];
    if (j >= 0) {
      srcX[ix(gd)] = ((j % g.w) + 0.5) * g.sx;
      srcY[ix(gd)] = (((j / g.w) | 0) + 0.5) * g.sy;
    }
  }
  // fish from a lake shore
  if (cnt[Cat.Coast] === 0 && near[Cat.LakeShore] >= 0) {
    const j = near[Cat.LakeShore];
    srcX[ix('fish')] = ((j % g.w) + 0.5) * g.sx;
    srcY[ix('fish')] = (((j / g.w) | 0) + 0.5) * g.sy;
    srcWhat[ix('fish')] = 'Lake fisheries';
  }
  if (cnt[Cat.CoastWarmDry] > 0) {
    const j = near[Cat.CoastWarmDry];
    srcX[ix('salt')] = ((j % g.w) + 0.5) * g.sx;
    srcY[ix('salt')] = (((j / g.w) | 0) + 0.5) * g.sy;
  }

  // deposits within reach: that metal (mithril / adamantine only sometimes worked)
  let dk = 0;
  for (const dp of inp.deposits) {
    dk++;
    const gd = ORE_GOOD[dp.ore];
    if (!gd) continue;
    const gx = Math.floor(dp.x / g.sx);
    const gy = Math.floor(dp.y / g.sy);
    if (gy < 0 || gy >= g.h) continue;
    const cell = gy * g.w + (((gx % g.w) + g.w) % g.w);
    if (cellDist(g, c, cell) > R) continue;
    if ((gd === 'mithril' || gd === 'adamantine') && h(0xe10 + dk) >= 0.6) continue;
    const v = 0.55 + 0.45 * Math.min(1, Math.max(0, dp.richness) / 2);
    const q = ix(gd);
    if (v > p[q]) {
      p[q] = v;
      srcX[q] = dp.x;
      srcY[q] = dp.y;
      srcWhat[q] = gd === 'salt' ? 'Salt mine' : GOOD_INFO[gd].source;
    }
  }
  return { presence: p, srcX, srcY, srcWhat };
}

const TIER_F: Record<SettlementTier, number> = { capital: 1, city: 0.7, town: 0.45, village: 0.2 };

/** 0..1: the export's value, the tier, and (once routes exist) the trade it carries. */
export function wealthOf(good: Good, tier: SettlementTier, tradeLinks: number, jitter: number): number {
  const vf = Math.min(1, Math.sqrt(GOOD_INFO[good].value) / 8);
  return Math.round(clamp01(0.42 * vf + 0.33 * TIER_F[tier] + 0.2 * Math.min(1, tradeLinks / 4) + 0.05 * jitter) * 100) / 100;
}

/** `wealthOf` with the settlement's own seeded jitter (the same before and after trade). */
export function rawWealth(good: Good, tier: SettlementTier, tradeLinks: number, cell: number, seed: number): number {
  return wealthOf(good, tier, tradeLinks, rnd(cell, 0xe11, seed) * 2 - 1);
}

const LUXURIES: readonly Good[] = ['wine', 'spices', 'silk', 'pearls', 'furs', 'dyes', 'olive-oil', 'amber'];

/** Draft economies (no trade yet): export + source, imports, pre-trade wealth. */
export function buildEconomy(ctx: SocietyContext): SettlementEconomy[] {
  const { settlements } = ctx;
  const seed = ctx.s.seed;
  const R = surveyRadius(ctx.g);
  const surveys = settlements.map((_, k) => surveyAround(ctx, k, R));
  const out: SettlementEconomy[] = [];
  settlements.forEach((st, k) => {
    const sv = surveys[k];
    const p = sv.presence;
    const c = ctx.cells[k];
    let best = -1;
    let bv = -Infinity;
    for (let q = 0; q < GOODS.length; q++) {
      if (p[q] < 0.15) continue;
      const v = p[q] * (0.75 + 0.2 * GOOD_INFO[GOODS[q]].rarity) + 0.08 * rnd(c, 0xec0 + q, seed);
      if (v > bv) {
        bv = v;
        best = q;
      }
    }
    let good: Good;
    let source: SettlementEconomy['exportSource'] = null;
    const big = st.tier === 'capital' || st.tier === 'city';
    if (best >= 0 && !(big && GOOD_INFO[GOODS[best]].rarity === 1)) {
      good = GOODS[best];
    } else if (big) {
      // nothing special nearby: the city's own crafts
      good = p[ix('iron')] > 0.15 || p[ix('coal')] > 0.15 || rnd(c, 0xec1, seed) < 0.4 ? 'tools' : 'cloth';
    } else {
      // a little of something: the best of what there is, else the commonest fallback
      let b2 = -1;
      let v2 = 0;
      for (let q = 0; q < GOODS.length; q++)
        if (p[q] > v2) {
          v2 = p[q];
          b2 = q;
        }
      good = b2 >= 0 ? GOODS[b2] : st.port ? 'fish' : 'grain';
    }
    if (good !== 'cloth' && good !== 'tools') {
      const q = ix(good);
      const x = Number.isNaN(sv.srcX[q]) ? st.x : sv.srcX[q];
      const y = Number.isNaN(sv.srcY[q]) ? st.y : sv.srcY[q];
      source = { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, what: sv.srcWhat[q] };
    }

    // imports: what it lacks among the needs, most needed first
    const needs: Array<[Good, number]> = [];
    const lacks = (gd: Good, th = 0.2): boolean => p[ix(gd)] < th && good !== gd;
    if (lacks('grain')) needs.push(['grain', 1 + 0.1 * TIER_RANK[st.tier]]);
    if (lacks('salt')) needs.push(['salt', 0.85]);
    if (lacks('timber', 0.15) && p[ix('furs')] < 0.15) needs.push(['timber', 0.7]);
    if (p[ix('iron')] < 0.2) {
      const metal: Good = big || good === 'tools' ? 'iron' : 'tools';
      if (metal !== good) needs.push([metal, 0.6]);
    }
    if (good !== 'cloth' && p[ix('wool')] < 0.2 && p[ix('cotton')] < 0.2 && p[ix('silk')] < 0.2 && st.tier !== 'village') needs.push(['cloth', 0.5]);
    needs.sort((a, b) => b[1] - a[1]);
    const cap = st.tier === 'village' ? 1 : st.tier === 'town' ? 2 : 3;
    const pre = rawWealth(good, st.tier, 0, c, seed);
    const rich = pre >= 0.5 && st.tier !== 'village';
    const imports: Good[] = needs.slice(0, rich ? cap - 1 : cap).map((n) => n[0]);
    if (rich) {
      const cands = LUXURIES.filter((l) => l !== good && !imports.includes(l) && p[ix(l)] < 0.15);
      if (cands.length) imports.push(cands[hashPick(c, seed, cands.length)]);
    }
    if (!imports.length) imports.push(good === 'tools' ? 'cloth' : 'tools');
    out.push({ settlement: st.id, export: good, exportSource: source, imports, wealth: pre, faith: -1, heresy: -1, demographics: { population: st.population, soldiers: 0, inns: 0, temples: 0, casters: 0 }, trade: [] });
  });
  // luxuries: prefer one somebody actually sells (a second pass, so the order of settlements doesn't matter)
  const sold = new Set(out.map((e) => e.export));
  out.forEach((e, k) => {
    const last = e.imports[e.imports.length - 1];
    if (!LUXURIES.includes(last) || sold.has(last) || e.imports.length === 0) return;
    const p = surveys[k].presence;
    const alt = LUXURIES.filter((l) => sold.has(l) && l !== e.export && !e.imports.includes(l) && p[ix(l)] < 0.15);
    if (alt.length) e.imports[e.imports.length - 1] = alt[hashPick(ctx.cells[k], seed ^ 0x5d, alt.length)];
  });
  return out;
}

function hashPick(cell: number, seed: number, n: number): number {
  return Math.min(n - 1, Math.floor(rnd(cell, 0xe12, seed) * n));
}

/** F10: medieval rules of thumb. Monotone in population for a fixed tier / wealth / links. */
export function demographicsFor(population: number, tier: SettlementTier, wealth: number, routes: number, roads: number): Demographics {
  const P = Math.max(0, population);
  const w = clamp01(wealth);
  let soldiers = Math.round(P * 0.01 * (0.8 + 0.4 * w));
  if (tier === 'capital') soldiers += Math.round(P * 0.01) + 200;
  let inns: number;
  let temples: number;
  let casters: number;
  if (tier === 'village') {
    inns = roads > 0 || P >= 300 ? 1 : 0;
    temples = 1;
    casters = 0;
  } else {
    inns = Math.max(1, Math.round(P / 2000 + routes * 0.5));
    temples = Math.round(P / 4000) + 1;
    casters = Math.round((P / 1500) * (0.5 + w));
    if (tier === 'city') casters = Math.max(2, casters);
    if (tier === 'capital') casters = Math.max(3, casters);
  }
  return { population: P, soldiers, inns, temples, casters };
}
