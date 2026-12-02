/** Plan 12 S13: the battle-style generators as commands - `dungeon.generate`, `cave.generate`,
 * `wilderness.generate`, `building.generate`, `ship.generate` (each ONE undo step on the open
 * BATTLEMAP: floors, ground and areas, paths, walls and doors, lights, props, labels and GM notes;
 * a re-run replaces only generated items), `battlemap.remove` and the read-only `battlemap.info`.
 * Pure. */
import { battleCountsByFloor, battleRunOf, canvasSquares, generateBattleMap, removeBattleMap } from '../worldgen/applyBattle';
import { BUILDING_USES } from '../worldgen/city/types';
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
} from '../worldgen/battle/types';
import { AutomationError, type CommandRegistry } from './registry';
import { S, type JsonSchema } from './schema';
import type { WriteScope } from './writeScopes';

/** No walls / lights / floors scope exists (writeScopes.ts): walls, doors and lights ride with
 * the paths layer they are generated beside; `layers` covers the floors and new layers. */
const BATTLE_WRITES: readonly WriteScope[] = ['paths', 'symbols', 'labels', 'layers'];

const seed = S.int('0..2147483647.', { minimum: 0, maximum: 2147483647 });
const unit = (d: string) => S.num(d, { minimum: 0, maximum: 1 });
const canvasW = (max: number) => S.int(`Map width, squares (default: the canvas). Up to ${max}.`, { minimum: 10, maximum: max });
const canvasH = (max: number) => S.int(`Map height, squares (default: the canvas). Up to ${max}.`, { minimum: 10, maximum: max });

const ARGS: Record<BattleGenKind, JsonSchema> = {
  dungeon: S.obj({
    seed,
    widthSq: canvasW(120),
    heightSq: canvasH(120),
    rooms: S.int('Rooms wanted (fewer when they do not fit).', { minimum: 2, maximum: 40 }),
    roomSize: S.oneOf(ROOM_SIZES, 'Room size.'),
    corridors: S.oneOf(CORRIDOR_STYLES, 'Corridor shape.'),
    loops: unit('0 = a tree of corridors .. 1 = many loops.'),
    secretDoors: unit('Share of doors that are secret.'),
    traps: S.int('0 none .. 3 many traps (GM notes).', { minimum: 0, maximum: 3 }),
    lit: unit('Share of rooms with torches / braziers.'),
    style: S.oneOf(DUNGEON_STYLES, 'stone halls / crypt / ruin / mine.'),
  }),
  cave: S.obj({
    seed,
    widthSq: canvasW(120),
    heightSq: canvasH(120),
    openness: unit('0 tight tunnels .. 1 wide open caverns.'),
    twistiness: unit('0 smooth round chambers .. 1 twisty, ragged walls.'),
    water: unit('Underground pools and streams.'),
    levels: S.int('Raised ledges / height levels, 0..3.', { minimum: 0, maximum: 3 }),
    fungus: unit('Glowing fungus (lights) and mushroom clumps.'),
    entrance: S.bool('An opening at the map edge.'),
  }),
  wilderness: S.obj({
    seed,
    widthSq: canvasW(100),
    heightSq: canvasH(100),
    scene: S.oneOf(WILDERNESS_SCENES, 'What the encounter site is.'),
    biome: S.oneOf(WILDERNESS_BIOMES, 'The land it is in.'),
    trees: unit('Tree / plant cover.'),
    rocks: unit('Boulders and rock outcrops.'),
  }),
  building: S.obj({
    seed,
    use: S.oneOf(BUILDING_USES, 'What the building is.'),
    widthSq: S.int('Footprint width, squares.', { minimum: 4, maximum: 40 }),
    heightSq: S.int('Footprint height, squares.', { minimum: 4, maximum: 40 }),
    storeys: S.int('Storeys above ground - one floor each.', { minimum: 1, maximum: 4 }),
    cellar: S.bool('A cellar floor below.'),
    doorSide: S.oneOf(['n', 'e', 's', 'w'], 'The street side (front door).'),
    margin: S.int('Squares of street / yard round it.', { minimum: 0, maximum: 6 }),
  }),
  ship: S.obj({
    seed,
    vessel: S.oneOf(SHIP_VESSELS, 'The vessel.'),
    decks: S.int('Decks below the main deck (capped by the vessel) - one floor each.', { minimum: 0, maximum: 3 }),
    surround: S.oneOf(SHIP_SURROUNDS, 'Open sea, a quay, or sky (airships).'),
  }),
};

