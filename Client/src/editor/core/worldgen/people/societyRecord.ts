/** Plan 12 S7 (NM8): `doc.people` record VERSION 2 - what economy, faiths, heraldry, monsters and
 * ruins add to the S6 record, and how a stored one is normalised (never throws, junk dropped, a v1
 * record still loads with empty lists).
 *
 * Why a separate file: `people/types.ts` (the S6 contract, `PeopleRecord`) belongs to the engine
 * side, so the v2 additions are declared here as `PeopleRecordV2` (= `PeopleRecord` with richer
 * settlement / kingdom entries plus six new lists). `record.ts` `normalizePeopleRecord` returns it,
 * `doc.people` is typed as it, and a `PeopleRecordV2` is still assignable to `PeopleRecord`, so S6
 * readers keep working unchanged.
 *
 * Everything is keyed by DOCUMENT ids (pin / region / path ids), like S6. Indices (`faith`,
 * `heresy`, `religion`) are into THIS record's `religions` / `heresies`. Pure. */
import type { Arms, ChargeCount, ChargeKind, Division, MarkKind, Ordinary, Tincture } from '../../heraldry/types';
import { COLOURS, FURS, METALS } from '../../heraldry/types';
import type { TownFactKey } from '../townCardTypes';
import { TOWN_FACT_KEYS } from '../townCardTypes';
import type { Demographics, Good, LairAge, ReligionAspect, RuinReason, TradeBy } from './societyTypes';
import type { PeopleRecord, SettlementTier } from './types';

// ------------------------------------------------------------------------------ settings

/** The S7 settings (they live in `PeopleSettings` once the engine side adds them; read them through
 * `societySettingsOf` so a record / result without them gets the defaults). */
export interface SocietySettings {
  /** Religions, 0..6. */
  religions: number;
  /** Trade routes along roads / sea lanes. */
  trade: boolean;
  /** Monster lairs density 0..3 (0 = none). */
  lairs: number;
  /** Ruins density 0..3 (0 = none). */
  ruins: number;
  /** Arms for kingdoms and towns. */
  heraldry: boolean;
}

export const SOCIETY_DEFAULTS: SocietySettings = { religions: 3, trade: true, lairs: 1, ruins: 1, heraldry: true };

const clampN = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** The S7 settings out of any settings object (missing / junk -> defaults, clamped). */
export function societySettingsOf(s: unknown): SocietySettings {
  const o = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>;
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const d = SOCIETY_DEFAULTS;
  return {
    religions: Math.round(clampN(num(o.religions, d.religions), 0, 6)),
    trade: typeof o.trade === 'boolean' ? o.trade : d.trade,
    lairs: clampN(num(o.lairs, d.lairs), 0, 3),
    ruins: clampN(num(o.ruins, d.ruins), 0, 3),
    heraldry: typeof o.heraldry === 'boolean' ? o.heraldry : d.heraldry,
  };
}

// ------------------------------------------------------------------------------ record v2

export const GOODS: readonly Good[] = ['grain', 'wool', 'cattle', 'horses', 'fish', 'salt', 'timber', 'furs', 'wine', 'olive-oil', 'cotton', 'spices', 'dyes', 'silk', 'pearls', 'amber', 'marble', 'coal', 'iron', 'copper', 'tin', 'silver', 'gold', 'gems', 'mithril', 'adamantine', 'cloth', 'tools'];
export const RELIGION_ASPECTS: readonly ReligionAspect[] = ['sea', 'harvest', 'forge', 'sun', 'moon', 'forest', 'storm', 'death', 'war', 'ancestors', 'sky', 'flame'];
export const LAIR_AGES: readonly LairAge[] = ['wyrmling', 'young', 'adult', 'ancient'];
export const RUIN_REASONS: readonly RuinReason[] = ['river-moved', 'climate-dried', 'mine-exhausted', 'kingdom-fell', 'plague', 'war', 'volcano', 'flood'];
const SETTLEMENT_TIERS_V2: readonly SettlementTier[] = ['capital', 'city', 'town', 'village'];
const TRADE_BY: readonly TradeBy[] = ['road', 'sea'];

export interface SettlementTradeFact {
  withPinId: string;
  withName: string;
  good: Good;
  /** 'out' = this town sends `good` to `with`. */
  dir: 'out' | 'in';
  days: number;
  by: TradeBy;
}

