/** Plan 12 S7 (NM8): economy, faiths, monsters and ruins - the CONTRACT between the pure society
 * stage (society*.ts in this folder) and the editor side (applyPeople.ts, townCard.ts, the UI).
 *
 * The society stage runs at the END of `buildPeople`, after settlements, kingdoms, cultures, roads,
 * sea lanes, names, strongholds and landmarks, and only READS them: it must never change anything
 * the S6 stages produced (S6's golden fingerprint excludes `society` and must not move). It is pure,
 * seeded and integer-hash only, like the rest of the people stage, with its own golden
 * (`societyFingerprint`).
 *
 * Coordinates are image px of the editor canvas, like `PeopleResult`. Settlement references are
 * `Settlement.id` (`s<n>`); landmark references `Landmark.id` (`m<n>`). The editor maps them to pin ids. */
import type { SettlementTier, Territory } from './types';

// ------------------------------------------------------------------------------ goods (RR20)

/** What a place can sell. Rarity sets the value; value feeds wealth and size (F10). */
export type Good =
  | 'grain'
  | 'wool'
  | 'cattle'
  | 'horses'
  | 'fish'
  | 'salt'
  | 'timber'
  | 'furs'
  | 'wine'
  | 'olive-oil'
  | 'cotton'
  | 'spices'
  | 'dyes'
  | 'silk'
  | 'pearls'
  | 'amber'
  | 'marble'
  | 'coal'
  | 'iron'
  | 'copper'
  | 'tin'
  | 'silver'
  | 'gold'
  | 'gems'
  | 'mithril'
  | 'adamantine'
  | 'cloth'
  | 'tools';

export interface GoodInfo {
  id: Good;
  /** "Sea salt", "Iron", "Mithril" - sentence case. */
  name: string;
  /** 1 common .. 3 rare (the card's ●●○). */
  rarity: 1 | 2 | 3;
  /** Relative value per load, 1 (grain) .. 100 (mithril). */
  value: number;
  /** The source a town of this export sits near, for "Nearby": "Salt pans", "Iron mine", "Vineyards". */
  source: string;
}

/** F10: derived counts (medieval demographics rules of thumb, scaled by wealth and tier). */
export interface Demographics {
  population: number;
  /** Standing soldiers / militia the place can raise. */
  soldiers: number;
  inns: number;
  temples: number;
  /** Spellcasters for hire. */
  casters: number;
}

export type TradeBy = 'road' | 'sea';

/** One settlement's economy. `SocietyResult.economy[k]` is for `settlements[k]` (same order). */
export interface SettlementEconomy {
  settlement: string;
  /** Main export (RR20): what lies within a day or two (ores, farmland, forest, fisheries, pasture). */
  export: Good;
  /** Where it comes from (shown under Nearby), or null when it is the town's own trade (cloth, tools). */
  exportSource: { x: number; y: number; what: string } | null;
  /** What it lacks (1-3), most needed first. */
  imports: Good[];
  /** 0..1, from the export's value, the trade it carries and its tier. */
  wealth: number;
  /** Religion index (`SocietyResult.religions`), -1 = none. */
  faith: number;
  /** Heresy index (`SocietyResult.heresies`), -1 = orthodox. */
  heresy: number;
  demographics: Demographics;
  /** Trade this town takes part in: `dir` 'out' = it sends `good` to `with`. */
  trade: Array<{ with: string; good: Good; dir: 'out' | 'in'; days: number; by: TradeBy }>;
}

/** F11: a trade route between two settlements, carried along the road net / sea lanes. */
export interface TradeRoute {
  id: string;
  from: string;
  to: string;
  /** What goes from -> to, and what comes back (null = nothing worth the trip). */
  good: Good;
  back: Good | null;
  by: TradeBy;
  km: number;
  /** At 30 km a day by road, 120 by sea; at least 1. */
  days: number;
  /** 1 local .. 3 great route (drawn wider). */
  volume: 1 | 2 | 3;
  /** Polyline, flat image px (the road / lane it follows, simplified). */
  points: number[];
}

// ------------------------------------------------------------------------------ faiths (F16)

export type ReligionAspect = 'sea' | 'harvest' | 'forge' | 'sun' | 'moon' | 'forest' | 'storm' | 'death' | 'war' | 'ancestors' | 'sky' | 'flame';

export interface Religion extends Territory {
  /** "The Tide Mother", "The Forge Father", "The Seven Lamps". */
  deity: string;
  aspect: ReligionAspect;
  /** Holy sites: settlement ids (`s<n>`) and landmark ids (`m<n>`), the founding site first. */
  holySites: string[];
  /** Founding site, image px. */
  hx: number;
  hy: number;
}

export interface Heresy {
  id: string;
  religion: number;
  /** "The Low Tide", "Ashen Forge" - a schism of its religion. */
  name: string;
  /** Settlements that follow it (ids). */
  settlements: string[];
  x: number;
  y: number;
}

/** A missionary front: a town where `religion` is winning converts from `into`. */
export interface MissionFront {
  religion: number;
  into: number;
  settlement: string;
  x: number;
  y: number;
}

// ------------------------------------------------------------------------------ monsters (RR19)

export type LairAge = 'wyrmling' | 'young' | 'adult' | 'ancient';

export interface Lair {
  id: string;
  x: number;
  y: number;
  /** The creature, for a compendium lookup. `name` is the exact 5e stat block name to search for
   * ("Young Black Dragon", "Hydra", "Roc"); `family` the plain kind ("black dragon"). The editor
   * resolves `name` to a compendium creature id - never a retyped stat block. */
  creature: { name: string; family: string };
  /** Dragons only (null for other creatures). */
  age: LairAge | null;
  /** Hunting range radius, km (by age / size). */
  rangeKm: number;
  /** Hunting range outline, flat image px (a closed ring, >= 8 points). */
  range: number[];
  /** Terrain it fits: 'volcano' | 'desert' | 'ice' | 'old forest' | 'swamp' | 'mountains' | 'coast' | 'hills' | 'jungle' | 'tundra' | 'underground' | 'grassland'. */
  terrain: string;
  /** One line: why it is here ("an active volcano in the Ash Peaks"). */
  why: string;
  /** "Ssarith's Lair", "The Hydra Fen" - named from the local culture. */
  name: string;
}

// ------------------------------------------------------------------------------ ruins (RR26)

export type RuinReason = 'river-moved' | 'climate-dried' | 'mine-exhausted' | 'kingdom-fell' | 'plague' | 'war' | 'volcano' | 'flood';

export interface Ruin {
  id: string;
  x: number;
  y: number;
  name: string;
  reason: RuinReason;
  /** One line: "Abandoned when the Sallow moved its bed east". */
  why: string;
  /** What it was. */
  wasTier: SettlementTier;
  /** Roughly how long ago it was abandoned, years. */
  yearsAgo: number;
}

// ------------------------------------------------------------------------------ result

export interface KingdomStats {
  population: number;
  soldiers: number;
  /** Its richest export (by total value), or null. */
  chiefExport: Good | null;
  /** State religion (majority of its people), -1 = none. */
  faith: number;
}

export interface SocietyResult {
  /** Same order as `PeopleResult.settlements`. */
  economy: SettlementEconomy[];
  tradeRoutes: TradeRoute[];
  religions: Religion[];
  heresies: Heresy[];
  fronts: MissionFront[];
  lairs: Lair[];
  ruins: Ruin[];
  /** Same order as `PeopleResult.kingdoms`. */
  kingdoms: KingdomStats[];
}