const DESCRIPTIONS: Record<BattleGenKind, string> = {
  dungeon: 'Generate a dungeon on the open BATTLEMAP: rooms joined by corridors, walls cut at doors (some secret), traps and secrets as GM notes, torches and braziers, room numbers and props.',
  cave: 'Generate a natural cave on the open BATTLEMAP: ragged cavern walls, tunnels, pools and streams, ledges, glowing fungus (lights) and mushroom clumps, an entrance at the edge.',
  wilderness: 'Generate an outdoor encounter site on the open BATTLEMAP: a clearing, road ambush, river crossing, ruin or camp in the chosen biome, with trees, rocks, paths and lights.',
  building: "Generate a building on the open BATTLEMAP: rooms by use, walls and doors, every storey (and the cellar) as its own floor with stairs marked, lights, names and furniture.",
  ship: 'Generate a ship on the open BATTLEMAP: hull, rails, masts, hatches, cabins, one floor per deck, lights and props, on open sea, at a quay or in the sky.',
};

const TITLES: Record<BattleGenKind, string> = { dungeon: 'Generate dungeon', cave: 'Generate cave', wilderness: 'Generate wilderness', building: 'Generate building', ship: 'Generate ship' };

export function registerBattleGenCommands(r: CommandRegistry): void {
  for (const kind of Object.keys(ARGS) as BattleGenKind[]) {
    r.register<Partial<BattleSettingsMap[typeof kind]>>({
      name: `${kind}.generate`,
      title: TITLES[kind],
      writes: [...BATTLE_WRITES],
      description: `${DESCRIPTIONS[kind]} Units are 5 ft squares. ONE undo step; replaces the previous generated battle map (any kind), hand-made items stay. Omitted args keep the last ${kind} run's settings, else defaults.`,
      args: ARGS[kind],
      run: async (ctx, a) => {
        const out = await generateBattleMap(ctx.editor(), kind, a);
        if (!out.applied) throw new AutomationError(out.message);
        return { applied: true, message: out.message, ...out.counts };
      },
    });
  }

  r.register<Record<string, never>>({
    name: 'battlemap.remove',
    title: 'Remove generated battle map',
    writes: [...BATTLE_WRITES],
    description: 'Remove every generated floor area, path, wall, door, light, prop, label and GM note (every floor) - one undo step. Floors, layers and hand-made items stay.',
    args: S.obj({}),
    run: async (ctx) => ({ removed: await removeBattleMap(ctx.editor()) }),
  });

  r.register<Record<string, never>>({
    name: 'battlemap.info',
    title: 'Battle map: info',
    writes: [],
    description: 'The last battle-map generator run (kind + settings), the canvas in squares, and the generated items per floor. Read-only; {generated:false} when nothing was generated.',
    args: S.obj({}),
    run: (ctx) => {
      const ed = ctx.editor();
      if (ed.doc.mode !== 'battlemap') throw new AutomationError('Not a battle map.');
      const run = battleRunOf(ed);
      const [widthSq, heightSq] = canvasSquares(ed);
      const floors = battleCountsByFloor(ed);
      const any = floors.some((f) => Object.entries(f.counts).some(([k, v]) => k !== 'floors' && v > 0));
      return { generated: !!run || any, kind: run?.kind ?? null, settings: run?.settings ?? null, canvas: { widthSq, heightSq }, floors };
    },
  });
}
