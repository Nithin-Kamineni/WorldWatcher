/** Plan 12 S7: the town card (preview 6) - the CONTRACT between `townCard.ts` (reads `doc.people`,
 * pure apart from the Editor it is handed) and `components/editor/people/TownCard.tsx`.
 *
 * Every fact comes from the generator and every fact can be edited: an edit is kept in the record
 * as an override (`edited: true`), one undo step, and "Reset" (value null) brings the generated
 * value back. */
import type { Arms } from '../heraldry/types';
import type { SettlementTier } from './people/types';

export type TownFactKey = 'people' | 'why' | 'export' | 'imports' | 'faith' | 'trade' | 'demographics';
export const TOWN_FACT_KEYS: readonly TownFactKey[] = ['people', 'why', 'export', 'imports', 'faith', 'trade', 'demographics'];

export interface TownFact {
  key: TownFactKey;
  /** "People", "Why here", "Main export", "Imports", "Faith", "Trade", "Demographics". */
  label: string;
  /** What shows: "4,200 · mostly Varnish", "River mouth and the last ford on the Sallow",
   * "Sea salt", "Timber, iron tools", "The Tide Mother", "Salt to Corwick, 3 days by road",
   * "120 soldiers · 6 inns · 2 temples · 3 casters for hire". */
  value: string;
  /** The generated value (shown as the reset target when `edited`). */
  generated: string;
  edited: boolean;
  /** Main export only: 1 common .. 3 rare (●○○ .. ●●●). */
  rarity?: 1 | 2 | 3;
  /** Faith: the follower is a heretic sect / a missionary front is here ("Heresy: The Low Tide"). */
  note?: string;
}

export type NearbyKind = 'ruin' | 'lair' | 'landmark' | 'stronghold' | 'source' | 'settlement';

export interface NearbyPlace {
  kind: NearbyKind;
  /** One letter badge: R ruin, L lair, M (source: mine / salt pans...), S stronghold, ★ landmark, T town. */
  letter: string;
  name: string;
  /** "4 km · tier 4", "30 km · marsh", "source of the export". */
  detail: string;
  /** The place's pin, when it has one (click = select it). */
  pinId?: string;
  /** Lairs: the compendium creature (resolved when the lair was generated), for "open stat block". */
  creatureId?: string;
  x: number;
  y: number;
}

export interface TownCardData {
  pinId: string;
  name: string;
  tier: SettlementTier;
  /** "Town", "City", "Capital", "Village". */
  kindLabel: string;
  /** "Lowmarch, Kingdom of Varn" (province, realm) - '' when it is in no realm. */
  where: string;
  /** "Tier 3 · notable" (pin tier 2 capital "major" .. 5 village "local"). */
  tierLabel: string;
  /** The town's own arms and its realm's (for the small flag), null when heraldry is off. */
  arms: Arms | null;
  realmArms: Arms | null;
  realmName: string;
  facts: TownFact[];
  /** Up to 5, nearest first; the export's source is always listed when there is one. */
  nearby: NearbyPlace[];
  /** `env:` tags for "Roll encounter here" (the biome at the town, plus coast / mountain). */
  env: string[];
  x: number;
  y: number;
}
