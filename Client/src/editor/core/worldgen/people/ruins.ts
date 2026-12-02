/** Plan 12 S7 (RR26): ruins - good land a day or more from any living town, each with the reason it
 * was abandoned read off the land around it (a volcano, a worked-out seam, the sea, a wandering
 * river, a drying climate, a border, a fallen realm, else plague). Pure and seeded. */
import { cellCx, cellCy, cellDist, hash, nb, rnd } from './grid';
import { makeName, uniqueName } from './language';
import { cellOf, langAt, type SettleField, type SocietyContext } from './societyContext';
import type { Ruin, RuinReason } from './societyTypes';
import type { SettlementTier } from './types';

const DIRS = ['east', 'west', 'north', 'south'];

export function buildRuins(ctx: SocietyContext, sf: SettleField): Ruin[] {
  const { t, g, settlements, reg } = ctx;
  const inp = t.input;
  const seed = ctx.s.seed;
  if (ctx.s.ruins <= 0 || !settlements.length || !t.landCells) return [];
  const count = Math.min(60, Math.max(1, Math.round((ctx.s.ruins * settlements.length) / 8)));
  const day = Math.max(2, g.kmKnown ? 30 / g.cellKm : 2);

  const cand: Array<{ cell: number; score: number }> = [];
  for (let i = 0; i < g.n; i++) {
    if (!t.isLand[i] || t.hab[i] < 0.3 || sf.dist[i] < day) continue;
    cand.push({ cell: i, score: t.hab[i] * 0.6 + rnd(i, 0x2b1, seed) * 0.4 });
  }
  cand.sort((a, b) => b.score - a.score || a.cell - b.cell);
  const spacing = Math.max(day, Math.sqrt(t.landCells / count) * 0.4);
  const picked: number[] = [];
  for (const c of cand) {
    if (picked.length >= count) break;
    if (picked.some((p) => cellDist(g, p, c.cell) < spacing)) continue;
    picked.push(c.cell);
  }

  const volc = inp.volcanoes.map((v) => ({ cell: cellOf(ctx, v.x, v.y), active: v.active }));
  const deps = inp.deposits.map((d) => ({ cell: cellOf(ctx, d.x, d.y), ore: d.ore, richness: d.richness }));
  const mines = ctx.landmarks.filter((l) => l.kind === 'mine').map((l) => cellOf(ctx, l.x, l.y));
  const kName = (k: number): string => ctx.kingdoms[k]?.name ?? 'an older realm';

  return picked.map((cell, k) => {
    const h = rnd(cell, 0x2b2, seed);
    const e = inp.elevM[cell];
    let reason: RuinReason = 'plague';
    let why = '';
    const nearV = volc.find((v) => cellDist(g, cell, v.cell) <= 3);
    const lowDep = deps.find((d) => d.richness < 1 && cellDist(g, cell, d.cell) <= 2);
    const nearMine = mines.some((m) => cellDist(g, cell, m) <= 2);
    let river = inp.river[cell] > 0;
    let wetter = false;
    for (let d = 0; d < 8; d++) {
      const j = nb(g, cell, d);
      if (j < 0) continue;
      if (inp.river[j] > 0) river = true;
    }
    for (let dy = -3; dy <= 3 && !wetter; dy++)
      for (let dx = -3; dx <= 3; dx++) {
        const y = ((cell / g.w) | 0) + dy;
        let x = (cell % g.w) + dx;
        if (y < 0 || y >= g.h) continue;
        if (x < 0 || x >= g.w) {
          if (!g.wrapX) continue;
          x = (x + g.w) % g.w;
        }
        const j = y * g.w + x;
        if (inp.land[j] === 1 && inp.rain[j] >= inp.rain[cell] * 1.6 + 5) {
          wetter = true;
          break;
        }
      }
    const kg = reg.kingdom[cell];
    let border = -1;
    // a border within three cells along any of the eight directions
    for (let d = 0; d < 8 && border < 0 && kg >= 0; d++) {
      let j = cell;
      for (let step = 0; step < 3 && border < 0; step++) {
        j = nb(g, j, d);
        if (j < 0) break;
        const o = reg.kingdom[j];
        if (o >= 0 && o !== kg) border = o;
      }
    }
    const ni = sf.nearest[cell];
    const town = ni >= 0 ? settlements[ni]?.name : undefined;
    if (nearV) {
      reason = 'volcano';
      why = nearV.active ? 'Buried in ash when the mountain woke' : 'Buried in ash when the old volcano last erupted';
    } else if (lowDep || nearMine) {
      reason = 'mine-exhausted';
      why = lowDep ? `Abandoned when the ${lowDep.ore} ran out` : 'Abandoned when the mine was worked out';
    } else if (t.coast[cell] && (e < 60 || river)) {
      reason = 'flood';
      why = river ? 'Drowned when the river mouth flooded' : 'Drowned by a great flood from the sea';
    } else if (river && t.slope[cell] < 20 && e < 400) {
      reason = 'river-moved';
      why = `Abandoned when the river moved its bed ${DIRS[hash(cell, 0x2b3, seed) % 4]}${town ? `, towards ${town}` : ''}`;
    } else if (wetter && inp.rain[cell] < 60) {
      reason = 'climate-dried';
      why = 'Abandoned as the rains failed and the wells ran dry';
    } else if (border >= 0) {
      reason = 'war';
      why = `Burned in the border wars between ${kName(kg)} and ${kName(border)}`;
    } else if (kg < 0 || h < 0.4) {
      reason = 'kingdom-fell';
      why = kg < 0 ? 'Left when the kingdom that held these lands fell' : `A town of a realm older than ${kName(kg)}, left when it fell`;
    } else {
      why = `Emptied by plague in the days before ${kName(kg)}`;
    }
    const hab = t.hab[cell];
    const tr = rnd(cell, 0x2b4, seed);
    const wasTier: SettlementTier = hab > 0.6 && tr < 0.3 ? 'city' : tr < 0.65 ? 'town' : 'village';
    const span: Record<RuinReason, [number, number]> = {
      'river-moved': [80, 600],
      'climate-dried': [200, 1500],
      'mine-exhausted': [40, 400],
      'kingdom-fell': [300, 1500],
      plague: [60, 700],
      war: [20, 400],
      volcano: [100, 2000],
      flood: [50, 900],
    };
    const [lo, hi] = span[reason];
    const yearsAgo = Math.round((lo + (hi - lo) * rnd(cell, 0x2b5, seed)) / 10) * 10;
    const lang = langAt(ctx, reg.culture[cell] >= 0 ? cell : ni >= 0 ? ctx.cells[ni] : cell);
    const form = hash(cell, 0x2b6, seed) % 3;
    const name = uniqueName(ctx.used, (a) => {
      const base = makeName(lang, 'settlement', hash(cell, a, seed ^ 0x2b7));
      return form === 0 ? `Old ${base}` : form === 1 ? `${base} Ruins` : `Ruins of ${base}`;
    });
    return { id: `u${k}`, x: cellCx(g, cell), y: cellCy(g, cell), name, reason, why, wasTier, yearsAgo };
  });
}
