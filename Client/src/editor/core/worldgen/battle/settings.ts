/** Plan 12 S13: defaults, clamping, labels and one-line summaries for the battle-style generators'
 * settings (types.ts). Pure - shared by the commands, the New map screen and the Generate dialog. */
import { BUILDING_USES, type BuildingUse } from '../city/types';
import { USE_LABELS } from '../city/record';
import {
  CORRIDOR_STYLES,
  DUNGEON_STYLES,
  ROOM_SIZES,
  SHIP_SURROUNDS,
  SHIP_VESSELS,
  WILDERNESS_BIOMES,
  WILDERNESS_SCENES,
  type BattleGenKind,
  type BattleSettingsMap,
  type BuildingSettings,
  type CaveSettings,
  type DungeonSettings,
  type ShipSettings,
  type ShipVessel,
  type WildernessSettings,
} from './types';

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const int = (v: unknown, d: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(num(v, d))));
const unit = (v: unknown, d: number) => Math.max(0, Math.min(1, num(v, d)));
const pick = <T extends string>(list: readonly T[], v: unknown, d: T): T => ((list as readonly string[]).includes(v as string) ? (v as T) : d);
const seedOf = (v: unknown) => (Math.floor(num(v, 1)) >>> 0) & 0x7fffffff;

export const DUNGEON_DEFAULTS: DungeonSettings = { seed: 1, widthSq: 40, heightSq: 30, rooms: 10, roomSize: 'medium', corridors: 'bent', loops: 0.3, secretDoors: 0.15, traps: 1, lit: 0.5, style: 'stone' };
export const CAVE_DEFAULTS: CaveSettings = { seed: 1, widthSq: 40, heightSq: 30, openness: 0.5, twistiness: 0.5, water: 0.3, levels: 1, fungus: 0.3, entrance: true };
export const WILDERNESS_DEFAULTS: WildernessSettings = { seed: 1, widthSq: 30, heightSq: 20, scene: 'clearing', biome: 'temperate', trees: 0.5, rocks: 0.3 };
export const BUILDING_DEFAULTS: BuildingSettings = { seed: 1, use: 'inn', widthSq: 14, heightSq: 10, storeys: 2, cellar: true, doorSide: 's', margin: 2 };
export const SHIP_DEFAULTS: ShipSettings = { seed: 1, vessel: 'sloop', decks: 1, surround: 'sea' };

export const BATTLE_DEFAULTS: BattleSettingsMap = { dungeon: DUNGEON_DEFAULTS, cave: CAVE_DEFAULTS, wilderness: WILDERNESS_DEFAULTS, building: BUILDING_DEFAULTS, ship: SHIP_DEFAULTS };

export function normalizeDungeonSettings(p: Partial<DungeonSettings>): DungeonSettings {
  const d = DUNGEON_DEFAULTS;
  return {
    seed: seedOf(p.seed),
    widthSq: int(p.widthSq, d.widthSq, 12, 120),
    heightSq: int(p.heightSq, d.heightSq, 12, 120),
    rooms: int(p.rooms, d.rooms, 2, 40),
    roomSize: pick(ROOM_SIZES, p.roomSize, d.roomSize),
    corridors: pick(CORRIDOR_STYLES, p.corridors, d.corridors),
    loops: unit(p.loops, d.loops),
    secretDoors: unit(p.secretDoors, d.secretDoors),
    traps: int(p.traps, d.traps, 0, 3),
    lit: unit(p.lit, d.lit),
    style: pick(DUNGEON_STYLES, p.style, d.style),
  };
}

export function normalizeCaveSettings(p: Partial<CaveSettings>): CaveSettings {
  const d = CAVE_DEFAULTS;
  return {
    seed: seedOf(p.seed),
    widthSq: int(p.widthSq, d.widthSq, 12, 120),
    heightSq: int(p.heightSq, d.heightSq, 12, 120),
    openness: unit(p.openness, d.openness),
    twistiness: unit(p.twistiness, d.twistiness),
    water: unit(p.water, d.water),
    levels: int(p.levels, d.levels, 0, 3),
    fungus: unit(p.fungus, d.fungus),
    entrance: typeof p.entrance === 'boolean' ? p.entrance : d.entrance,
  };
}

