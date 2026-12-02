/** Plan 12 S13: what the battle-generator UI shares that is not a component - the generators' titles
 * and the hook that builds a layout from settings (kept out of the component files for fast refresh). */
import { useMemo } from 'react';
import { buildBattleLayout } from '../../../editor/core/worldgen/battle';
import type { BattleGenKind, BattleLayout, BattleSettingsMap } from '../../../editor/core/worldgen/battle/types';

export const BATTLE_GEN_TITLES: Record<BattleGenKind, string> = { dungeon: 'Dungeon', cave: 'Cave', wilderness: 'Wilderness', building: 'Building', ship: 'Ship' };

/** The layout for these settings, rebuilt only when their content changes (tens of ms). */
export function useBattleLayout(kind: BattleGenKind, settings: Partial<BattleSettingsMap[BattleGenKind]>): BattleLayout | null {
  const key = JSON.stringify([kind, settings]);
  return useMemo(() => {
    try {
      const [k, s] = JSON.parse(key) as [BattleGenKind, Partial<BattleSettingsMap[BattleGenKind]>];
      return buildBattleLayout(k, s);
    } catch {
      return null;
    }
  }, [key]);
}
