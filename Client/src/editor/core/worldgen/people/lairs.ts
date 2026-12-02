/** Plan 12 S7 (RR19): monster lairs on terrain that fits them - chromatic dragons by colour (red in
 * volcanoes and high peaks, blue in deserts, white on ice, green in old forest, black in swamps) and
 * SRD 5e creatures by terrain. Kept away from towns; a dragon's age grows with how remote and wild
 * its lair is. `creature.name` is the exact 5e stat-block name. Pure and seeded. */
import { BIOME_IDS } from '../biomes';
import { cellCx, cellCy, cellDist, rnd, hash } from './grid';
import { makeName, uniqueName } from './language';
import { cellOf, daysText, langAt, ringAround, type SettleField, type SocietyContext } from './societyContext';
import type { Lair, LairAge } from './societyTypes';

const BI = (id: (typeof BIOME_IDS)[number]): number => BIOME_IDS.indexOf(id);

export type LairTerrain = 'volcano' | 'desert' | 'ice' | 'old forest' | 'swamp' | 'mountains' | 'coast' | 'hills' | 'jungle' | 'tundra' | 'grassland';

interface CreatureDef {
  /** Dragon colour ("red") or the stat-block name ("Hydra"). */
  kind: string;
  dragon: boolean;
  weight: number;
  /** Range radius km (non-dragons). */
  rangeKm: number;
}

const D = (colour: string, weight: number): CreatureDef => ({ kind: colour, dragon: true, weight, rangeKm: 0 });
const M = (name: string, weight: number, rangeKm: number): CreatureDef => ({ kind: name, dragon: false, weight, rangeKm });

/** Creatures per terrain. Every non-dragon name is an SRD 5e stat block. */
export const LAIR_CREATURES: Record<LairTerrain, CreatureDef[]> = {
  volcano: [D('red', 3), M('Fire Giant', 1, 20), M('Chimera', 0.5, 30)],
  mountains: [D('red', 2), M('Roc', 2, 60), M('Chimera', 1, 30), M('Stone Giant', 1, 20)],
  hills: [M('Wyvern', 2, 25), M('Behir', 1, 20), M('Hill Giant', 1.5, 20), M('Manticore', 1.5, 25)],
  desert: [D('blue', 3), M('Purple Worm', 1.5, 20), M('Lamia', 1, 15)],
  ice: [D('white', 3), M('Remorhaz', 1.5, 15), M('Frost Giant', 1.5, 30)],
  tundra: [D('white', 2), M('Frost Giant', 2, 30), M('Remorhaz', 1, 15), M('Winter Wolf', 1, 25)],
  'old forest': [D('green', 3), M('Troll', 2, 10), M('Owlbear', 1, 10)],
  swamp: [D('black', 3), M('Hydra', 2, 15), M('Troll', 1, 10)],
  jungle: [D('green', 2.5), M('Hydra', 1, 15)],
  coast: [M('Dragon Turtle', 2, 60), M('Kraken', 0.3, 60)],
  grassland: [M('Bulette', 2, 10), M('Gorgon', 1, 15), M('Manticore', 0.5, 25)],
};

const AGE_KM: Record<LairAge, number> = { wyrmling: 15, young: 30, adult: 80, ancient: 160 };

/** The exact 5e stat-block name of a chromatic dragon of an age. */
export function dragonName(colour: string, age: LairAge): string {
  const C = colour[0].toUpperCase() + colour.slice(1);
  if (age === 'wyrmling') return `${C} Dragon Wyrmling`;
  return `${age === 'young' ? 'Young' : age === 'adult' ? 'Adult' : 'Ancient'} ${C} Dragon`;
}

const PHRASE: Record<LairTerrain, string> = {
  volcano: 'In the crater of a volcano',
  mountains: 'Among the high peaks',
  hills: 'In caves under the hills',
  desert: 'Beneath the dunes of the deep desert',
  ice: 'In ice caves under the glacier',
  tundra: 'Out on the frozen barrens',
  'old forest': 'In the heart of the old forest',
  swamp: 'Deep in the swamp',
  jungle: 'In the depths of the jungle',
  coast: 'In sea caves off the coast',
  grassland: 'Under the open plains',
};

const NOUN: Record<LairTerrain, string> = {
  volcano: 'Caldera',
  mountains: 'Crags',
  hills: 'Tors',
  desert: 'Wastes',
  ice: 'Glacier',
  tundra: 'Barrens',
  'old forest': 'Wood',
  swamp: 'Fen',
  jungle: 'Thicket',
  coast: 'Deeps',
  grassland: 'Downs',
};

/** Classify a land cell (null = nothing lairs here). */
export function lairTerrainAt(ctx: SocietyContext, i: number, volcanoCells: number[], dSettle: number): LairTerrain | null {
  const { t, g } = ctx;
  const inp = t.input;
  if (!t.isLand[i]) return null;
  for (const v of volcanoCells) if (cellDist(g, i, v) <= 1.5) return 'volcano';
  const b = inp.biome[i];
  const e = inp.elevM[i];
  if (b === BI('ice')) return 'ice';
  if (b === BI('tundra')) return 'tundra';
  if (e >= 2200 || b === BI('alpine')) return 'mountains';
  if (b === BI('desert')) return 'desert';
  if (b === BI('swamp') || b === BI('mangrove')) return 'swamp';
  if (b === BI('rainforest')) return 'jungle';
  if (inp.forest[i] >= 200 && dSettle >= 3) return 'old forest';
  if (e >= 600) return 'hills';
  if (t.coast[i]) return 'coast';
  if (b === BI('grassland') || b === BI('savanna') || b === BI('shrubland')) return 'grassland';
  return null;
}

