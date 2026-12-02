/** Plan 12 S13: one entry point for the battle-style generators - `buildBattleLayout(kind, settings)`
 * normalises the settings and runs the matching pure generator. Pure. */
import { buildBuilding } from './building';
import { buildCave } from './cave';
import { buildDungeon } from './dungeon';
import { normalizeBattleSettings } from './settings';
import { buildShip } from './ship';
import type { BattleGenKind, BattleLayout, BattleSettingsMap } from './types';
import { buildWilderness } from './wilderness';

export function buildBattleLayout<K extends BattleGenKind>(kind: K, partial: Partial<BattleSettingsMap[K]>): BattleLayout {
  const s = normalizeBattleSettings(kind, partial);
  switch (kind) {
    case 'dungeon': return buildDungeon(s as BattleSettingsMap['dungeon']);
    case 'cave': return buildCave(s as BattleSettingsMap['cave']);
    case 'wilderness': return buildWilderness(s as BattleSettingsMap['wilderness']);
    case 'building': return buildBuilding(s as BattleSettingsMap['building']);
    default: return buildShip(s as BattleSettingsMap['ship']);
  }
}