/** What S7 adds to a settlement entry (all optional: a v1 entry has none). */
export interface SettlementSociety {
  export?: Good;
  /** Where the export comes from (image px), shown under Nearby. */
  exportSource?: { x: number; y: number; what: string };
  imports?: Good[];
  /** 0..1 */
  wealth?: number;
  /** Index into `PeopleRecordV2.religions`. */
  faith?: number;
  /** Index into `PeopleRecordV2.heresies`. */
  heresy?: number;
  demographics?: Demographics;
  trade?: SettlementTradeFact[];
  arms?: Arms;
  /** The DM's overrides of the town card's facts (TownFactKey -> text). */
  edits?: Partial<Record<TownFactKey, string>>;
  /** BIOME_IDS name at the town (worldgen/biomes.ts), for the card's `env:` tags. */
  biome?: string;
}

export type PeopleSettlementEntry = PeopleRecord['settlements'][number] & SettlementSociety;

export interface KingdomSociety {
  arms?: Arms;
  population?: number;
  soldiers?: number;
  chiefExport?: Good;
  /** State religion, index into `religions`. */
  faith?: number;
}

export type PeopleKingdomEntry = PeopleRecord['kingdoms'][number] & KingdomSociety;

export interface PeopleReligionEntry {
  /** The deity ("The Tide Mother"). */
  name: string;
  aspect: ReligionAspect;
  /** Its territories on the Religions layer ([] when the religions were never drawn). */
  regionIds: string[];
  /** Holy sites: settlement / landmark pin ids, the founding site first. */
  holySites: string[];
  /** Founding site, image px. */
  x: number;
  y: number;
}

export interface PeopleHeresyEntry {
  name: string;
  religion: number;
  pinIds: string[];
}

export interface PeopleFrontEntry {
  /** Winning converts here ... */
  religion: number;
  /** ... from this one. */
  into: number;
  pinId: string;
  x: number;
  y: number;
}

export interface PeopleLairEntry {
  pinId: string;
  name: string;
  /** Exact 5e stat block name ("Young Black Dragon"). */
  creatureName: string;
  family: string;
  /** The compendium creature, resolved when generated - a reference, never a copied stat block. */
  creatureId?: string;
  age: LairAge | null;
  rangeKm: number;
  terrain: string;
  why: string;
  /** Its hunting range on the Monster ranges layer. */
  regionIds: string[];
}

export interface PeopleRuinEntry {
  pinId: string;
  name: string;
  reason: RuinReason;
  why: string;
  wasTier: SettlementTier;
  yearsAgo: number;
}

export interface PeopleTradeRouteEntry {
  pathIds: string[];
  fromPinId: string;
  toPinId: string;
  good: Good;
  back: Good | null;
  by: TradeBy;
  days: number;
  km: number;
  volume: 1 | 2 | 3;
}

export interface PeopleRecordV2 extends Omit<PeopleRecord, 'settlements' | 'kingdoms'> {
  settlements: PeopleSettlementEntry[];
  kingdoms: PeopleKingdomEntry[];
  religions: PeopleReligionEntry[];
  heresies: PeopleHeresyEntry[];
  fronts: PeopleFrontEntry[];
  lairs: PeopleLairEntry[];
  ruins: PeopleRuinEntry[];
  tradeRoutes: PeopleTradeRouteEntry[];
}

// ------------------------------------------------------------------------------ normalising

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []);
const oneOf = <T extends string>(v: unknown, l: readonly T[]): T | null => (typeof v === 'string' && (l as readonly string[]).includes(v) ? (v as T) : null);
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

export const TINCTURES: readonly Tincture[] = [...METALS, ...COLOURS, ...FURS];
export const DIVISIONS: readonly Division[] = ['plain', 'per-pale', 'per-fess', 'per-bend', 'per-bend-sinister', 'per-chevron', 'per-saltire', 'quarterly', 'paly', 'barry', 'bendy', 'chequy', 'gyronny'];
export const MARK_KINDS: readonly MarkKind[] = ['bordure', 'canton', 'chief', 'label'];
export const ORDINARIES: readonly Ordinary[] =['chief', 'fess', 'pale', 'bend', 'bend-sinister', 'chevron', 'cross', 'saltire', 'pile', 'bordure', 'canton', 'label'];
export const CHARGE_KINDS: readonly ChargeKind[] = [
  'lion', 'eagle', 'stag', 'boar', 'bear', 'wolf', 'horse', 'griffin', 'dragon', 'fish', 'mullet', 'crescent', 'sun', 'fleur-de-lis', 'cross-pattee',
  'roundel', 'lozenge', 'tower', 'key', 'crown', 'sword', 'hammer', 'anchor', 'ship', 'tree', 'wheat-sheaf', 'grapes', 'wheel', 'bell', 'axe',
];

