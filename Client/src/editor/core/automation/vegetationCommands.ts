/** Plan 12 S4: forests from the biomes and mountain art from the heights (`world.forests`,
 * `world.mountains`). The same actions the Map menu runs (`worldgen/applyVegetation.ts`), so each
 * is one undo step from anywhere (inside a batch it joins the batch's step). Pure. */
import { placeMountainArt, plantForests, type PlaceMountainsOptions, type PlantForestsOptions } from '../worldgen/applyVegetation';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const ids = (d: string) => S.arr(S.str(), d, { maxItems: 64 });

interface ForestArgs {
  density?: number;
  spacing?: number;
  assets?: string[];
  conifer?: string[];
  broadleaf?: string[];
  jungle?: string[];
  seed?: number;
}

interface MountainArgs {
  density?: number;
  assets?: string[];
  hillAssets?: string[];
  hills?: boolean;
  seed?: number;
}

export function registerVegetationCommands(r: CommandRegistry): void {
  r.register<ForestArgs>({
    name: 'world.forests',
    writes: ['symbols', 'layers'],
    title: 'Plant forests from the biomes',
    description:
      "Fill the world's forest biomes with tree stamps (needs world.generate with climate first). Density follows the climate's forest cover (rainfall); edges are ragged and thin out into grassland. Conifers in taiga, broadleaf in temperate forest and swamp, palms / jungle trees in rainforest and mangrove; never on sea, lakes or rivers, and the map's own coast wins. On a globe trees are spaced by true distance. Trees go on a \"Forests\" stamps layer (made on first use) and REPLACE the previous planting there (hand-placed stamps on it stay). Art: the given ids, else trees from the catalogue in the map's art style. One undo step (\"Plant forests\"). Returns the count per kind.",
    args: S.obj({
      density: S.num('0..3: multiplies the forest density. Default 1.', { minimum: 0, maximum: 3 }),
      spacing: S.num('Grid pitch in canvas px (at the equator on a globe). Default half the trees\' footprint; raised automatically past 120,000 trees.', { minimum: 2, maximum: 1024 }),
      assets: ids('Tree asset ids used for every forest kind (from asset.search categories:["trees"]). Omitted = the catalogue\'s trees in the map\'s style.'),
      conifer: ids('Conifer ids (taiga, tundra, alpine). Overrides `assets` for that kind.'),
      broadleaf: ids('Broadleaf ids (temperate forest, swamp, savanna).'),
      jungle: ids('Palm / jungle ids (rainforest, mangrove).'),
      seed: S.int('0..4294967295. Default the world\'s seed.', { minimum: 0, maximum: 4294967295 }),
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const split = a.conifer || a.broadleaf || a.jungle;
      const assets: PlantForestsOptions['assets'] = split ? { conifer: a.conifer ?? [], broadleaf: a.broadleaf ?? [], jungle: a.jungle ?? [], generic: a.assets ?? [] } : a.assets;
      const out = await plantForests(ed, { density: a.density, spacing: a.spacing, assets: assets && (Array.isArray(assets) ? assets.length : true) ? assets : undefined, seed: a.seed });
      if (!out.applied) throw new AutomationError(out.message || 'No forests were planted.');
      return { applied: true, placed: out.placed, removed: out.removed, layerId: out.layerId, spacing: out.spacing, byKind: out.detail ?? null, message: out.message, ms: Math.round(out.ms) };
    },
  });

  r.register<MountainArgs>({
    name: 'world.mountains',
    writes: ['symbols', 'layers'],
    title: 'Place mountains from height',
    description:
      "Place mountain and hill stamps from the map's elevation layer (any atlas map with heights, not only generated worlds): peaks and ridge lines first, spaced by size, mountains on high ground scaled by height, hills on middling ground. Stamps are never rotated; each is flipped so its steep (right-hand) face points down the local slope. On a \"Mountains\" stamps layer (Y-sorted, made on first use), REPLACING the previous generated set there. Art: the given ids, else mountains / hills from the catalogue in the map's art style. One undo step (\"Place mountains\").",
    args: S.obj({
      density: S.num('0.25..2: more (higher) or fewer stamps. Default 1.', { minimum: 0.25, maximum: 2 }),
      assets: ids('Mountain asset ids (from asset.search categories:["mountains"]). Omitted = the catalogue\'s in the map\'s style.'),
      hillAssets: ids('Hill asset ids. Omitted with `assets` given = smaller mountains.'),
      hills: S.bool('Also place hills on middling ground. Default true.'),
      seed: S.int('0..4294967295. Default the world\'s seed (else 1).', { minimum: 0, maximum: 4294967295 }),
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const assets: PlaceMountainsOptions['assets'] = a.assets?.length || a.hillAssets?.length ? { mountains: a.assets ?? [], hills: a.hillAssets ?? [] } : undefined;
      const out = await placeMountainArt(ed, { density: a.density, assets, hills: a.hills, seed: a.seed });
      if (!out.applied) throw new AutomationError(out.message || 'No mountains were placed.');
      return { applied: true, placed: out.placed, removed: out.removed, layerId: out.layerId, mountains: out.detail?.mountains ?? 0, hills: out.detail?.hills ?? 0, message: out.message, ms: Math.round(out.ms) };
    },
  });
}
