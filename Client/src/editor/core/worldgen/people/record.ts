/** Plan 12 S6: `doc.people` - normalising a stored record (never throws, drops junk) and its one-line
 * summary. The record is written by the editor side (applyPeople.ts).
 *
 * Plan 12 S7: version 2 (`societyRecord.ts`, `PeopleRecordV2`) adds economy / faith / heraldry facts
 * per settlement and kingdom plus religions, heresies, missionary fronts, lairs, ruins and trade
 * routes. A v1 record loads with those lists empty. */
import { normalizePeopleSettings } from './settings';
import { normalizeKingdomSociety, normalizeSettlementSociety, normalizeSocietyLists, type PeopleRecordV2 } from './societyRecord';
import { LANDMARK_KINDS, SETTLEMENT_TIERS, type ChokeReason, type LandmarkKind, type LandmarkTier, type PeopleRecord, type SettlementTier, type SiteReason, type StrongholdKind } from './types';

export const PEOPLE_VERSION = 2;

const SITE_REASONS: readonly SiteReason[] = ['harbour', 'river-mouth', 'confluence', 'ford', 'pass', 'mine', 'crossroads', 'holy', 'oasis', 'farmland', 'lake', 'hill'];
const STRONGHOLD_KINDS: readonly StrongholdKind[] = ['castle', 'toll', 'watchtower'];
const CHOKE_REASONS: readonly ChokeReason[] = ['pass', 'bridge', 'river-mouth', 'border', 'ford', 'strait'];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const int = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : d);
const fin = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []);
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | null => (typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : null);
const list = <T>(v: unknown, f: (o: Obj) => T | null): T[] => {
  if (!Array.isArray(v)) return [];
  const out: T[] = [];
  for (const x of v) {
    if (!isObj(x)) continue;
    const r = f(x);
    if (r) out.push(r);
  }
  return out;
};

export function normalizePeopleRecord(raw: unknown): PeopleRecordV2 | null {
  try {
    if (!isObj(raw)) return null;
    const settlements = list(raw.settlements, (o) => {
      const pinId = str(o.pinId);
      const name = str(o.name);
      const tier = oneOf<SettlementTier>(o.tier, SETTLEMENT_TIERS);
      if (!pinId || !name || !tier) return null;
      return { pinId, name, tier, reason: oneOf<SiteReason>(o.reason, SITE_REASONS) ?? 'farmland', population: Math.max(0, int(o.population, 0)), port: o.port === true, culture: int(o.culture, -1), kingdom: int(o.kingdom, -1), province: int(o.province, -1), ...normalizeSettlementSociety(o) };
    });
    const kingdoms = list(raw.kingdoms, (o) => {
      const name = str(o.name);
      if (!name) return null;
      const k: PeopleRecordV2['kingdoms'][number] = {
        regionIds: strs(o.regionIds),
        name,
        culture: int(o.culture, -1),
        areaKm2: Math.max(0, fin(o.areaKm2, 0)),
        provinces: list(o.provinces, (p) => {
          const pn = str(p.name);
          return pn ? { regionIds: strs(p.regionIds), name: pn } : null;
        }),
      };
      const f = str(o.factionId);
      if (f) k.factionId = f;
      const c = str(o.capital);
      if (c) k.capital = c;
      return { ...k, ...normalizeKingdomSociety(o) };
    });
    const cultures = list(raw.cultures, (o) => {
      const name = str(o.name);
      if (!name) return null;
      return { name, language: str(o.language) ?? name, regionIds: strs(o.regionIds) };
    });
    const strongholds = list(raw.strongholds, (o) => {
      const pinId = str(o.pinId);
      const name = str(o.name);
      const kind = oneOf<StrongholdKind>(o.kind, STRONGHOLD_KINDS);
      if (!pinId || !name || !kind) return null;
      return { pinId, name, kind, reason: oneOf<ChokeReason>(o.reason, CHOKE_REASONS) ?? 'border', kingdom: int(o.kingdom, -1) };
    });
    const landmarks = list(raw.landmarks, (o) => {
      const pinId = str(o.pinId);
      const name = str(o.name);
      const kind = oneOf<LandmarkKind>(o.kind, LANDMARK_KINDS);
      if (!pinId || !name || !kind) return null;
      const tier = Math.max(1, Math.min(5, int(o.tier, 3))) as LandmarkTier;
      return { pinId, name, kind, tier, why: typeof o.why === 'string' ? o.why : '' };
    });
    return {
      version: Math.max(1, int(raw.version, PEOPLE_VERSION)),
      settings: normalizePeopleSettings(isObj(raw.settings) ? (raw.settings as never) : null),
      settlements,
      kingdoms,
      cultures,
      strongholds,
      landmarks,
      roads: Math.max(0, int(raw.roads, 0)),
      seaLanes: Math.max(0, int(raw.seaLanes, 0)),
      generatedAt: typeof raw.generatedAt === 'string' ? raw.generatedAt : '',
      ...normalizeSocietyLists(raw),
    };
  } catch {
    return null;
  }
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** One short line: "5 kingdoms, 23 provinces, 3 cultures, 41 settlements, 62 roads, 3 religions,
 * 14 trade routes, 2 lairs, 5 ruins". Takes a v1-shaped record too (the S7 lists are optional). */
export function peopleSummaryText(rec: PeopleRecord & Partial<Pick<PeopleRecordV2, 'religions' | 'lairs' | 'ruins' | 'tradeRoutes'>>): string {
  const provinces = rec.kingdoms.reduce((s, k) => s + k.provinces.length, 0);
  const parts: string[] = [];
  if (rec.kingdoms.length) parts.push(plural(rec.kingdoms.length, 'kingdom', 'kingdoms'));
  if (provinces) parts.push(plural(provinces, 'province', 'provinces'));
  if (rec.cultures.length) parts.push(plural(rec.cultures.length, 'culture', 'cultures'));
  parts.push(plural(rec.settlements.length, 'settlement', 'settlements'));
  if (rec.roads) parts.push(plural(rec.roads, 'road', 'roads'));
  if (rec.seaLanes) parts.push(plural(rec.seaLanes, 'sea lane', 'sea lanes'));
  if (rec.strongholds.length) parts.push(plural(rec.strongholds.length, 'stronghold', 'strongholds'));
  if (rec.landmarks.length) parts.push(plural(rec.landmarks.length, 'landmark', 'landmarks'));
  if (rec.religions?.length) parts.push(plural(rec.religions.length, 'religion', 'religions'));
  if (rec.tradeRoutes?.length) parts.push(plural(rec.tradeRoutes.length, 'trade route', 'trade routes'));
  if (rec.lairs?.length) parts.push(plural(rec.lairs.length, 'lair', 'lairs'));
  if (rec.ruins?.length) parts.push(plural(rec.ruins.length, 'ruin', 'ruins'));
  return parts.join(', ');
}