export function normalizeWildernessSettings(p: Partial<WildernessSettings>): WildernessSettings {
  const d = WILDERNESS_DEFAULTS;
  return {
    seed: seedOf(p.seed),
    widthSq: int(p.widthSq, d.widthSq, 10, 100),
    heightSq: int(p.heightSq, d.heightSq, 10, 100),
    scene: pick(WILDERNESS_SCENES, p.scene, d.scene),
    biome: pick(WILDERNESS_BIOMES, p.biome, d.biome),
    trees: unit(p.trees, d.trees),
    rocks: unit(p.rocks, d.rocks),
  };
}

export function normalizeBuildingSettings(p: Partial<BuildingSettings>): BuildingSettings {
  const d = BUILDING_DEFAULTS;
  const side = p.doorSide === 'n' || p.doorSide === 'e' || p.doorSide === 's' || p.doorSide === 'w' ? p.doorSide : d.doorSide;
  return {
    seed: seedOf(p.seed),
    use: pick(BUILDING_USES, p.use, d.use) as BuildingUse,
    widthSq: int(p.widthSq, d.widthSq, 4, 40),
    heightSq: int(p.heightSq, d.heightSq, 4, 40),
    storeys: int(p.storeys, d.storeys, 1, 4),
    cellar: typeof p.cellar === 'boolean' ? p.cellar : d.cellar,
    doorSide: side,
    margin: int(p.margin, d.margin, 0, 6),
  };
}

/** Each vessel's hull in squares (length x beam) and the most decks below the main deck. */
export const VESSELS: Record<ShipVessel, { label: string; lengthSq: number; beamSq: number; maxDecks: number; masts: number }> = {
  rowboat: { label: 'Rowing boat', lengthSq: 4, beamSq: 2, maxDecks: 0, masts: 0 },
  keelboat: { label: 'Keelboat', lengthSq: 12, beamSq: 4, maxDecks: 1, masts: 1 },
  longship: { label: 'Longship', lengthSq: 24, beamSq: 5, maxDecks: 0, masts: 1 },
  sloop: { label: 'Sloop', lengthSq: 16, beamSq: 5, maxDecks: 1, masts: 1 },
  brig: { label: 'Brig', lengthSq: 22, beamSq: 7, maxDecks: 2, masts: 2 },
  galleon: { label: 'Galleon', lengthSq: 32, beamSq: 9, maxDecks: 3, masts: 3 },
  airship: { label: 'Airship', lengthSq: 24, beamSq: 7, maxDecks: 2, masts: 2 },
};

export function normalizeShipSettings(p: Partial<ShipSettings>): ShipSettings {
  const d = SHIP_DEFAULTS;
  const vessel = pick(SHIP_VESSELS, p.vessel, d.vessel);
  const surround = pick(SHIP_SURROUNDS, p.surround, vessel === 'airship' ? 'sky' : d.surround);
  return { seed: seedOf(p.seed), vessel, decks: int(p.decks, d.decks, 0, VESSELS[vessel].maxDecks), surround };
}

export function normalizeBattleSettings<K extends BattleGenKind>(kind: K, p: Partial<BattleSettingsMap[K]>): BattleSettingsMap[K] {
  switch (kind) {
    case 'dungeon': return normalizeDungeonSettings(p as Partial<DungeonSettings>) as BattleSettingsMap[K];
    case 'cave': return normalizeCaveSettings(p as Partial<CaveSettings>) as BattleSettingsMap[K];
    case 'wilderness': return normalizeWildernessSettings(p as Partial<WildernessSettings>) as BattleSettingsMap[K];
    case 'building': return normalizeBuildingSettings(p as Partial<BuildingSettings>) as BattleSettingsMap[K];
    default: return normalizeShipSettings(p as Partial<ShipSettings>) as BattleSettingsMap[K];
  }
}

/** The map size (squares) a generator lays out on. Dungeon / cave / wilderness use the canvas;
 * a building is its footprint + margin, a ship its hull + a margin of water / quay / sky. */
