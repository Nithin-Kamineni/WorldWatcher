/** Plan 12 S7 (F8): what the blazon and the renderer must agree on about each charge - its heraldic
 * name, its posture, and how two of them are set (in pale = one above the other, in fess = side by
 * side, in saltire = crossed). Pure data. */
import type { ChargeKind } from './types';

export type PairArrangement = 'pale' | 'fess' | 'saltire';

export interface ChargeInfo {
  one: string;
  many: string;
  /** Posture, after the noun ("rampant", "displayed"). */
  posture?: string;
  pair: PairArrangement;
}

export const CHARGE_INFO: Record<ChargeKind, ChargeInfo> = {
  lion: { one: 'lion', many: 'lions', posture: 'rampant', pair: 'fess' },
  eagle: { one: 'eagle', many: 'eagles', posture: 'displayed', pair: 'pale' },
  stag: { one: 'stag', many: 'stags', posture: 'statant', pair: 'pale' },
  boar: { one: 'boar', many: 'boars', posture: 'passant', pair: 'pale' },
  bear: { one: 'bear', many: 'bears', posture: 'passant', pair: 'pale' },
  wolf: { one: 'wolf', many: 'wolves', posture: 'passant', pair: 'pale' },
  horse: { one: 'horse', many: 'horses', posture: 'passant', pair: 'pale' },
  griffin: { one: 'griffin', many: 'griffins', posture: 'segreant', pair: 'fess' },
  dragon: { one: 'dragon', many: 'dragons', posture: 'passant', pair: 'pale' },
  fish: { one: 'fish', many: 'fishes', posture: 'naiant', pair: 'pale' },
  mullet: { one: 'mullet', many: 'mullets', pair: 'fess' },
  crescent: { one: 'crescent', many: 'crescents', pair: 'pale' },
  sun: { one: 'sun in splendour', many: 'suns in splendour', pair: 'pale' },
  'fleur-de-lis': { one: 'fleur-de-lis', many: 'fleurs-de-lis', pair: 'fess' },
  'cross-pattee': { one: 'cross pattée', many: 'crosses pattée', pair: 'fess' },
  roundel: { one: 'roundel', many: 'roundels', pair: 'pale' },
  lozenge: { one: 'lozenge', many: 'lozenges', pair: 'fess' },
  tower: { one: 'tower', many: 'towers', pair: 'fess' },
  key: { one: 'key', many: 'keys', posture: 'palewise', pair: 'saltire' },
  crown: { one: 'crown', many: 'crowns', pair: 'pale' },
  sword: { one: 'sword', many: 'swords', posture: 'erect', pair: 'saltire' },
  hammer: { one: 'hammer', many: 'hammers', pair: 'saltire' },
  anchor: { one: 'anchor', many: 'anchors', pair: 'fess' },
  ship: { one: 'lymphad', many: 'lymphads', pair: 'pale' },
  tree: { one: 'tree', many: 'trees', posture: 'eradicated', pair: 'fess' },
  'wheat-sheaf': { one: 'garb', many: 'garbs', pair: 'fess' },
  grapes: { one: 'bunch of grapes', many: 'bunches of grapes', pair: 'fess' },
  wheel: { one: 'wheel', many: 'wheels', pair: 'pale' },
  bell: { one: 'bell', many: 'bells', pair: 'fess' },
  axe: { one: 'axe', many: 'axes', pair: 'saltire' },
};

/** Roundels take their own names by tincture (a gold one is a bezant, a red one a torteau...). */
export const ROUNDEL_NAMES: Partial<Record<string, [string, string]>> = {
  or: ['bezant', 'bezants'],
  argent: ['plate', 'plates'],
  gules: ['torteau', 'torteaux'],
  azure: ['hurt', 'hurts'],
  vert: ['pomme', 'pommes'],
  purpure: ['golpe', 'golpes'],
  sable: ['pellet', 'pellets'],
};
