/** Plan 12 S7 (NM8): the society stage - economy (RR20) -> trade routes (F11) + demographics (F10)
 * -> religions, heresies, missionary fronts (F16) -> monster lairs (RR19) -> ruins (RR26). Runs at
 * the end of `buildPeople` and only READS what S6 made. Pure, seeded, integer hashes only; pinned by
 * `societyFingerprint` (build.ts). */
import { buildEconomy, demographicsFor, GOOD_INFO, rawWealth } from './economy';
import { buildFaiths } from './faiths';
import { buildLairs } from './lairs';
import { buildRuins } from './ruins';
import { settleField, type SocietyContext } from './societyContext';
import type { Good, KingdomStats, SocietyResult } from './societyTypes';
import { buildTrade } from './trade';

export { GOOD_INFO, GOODS, demographicsFor, surveyRadius } from './economy';
export { dragonName, LAIR_CREATURES } from './lairs';
export type { SocietyContext } from './societyContext';

type StageFn = <T>(id: string, fn: () => T) => T;

const TIER_W = { capital: 4, city: 3, town: 2, village: 1 } as const;

/** Stage ids (the editor maps them to progress rows): economy, trade, faiths, lairs, ruins. */
export function buildSociety(ctx: SocietyContext, stage: StageFn = (_id, fn) => fn()): SocietyResult {
  const { settlements } = ctx;
  const economy = stage('economy', () => buildEconomy(ctx));
  const trade = stage('trade', () => {
    const tr = buildTrade(ctx, economy);
    economy.forEach((e, k) => {
      const st = settlements[k];
      e.wealth = rawWealth(e.export, st.tier, tr.links[k], ctx.cells[k], ctx.s.seed);
      e.demographics = demographicsFor(st.population, st.tier, e.wealth, tr.routesAt[k], ctx.net.degree[k] ?? 0);
    });
    return tr;
  });
  const faiths = stage('faiths', () => {
    const f = buildFaiths(ctx);
    economy.forEach((e, k) => {
      e.faith = f.faith[k];
      e.heresy = f.heresy[k];
    });
    return f;
  });
  const { lairs, sf } = stage('lairs', () => {
    const field = settleField(ctx);
    return { lairs: buildLairs(ctx, field), sf: field };
  });
  const ruins = stage('ruins', () => buildRuins(ctx, sf));

  const kingdoms: KingdomStats[] = ctx.kingdoms.map((_, kg) => {
    let population = 0;
    let soldiers = 0;
    const byGood = new Map<Good, number>();
    const byFaith = new Map<number, number>();
    settlements.forEach((st, k) => {
      if (st.kingdom !== kg) return;
      const e = economy[k];
      population += st.population;
      soldiers += e.demographics.soldiers;
      byGood.set(e.export, (byGood.get(e.export) ?? 0) + GOOD_INFO[e.export].value * TIER_W[st.tier]);
      if (e.faith >= 0) byFaith.set(e.faith, (byFaith.get(e.faith) ?? 0) + st.population);
    });
    let chiefExport: Good | null = null;
    let bv = 0;
    for (const [gd, v] of byGood) if (v > bv || (v === bv && chiefExport !== null && gd < chiefExport)) [chiefExport, bv] = [gd, v];
    let faith = -1;
    let fv = 0;
    for (const [f, v] of byFaith) if (v > fv || (v === fv && f < faith)) [faith, fv] = [f, v];
    return { population, soldiers, chiefExport, faith };
  });

  return { economy, tradeRoutes: trade.routes, religions: faiths.religions, heresies: faiths.heresies, fronts: faiths.fronts, lairs, ruins, kingdoms };
}