export function battleMapSquares(kind: BattleGenKind, s: Partial<BattleSettingsMap[BattleGenKind]>): [number, number] {
  switch (kind) {
    case 'building': {
      const b = normalizeBuildingSettings(s as Partial<BuildingSettings>);
      return [b.widthSq + 2 * b.margin, b.heightSq + 2 * b.margin];
    }
    case 'ship': {
      const v = VESSELS[normalizeShipSettings(s as Partial<ShipSettings>).vessel];
      const m = (s as Partial<ShipSettings>).surround === 'dock' ? 4 : 3;
      return [v.lengthSq + 2 * m, v.beamSq + 2 * m + ((s as Partial<ShipSettings>).surround === 'dock' ? 3 : 0)];
    }
    default: {
      const g = s as Partial<DungeonSettings>;
      const d = BATTLE_DEFAULTS[kind] as DungeonSettings;
      return [int(g.widthSq, d.widthSq, 10, 120), int(g.heightSq, d.heightSq, 10, 120)];
    }
  }
}

// ------------------------------------------------------------------------------ labels

export const DUNGEON_STYLE_LABELS: Record<DungeonSettings['style'], string> = { stone: 'Stone halls', crypt: 'Crypt', ruin: 'Ruined', mine: 'Mine' };
export const ROOM_SIZE_LABELS: Record<DungeonSettings['roomSize'], string> = { small: 'Small rooms', medium: 'Medium rooms', large: 'Large rooms' };
export const CORRIDOR_LABELS: Record<DungeonSettings['corridors'], string> = { straight: 'Straight', bent: 'Bent', winding: 'Winding' };
export const SCENE_LABELS: Record<WildernessSettings['scene'], string> = { clearing: 'Forest clearing', road: 'Road ambush', 'river-crossing': 'River crossing', ruin: 'Ruin', camp: 'Camp' };
export const BIOME_LABELS: Record<WildernessSettings['biome'], string> = { temperate: 'Temperate wood', conifer: 'Pine forest', jungle: 'Jungle', desert: 'Desert', swamp: 'Swamp', snow: 'Snow' };
export const SURROUND_LABELS: Record<ShipSettings['surround'], string> = { sea: 'Open sea', dock: 'At the quay', sky: 'In the sky' };
export const TRAP_LABELS = ['No traps', 'A few traps', 'Some traps', 'Many traps'] as const;
export const LEVEL_LABELS = ['Flat floor', 'A ledge', 'Two levels', 'Three levels'] as const;

const amount = (v: number) => (v < 0.15 ? 'none' : v < 0.4 ? 'a little' : v < 0.7 ? 'some' : 'lots');

export function battleSummary(kind: BattleGenKind, s: BattleSettingsMap[BattleGenKind]): string {
  switch (kind) {
    case 'dungeon': {
      const d = s as DungeonSettings;
      return `${DUNGEON_STYLE_LABELS[d.style]} · ${d.rooms} rooms · ${CORRIDOR_LABELS[d.corridors].toLowerCase()} corridors · ${TRAP_LABELS[d.traps].toLowerCase()}`;
    }
    case 'cave': {
      const c = s as CaveSettings;
      return `${c.openness < 0.35 ? 'Tight tunnels' : c.openness > 0.65 ? 'Open caverns' : 'Caves'} · water: ${amount(c.water)} · ${LEVEL_LABELS[c.levels].toLowerCase()}`;
    }
    case 'wilderness': {
      const w = s as WildernessSettings;
      return `${SCENE_LABELS[w.scene]} · ${BIOME_LABELS[w.biome].toLowerCase()} · trees: ${amount(w.trees)}`;
    }
    case 'building': {
      const b = s as BuildingSettings;
      return `${USE_LABELS[b.use]} · ${b.widthSq} × ${b.heightSq} squares · ${b.storeys} ${b.storeys === 1 ? 'storey' : 'storeys'}${b.cellar ? ' + cellar' : ''}`;
    }
    default: {
      const sh = s as ShipSettings;
      return `${VESSELS[sh.vessel].label} · ${sh.decks === 0 ? 'one deck' : `${sh.decks + 1} decks`} · ${SURROUND_LABELS[sh.surround].toLowerCase()}`;
    }
  }
}