const WILD: Record<LairTerrain, number> = { volcano: 1, mountains: 1, ice: 1, tundra: 0.8, desert: 0.8, 'old forest': 0.7, swamp: 0.7, jungle: 0.8, hills: 0.5, coast: 0.5, grassland: 0.3 };

export function buildLairs(ctx: SocietyContext, sf: SettleField): Lair[] {
  const { t, g, settlements } = ctx;
  const seed = ctx.s.seed;
  if (ctx.s.lairs <= 0 || !t.landCells) return [];
  const volcanoCells = t.input.volcanoes.map((v) => cellOf(ctx, v.x, v.y));
  const minD = Math.max(2, g.kmKnown ? 25 / g.cellKm : 2);
  const terr: Array<LairTerrain | null> = new Array(g.n).fill(null);
  let fitCells = 0;
  let fitArea = 0;
  const cand: Array<{ cell: number; score: number }> = [];
  for (let i = 0; i < g.n; i++) {
    if (!t.isLand[i]) continue;
    const d = settlements.length ? sf.dist[i] : Infinity;
    if (d < minD) continue;
    const tt = lairTerrainAt(ctx, i, volcanoCells, d);
    if (!tt) continue;
    terr[i] = tt;
    fitCells++;
    fitArea += t.rowArea[(i / g.w) | 0];
    const wild = Math.min(1, d === Infinity ? 1 : d / (minD * 4));
    cand.push({ cell: i, score: wild * 0.5 + WILD[tt] * 0.3 + (tt === 'volcano' ? 0.4 : 0) + rnd(i, 0x1a1, seed) * 0.4 });
  }
  if (!fitCells) return [];
  let count = g.kmKnown ? Math.round((ctx.s.lairs * fitArea) / 300_000) : Math.round(ctx.s.lairs * (fitCells / g.n) * 15);
  count = Math.max(1, Math.min(80, count));
  cand.sort((a, b) => b.score - a.score || a.cell - b.cell);
  const spacing = Math.max(minD, Math.sqrt(fitCells / count) * 0.5);
  const picked: number[] = [];
  for (const c of cand) {
    if (picked.length >= count) break;
    if (picked.some((p) => cellDist(g, p, c.cell) < spacing)) continue;
    picked.push(c.cell);
  }

  return picked.map((cell, k) => {
    const tt = terr[cell] as LairTerrain;
    const defs = LAIR_CREATURES[tt];
    let tw = 0;
    for (const d of defs) tw += d.weight;
    let r = rnd(cell, 0x1a2, seed) * tw;
    let def = defs[defs.length - 1];
    for (const d of defs) {
      r -= d.weight;
      if (r < 0) {
        def = d;
        break;
      }
    }
    const dCells = settlements.length ? sf.dist[cell] : Infinity;
    const dKm = dCells === Infinity ? 1000 : dCells * g.cellKm;
    let age: LairAge | null = null;
    let name: string;
    let family: string;
    let rangeKm: number;
    if (def.dragon) {
      // remote + wild -> older; ancients are rare even then (about one remote dragon in three)
      const x = 0.5 * Math.min(1, dKm / 300) + 0.25 * WILD[tt] + 0.25 * rnd(cell, 0x1a3, seed);
      const ancient = x >= 0.85 && dKm >= 120 && rnd(cell, 0x1a5, seed) < 0.35;
      age = ancient ? 'ancient' : x >= 0.62 ? 'adult' : x >= 0.4 ? 'young' : 'wyrmling';
      name = dragonName(def.kind, age);
      family = `${def.kind} dragon`;
      rangeKm = AGE_KM[age];
    } else {
      name = def.kind;
      family = def.kind.toLowerCase();
      rangeKm = def.rangeKm;
    }
    const x = cellCx(g, cell);
    const y = cellCy(g, cell);
    // why: the terrain, the realm, how far from the nearest town
    let phrase = PHRASE[tt];
    if (tt === 'volcano') {
      let best = -1;
      let bd = Infinity;
      t.input.volcanoes.forEach((_, j) => {
        const d = cellDist(g, cell, volcanoCells[j]);
        if (d < bd) {
          bd = d;
          best = j;
        }
      });
      phrase = best >= 0 && t.input.volcanoes[best].active ? 'In the crater of an active volcano' : 'In the cold crater of a dormant volcano';
    }
    const kg = ctx.reg.kingdom[cell];
    const where = kg >= 0 && ctx.kingdoms[kg] ? `in ${ctx.kingdoms[kg].name}` : 'beyond the borders of any realm';
    const ni = sf.nearest[cell];
    const far = ni >= 0 && settlements[ni] ? `, ${daysText(Math.max(1, Math.round(dKm / 30)))} from ${settlements[ni].name}` : '';
    const why = `${phrase} ${where}${far}`;
    const lang = langAt(ctx, ctx.reg.culture[cell] >= 0 ? cell : ni >= 0 ? ctx.cells[ni] : cell);
    const form = hash(cell, 0x1a4, seed) % 3;
    const lairName = uniqueName(ctx.used, (a) => {
      const proper = makeName(lang, 'settlement', hash(cell, a, seed ^ 0x1a17));
      if (def.dragon) return form === 0 ? `${proper}'s Lair` : `Lair of ${proper}`;
      if (form === 0) return `The ${def.kind} ${NOUN[tt]}`;
      return `The ${proper} ${NOUN[tt]}`;
    });
    return { id: `z${k}`, x, y, creature: { name, family }, age, rangeKm, range: ringAround(g, x, y, rangeKm), terrain: tt, why, name: lairName };
  });
}