/** A stored Arms object, loosely checked (names against the lists), or undefined. */
export function normalizeArms(v: unknown): Arms | undefined {
  if (!isObj(v) || !isObj(v.field)) return undefined;
  const division = oneOf<Division>(v.field.division, DIVISIONS);
  const tin = Array.isArray(v.field.tinctures) ? v.field.tinctures.map((t) => oneOf<Tincture>(t, TINCTURES)) : [];
  if (!division || !tin.length || tin.some((t) => !t)) return undefined;
  const tinctures = (division === 'plain' ? [tin[0]] : tin.length >= 2 ? [tin[0], tin[1]] : null) as Arms['field']['tinctures'] | null;
  if (!tinctures) return undefined;
  const out: Arms = { field: { division, tinctures } };
  if (isObj(v.ordinary)) {
    const kind = oneOf<Ordinary>(v.ordinary.kind, ORDINARIES);
    const tincture = oneOf<Tincture>(v.ordinary.tincture, TINCTURES);
    if (kind && tincture) out.ordinary = { kind, tincture };
  }
  if (isObj(v.charge)) {
    const kind = oneOf<ChargeKind>(v.charge.kind, CHARGE_KINDS);
    const tincture = oneOf<Tincture>(v.charge.tincture, TINCTURES);
    const count = v.charge.count === 1 || v.charge.count === 2 || v.charge.count === 3 ? (v.charge.count as ChargeCount) : 1;
    if (kind && tincture) out.charge = { kind, tincture, count };
  }
  if (isObj(v.mark)) {
    const kind = oneOf<MarkKind>(v.mark.kind, MARK_KINDS);
    const tincture = oneOf<Tincture>(v.mark.tincture, TINCTURES);
    if (kind && tincture) out.mark = { kind, tincture };
  }
  return out;
}

function normalizeDemographics(v: unknown): Demographics | undefined {
  if (!isObj(v)) return undefined;
  const n = (k: string) => Math.max(0, Math.round(fin(v[k]) ?? 0));
  return { population: n('population'), soldiers: n('soldiers'), inns: n('inns'), temples: n('temples'), casters: n('casters') };
}

function normalizeEdits(v: unknown): Partial<Record<TownFactKey, string>> | undefined {
  if (!isObj(v)) return undefined;
  const out: Partial<Record<TownFactKey, string>> = {};
  for (const k of TOWN_FACT_KEYS) if (typeof v[k] === 'string') out[k] = (v[k] as string).slice(0, 500);
  return Object.keys(out).length ? out : undefined;
}

const idx = (v: unknown): number | undefined => {
  const n = fin(v);
  return n === null ? undefined : Math.round(n);
};

/** The S7 fields of a stored settlement entry (only the valid ones). */
export function normalizeSettlementSociety(o: Obj): SettlementSociety {
  const out: SettlementSociety = {};
  const ex = oneOf<Good>(o.export, GOODS);
  if (ex) out.export = ex;
  if (isObj(o.exportSource)) {
    const x = fin(o.exportSource.x);
    const y = fin(o.exportSource.y);
    const what = str(o.exportSource.what);
    if (x !== null && y !== null && what) out.exportSource = { x, y, what };
  }
  if (Array.isArray(o.imports)) {
    const im = o.imports.map((g) => oneOf<Good>(g, GOODS)).filter((g): g is Good => !!g);
    if (im.length) out.imports = im.slice(0, 6);
  }
  const w = fin(o.wealth);
  if (w !== null) out.wealth = clampN(w, 0, 1);
  const f = idx(o.faith);
  if (f !== undefined) out.faith = f;
  const h = idx(o.heresy);
  if (h !== undefined) out.heresy = h;
  const d = normalizeDemographics(o.demographics);
  if (d) out.demographics = d;
  const trade = list(o.trade, (t): SettlementTradeFact | null => {
    const withPinId = str(t.withPinId);
    const good = oneOf<Good>(t.good, GOODS);
    if (!withPinId || !good) return null;
    return { withPinId, withName: str(t.withName) ?? '', good, dir: t.dir === 'in' ? 'in' : 'out', days: Math.max(1, Math.round(fin(t.days) ?? 1)), by: oneOf<TradeBy>(t.by, TRADE_BY) ?? 'road' };
  });
  if (trade.length) out.trade = trade;
  const arms = normalizeArms(o.arms);
  if (arms) out.arms = arms;
  const edits = normalizeEdits(o.edits);
  if (edits) out.edits = edits;
  const biome = str(o.biome);
  if (biome) out.biome = biome;
  return out;
}

/** The S7 fields of a stored kingdom entry. */
export function normalizeKingdomSociety(o: Obj): KingdomSociety {
  const out: KingdomSociety = {};
  const arms = normalizeArms(o.arms);
  if (arms) out.arms = arms;
  const p = fin(o.population);
  if (p !== null) out.population = Math.max(0, Math.round(p));
  const s = fin(o.soldiers);
  if (s !== null) out.soldiers = Math.max(0, Math.round(s));
  const ex = oneOf<Good>(o.chiefExport, GOODS);
  if (ex) out.chiefExport = ex;
  const f = idx(o.faith);
  if (f !== undefined) out.faith = f;
  return out;
}

/** The six S7 lists of a stored record (missing / junk -> []). */
export function normalizeSocietyLists(raw: Obj): Pick<PeopleRecordV2, 'religions' | 'heresies' | 'fronts' | 'lairs' | 'ruins' | 'tradeRoutes'> {
  const religions = list(raw.religions, (o): PeopleReligionEntry | null => {
    const name = str(o.name);
    if (!name) return null;
    return { name, aspect: oneOf<ReligionAspect>(o.aspect, RELIGION_ASPECTS) ?? 'sun', regionIds: strs(o.regionIds), holySites: strs(o.holySites), x: fin(o.x) ?? 0, y: fin(o.y) ?? 0 };
  });
  const heresies = list(raw.heresies, (o): PeopleHeresyEntry | null => {
    const name = str(o.name);
    const religion = idx(o.religion);
    if (!name || religion === undefined) return null;
    return { name, religion, pinIds: strs(o.pinIds) };
  });
  const fronts = list(raw.fronts, (o): PeopleFrontEntry | null => {
    const pinId = str(o.pinId);
    const religion = idx(o.religion);
    const into = idx(o.into);
    if (!pinId || religion === undefined || into === undefined) return null;
    return { religion, into, pinId, x: fin(o.x) ?? 0, y: fin(o.y) ?? 0 };
  });
  const lairs = list(raw.lairs, (o): PeopleLairEntry | null => {
    const pinId = str(o.pinId);
    const name = str(o.name);
    const creatureName = str(o.creatureName);
    if (!pinId || !name || !creatureName) return null;
    const e: PeopleLairEntry = {
      pinId,
      name,
      creatureName,
      family: str(o.family) ?? creatureName.toLowerCase(),
      age: oneOf<LairAge>(o.age, LAIR_AGES),
      rangeKm: Math.max(0, fin(o.rangeKm) ?? 0),
      terrain: typeof o.terrain === 'string' ? o.terrain : '',
      why: typeof o.why === 'string' ? o.why : '',
      regionIds: strs(o.regionIds),
    };
    const cid = str(o.creatureId);
    if (cid) e.creatureId = cid;
    return e;
  });
  const ruins = list(raw.ruins, (o): PeopleRuinEntry | null => {
    const pinId = str(o.pinId);
    const name = str(o.name);
    if (!pinId || !name) return null;
    return { pinId, name, reason: oneOf<RuinReason>(o.reason, RUIN_REASONS) ?? 'war', why: typeof o.why === 'string' ? o.why : '', wasTier: oneOf<SettlementTier>(o.wasTier, SETTLEMENT_TIERS_V2) ?? 'village', yearsAgo: Math.max(0, Math.round(fin(o.yearsAgo) ?? 0)) };
  });
  const tradeRoutes = list(raw.tradeRoutes, (o): PeopleTradeRouteEntry | null => {
    const fromPinId = str(o.fromPinId);
    const toPinId = str(o.toPinId);
    const good = oneOf<Good>(o.good, GOODS);
    if (!fromPinId || !toPinId || !good) return null;
    const vol = Math.round(fin(o.volume) ?? 1);
    return {
      pathIds: strs(o.pathIds),
      fromPinId,
      toPinId,
      good,
      back: oneOf<Good>(o.back, GOODS),
      by: oneOf<TradeBy>(o.by, TRADE_BY) ?? 'road',
      days: Math.max(1, Math.round(fin(o.days) ?? 1)),
      km: Math.max(0, fin(o.km) ?? 0),
      volume: (vol >= 3 ? 3 : vol <= 1 ? 1 : 2) as 1 | 2 | 3,
    };
  });
  return { religions, heresies, fronts, lairs, ruins, tradeRoutes };
}
