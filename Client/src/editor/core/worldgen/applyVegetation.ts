/** Plan 12 S4: the editor actions behind "Plant forests from biomes" and "Place mountains from
 * height" (Map menu, `world.forests` / `world.mountains`). Each one:
 *
 *   - resolves its art (explicit ids, else a catalogue search in the map's art style - the same
 *     `searchCatalog` the asset browser uses, category `trees` / `mountains`, sorted into kinds by
 *     name - see `forestPalette` / `mountainPalette`),
 *   - plans the stamps with the pure module (`forests.ts` / `mountainArt.ts`),
 *   - makes or reuses its own stamps layer ("Forests" `params.worldgenForests`, "Mountains"
 *     `params.worldgenMountains`, Y-sorted), REPLACES that layer's previous generated stamps (ids
 *     `wf...` / `wm...`; hand-placed stamps on it stay), and
 *   - writes it all as ONE undo step, joining an open automation batch (big counts land as one
 *     object stroke in chunks, like `scatterFill`).
 *
 * When nothing happens it says why (`editor.notify`). Pure apart from the `Editor` it is handed. */
import type { Editor } from '../Editor';
import { allLayers } from '../document/createDocument';
import type { PlacedObject } from '../document/objects';
import { ELEVATION_LAYER_ID, findElevationLayer } from '../document/elevation';
import { FRESHWATER_LAYER_ID } from '../document/freshwater';
import { isSearchable, searchCatalog } from '../assets/catalog';
import { mapArtStyles } from '../assets/styles';
import type { EditorAssetInfo } from '../assets/types';
import type { AssetFilters } from '../assets/priority';
import { footprintScales } from '../objects/footprint';
import { MAX_FILL_OBJECTS, paletteFootprint } from '../scatter/applyScatter';
import { climateFieldsFor } from './climateFieldsCache';
import type { ClimateFields } from './climateRecord';
import { classifyTreeAssets, FOREST_ID_PREFIX, FOREST_MAX_OBJECTS, planForests, type ForestKind, type ForestPalette } from './forests';
import { classifyMountainAssets, MOUNTAIN_ID_PREFIX, MOUNTAIN_MAX_OBJECTS, planMountainArt } from './mountainArt';
import { normalizeWorldgen } from './record';

export const FORESTS_LABEL = 'Plant forests';
export const MOUNTAINS_LABEL = 'Place mountains';
export const FORESTS_LAYER_NAME = 'Forests';
export const MOUNTAINS_LAYER_NAME = 'Mountains';

/** Objects per frame when a big planting lands as an object stroke. */
const APPLY_CHUNK = 5000;

export interface VegetationOutcome {
  applied: boolean;
  /** Stamps placed / previous generated stamps removed. */
  placed: number;
  removed: number;
  layerId: string | null;
  /** The pitch used, canvas px (forests: grid pitch; mountains: mountain spacing). */
  spacing: number;
  /** The line the Map menu shows ("Planted 12,340 trees"), or why nothing happened. */
  message: string;
  ms: number;
  /** Forests: placed per kind. Mountains: mountains / hills. */
  detail?: Record<string, number>;
}

// ------------------------------------------------------------------------------ helpers

/** Run `body` as ONE undo step, joining an open group (an automation batch). */
function asOneStep<T>(editor: Editor, label: string, body: () => Promise<T>): Promise<T> {
  const own = !editor.history.grouping;
  if (own) editor.history.beginGroup({ label });
  const done = (async () => {
    try {
      return await body();
    } finally {
      if (own) await editor.history.endGroup();
    }
  })();
  if (own) editor.track(done);
  return done;
}

const nextFrame = () => new Promise<void>((r) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => r()) : setTimeout(r, 0)));

/** The editor's land mask (false = sea or freshwater), or null when the map has no land layer. */
function landTest(editor: Editor): ((x: number, y: number) => boolean) | null {
  const land = allLayers(editor.doc).find((l) => l.kind === 'land');
  if (!land) return null;
  const store = editor.rasterFor(land.id);
  const fresh = allLayers(editor.doc).some((l) => l.id === FRESHWATER_LAYER_ID) ? editor.rasterFor(FRESHWATER_LAYER_ID) : null;
  return (x, y) => store.sample(x, y) >= 128 && (!fresh || fresh.sample(x, y) < 128);
}

/** The generated-stamps layer marked `params[flag]`, or null. */
export function vegetationLayerId(editor: Editor, flag: 'worldgenForests' | 'worldgenMountains'): string | null {
  for (const l of allLayers(editor.doc)) if (l.kind === 'stamps' && l.params[flag] === true) return l.id;
  return null;
}

async function catalogRows(editor: Editor, filters: AssetFilters, limit: number): Promise<EditorAssetInfo[]> {
  const c = editor.assets;
  if (!isSearchable(c)) return [];
  const styles = mapArtStyles(editor.doc);
  const signals = { ...(c.rankSignals?.() ?? {}), mode: editor.doc.mode, styles };
  const keep = (rows: EditorAssetInfo[]) => rows.filter((a) => a.kind === 'stamp' && a.sourceKind !== 'bank');
  try {
    let rows = keep((await searchCatalog(c, { ...filters, kind: 'stamp', styles }, signals, 0, limit)).items);
    // Nothing in the map's style: any style (still ranked by it).
    if (!rows.length) rows = keep((await searchCatalog(c, { ...filters, kind: 'stamp' }, signals, 0, limit)).items);
    return rows;
  } catch {
    return [];
  }
}

/** Tree art for the map: category `trees` in the map's art style, sorted into conifer /
 * broadleaf / jungle by name (`classifyTreeAssets`); a free-text "tree" search when the catalogue
 * has no trees category. */
export async function forestPalette(editor: Editor): Promise<ForestPalette> {
  let rows = await catalogRows(editor, { categories: ['trees'] }, 200);
  if (!rows.length) rows = await catalogRows(editor, { query: 'tree' }, 200);
  return classifyTreeAssets(rows);
}

/** Mountain and hill art for the map: category `mountains` in the map's art style, split into
 * mountains and hills by name. */
export async function mountainPalette(editor: Editor): Promise<{ mountains: string[]; hills: string[] }> {
  let rows = await catalogRows(editor, { categories: ['mountains'] }, 200);
  if (!rows.length) rows = await catalogRows(editor, { query: 'mountain' }, 200);
  return classifyMountainAssets(rows);
}

/** Write `objects` onto `layerId`, removing the previous generated ones (`prefix`) that are not
 * re-put. Inside the caller's undo step. */
async function replaceGenerated(editor: Editor, layerId: string, label: string, prefix: string, objects: PlacedObject[]): Promise<number> {
  const put = new Set(objects.map((o) => o.id));
  const remove = editor
    .objectsOf(layerId)
    .filter((o) => o.id.startsWith(prefix) && !put.has(o.id))
    .map((o) => o.id);
  if (objects.length <= APPLY_CHUNK) {
    await editor.editObjects(layerId, label, { put: objects, remove });
    return remove.length;
  }
  if (!editor.beginObjectStroke(layerId, label)) return 0;
  try {
    for (let i = 0; i < objects.length; i += APPLY_CHUNK) {
      editor.objectStrokeAdd({ put: objects.slice(i, i + APPLY_CHUNK), remove: i === 0 ? remove : [] });
      if (i + APPLY_CHUNK < objects.length) await nextFrame();
    }
  } finally {
    await editor.endObjectStroke(label);
  }
  return remove.length;
}

/** The existing generated layer can't be written (locked / hidden): the reason, else null. */
function layerBlocker(editor: Editor, layerId: string | null): string | null {
  return layerId ? editor.objectEditBlocker(layerId) : null;
}

const fmt = (n: number) => n.toLocaleString('en-US');

// ------------------------------------------------------------------------------ forests

export interface PlantForestsOptions {
  /** Multiplies the climate's forest density. 0..3, default 1. */
  density?: number;
  /** Grid pitch in canvas px (at the equator on a globe). Default: half the trees' footprint. */
  spacing?: number;
  /** Tree asset ids; omitted = a catalogue search in the map's style. A plain list is used for
   * every forest kind; a palette splits them. */
  assets?: readonly string[] | Partial<ForestPalette>;
  /** Default: the world's seed. */
  seed?: number;
  /** The climate fields (tests, or a caller that has them); default `climateFieldsFor(editor)`. */
  fields?: ClimateFields | null;
  maxObjects?: number;
}

function paletteFrom(a: readonly string[] | Partial<ForestPalette>): ForestPalette {
  if (Array.isArray(a)) return { conifer: [], broadleaf: [], jungle: [], generic: [...(a as readonly string[])] };
  const p = a as Partial<ForestPalette>;
  const generic = p.generic?.length ? [...p.generic] : [...(p.broadleaf ?? []), ...(p.conifer ?? []), ...(p.jungle ?? [])];
  return { conifer: [...(p.conifer ?? [])], broadleaf: [...(p.broadleaf ?? [])], jungle: [...(p.jungle ?? [])], generic };
}

const paletteIds = (p: ForestPalette) => [...new Set([...p.conifer, ...p.broadleaf, ...p.jungle, ...p.generic])];

/** Fill the world's forest biomes with tree stamps: ONE undo step "Plant forests". */
export async function plantForests(editor: Editor, opts: PlantForestsOptions = {}): Promise<VegetationOutcome> {
  const t0 = performance.now();
  const base: VegetationOutcome = { applied: false, placed: 0, removed: 0, layerId: vegetationLayerId(editor, 'worldgenForests'), spacing: 0, message: '', ms: 0 };
  const fail = (message: string, severity: 'info' | 'warning' = 'warning'): VegetationOutcome => {
    editor.notify(message, severity);
    return { ...base, message, ms: performance.now() - t0 };
  };
  const rec = normalizeWorldgen(editor.doc.worldgen);
  if (opts.fields === undefined && !rec?.climate) return fail('Generate the world first - forests follow its climate and biomes.');
  const blocked = layerBlocker(editor, base.layerId);
  if (blocked) return fail(blocked);
  const fields = opts.fields !== undefined ? opts.fields : await climateFieldsFor(editor);
  if (!fields) return fail("Couldn't rebuild the world's climate - try Regenerate climate and biomes.");
  const palette = opts.assets ? paletteFrom(opts.assets) : await forestPalette(editor);
  const ids = paletteIds(palette);
  if (!ids.length) return fail('No tree art found in this map\'s art style - add some in the asset browser, or pick a different style.');
  await editor.assets.ensure(ids);
  const footprint = paletteFootprint(editor, ids);
  let spacing = Math.max(2, Math.min(1024, opts.spacing ?? footprint * 0.5));
  const cap = Math.min(MAX_FILL_OBJECTS, opts.maxObjects ?? FOREST_MAX_OBJECTS);
  const input = {
    fields,
    seed: (opts.seed ?? rec?.settings.seed ?? 1) >>> 0,
    density: opts.density ?? 1,
    palette,
    isLand: landTest(editor) ?? undefined,
    assetScales: footprintScales(ids, (id) => editor.assets.get(id), editor.doc),
    maxObjects: cap,
  };
  let plan = planForests({ ...input, spacing });
  if (plan.capped) {
    // Too many for one planting: widen the grid until it fits (once is nearly always enough).
    for (let i = 0; i < 4 && plan.capped; i++) {
      spacing = Math.min(1024, spacing * Math.sqrt(plan.count / cap) * 1.05);
      plan = planForests({ ...input, spacing });
    }
  }
  if (!plan.objects.length) return fail(fields.forest.some((v) => v > 0) ? 'No trees to plant at this density - raise the density or lower the spacing.' : 'Nothing on this world is forested.', 'info');
  let layerId = base.layerId;
  let removed = 0;
  await asOneStep(editor, FORESTS_LABEL, async () => {
    if (!layerId) layerId = await editor.addLayer('stamps', FORESTS_LAYER_NAME, { worldgenForests: true, ySort: true });
    removed = await replaceGenerated(editor, layerId, FORESTS_LABEL, FOREST_ID_PREFIX, plan.objects);
  });
  const n = plan.objects.length;
  const message = `Planted ${fmt(n)} tree${n === 1 ? '' : 's'}${plan.capped ? ` (capped at ${fmt(cap)})` : ''}`;
  const detail: Record<ForestKind, number> = plan.byKind;
  return { applied: true, placed: n, removed, layerId, spacing: Math.round(spacing * 100) / 100, message, ms: performance.now() - t0, detail };
}

// ------------------------------------------------------------------------------ mountains

export interface PlaceMountainsOptions {
  /** 0.25..2: more / fewer stamps (divides the spacing). Default 1. */
  density?: number;
  /** Mountain asset ids, or {mountains, hills}; omitted = a catalogue search in the map's style. */
  assets?: readonly string[] | { mountains?: readonly string[]; hills?: readonly string[] };
  /** Place hills on middling ground too (default true). */
  hills?: boolean;
  seed?: number;
  maxObjects?: number;
}

/** True when the map has an elevation layer with any heights painted. */
export function hasElevation(editor: Editor): boolean {
  const layer = findElevationLayer(editor.doc);
  return !!layer && editor.rasterFor(layer.id).tileCount > 0;
}

/** Mountain and hill stamps from the elevation layer: ONE undo step "Place mountains". */
export async function placeMountainArt(editor: Editor, opts: PlaceMountainsOptions = {}): Promise<VegetationOutcome> {
  const t0 = performance.now();
  const base: VegetationOutcome = { applied: false, placed: 0, removed: 0, layerId: vegetationLayerId(editor, 'worldgenMountains'), spacing: 0, message: '', ms: 0 };
  const fail = (message: string, severity: 'info' | 'warning' = 'warning'): VegetationOutcome => {
    editor.notify(message, severity);
    return { ...base, message, ms: performance.now() - t0 };
  };
  if (!hasElevation(editor)) return fail('This map has no heights yet - generate a world, import a height map or paint elevation first.');
  const blocked = layerBlocker(editor, base.layerId);
  if (blocked) return fail(blocked);
  let mountains: string[];
  let hills: string[];
  if (opts.assets) {
    if (Array.isArray(opts.assets)) {
      mountains = [...(opts.assets as readonly string[])];
      hills = [];
    } else {
      const a = opts.assets as { mountains?: readonly string[]; hills?: readonly string[] };
      mountains = [...(a.mountains ?? [])];
      hills = [...(a.hills ?? [])];
    }
  } else ({ mountains, hills } = await mountainPalette(editor));
  if (!mountains.length && !hills.length) return fail("No mountain art found in this map's art style - add some in the asset browser, or pick a different style.");
  const ids = [...new Set([...mountains, ...hills])];
  await editor.assets.ensure(ids);
  const mFoot = paletteFootprint(editor, mountains.length ? mountains : hills);
  const hFoot = paletteFootprint(editor, hills.length ? hills : mountains) * (hills.length ? 1 : 0.7);
  const elev = editor.rasterFor(findElevationLayer(editor.doc)?.id ?? ELEVATION_LAYER_ID);
  const rec = normalizeWorldgen(editor.doc.worldgen);
  const cap = Math.min(MAX_FILL_OBJECTS, opts.maxObjects ?? MOUNTAIN_MAX_OBJECTS);
  const plan = planMountainArt({
    canvas: { width: editor.doc.canvas.width, height: editor.doc.canvas.height },
    sphere: editor.doc.canvas.projection === 'equirect',
    height: (x, y) => elev.sample(x, y),
    isLand: landTest(editor) ?? undefined,
    seed: (opts.seed ?? rec?.settings.seed ?? 1) >>> 0,
    mountains,
    hills,
    mountainSpacing: mFoot * 0.6,
    hillSpacing: hFoot * 0.6,
    density: opts.density ?? 1,
    includeHills: opts.hills !== false,
    assetScales: footprintScales(ids, (id) => editor.assets.get(id), editor.doc),
    maxObjects: cap,
  });
  if (!plan.objects.length) return fail('No ground is high enough for mountain art - raise the elevation, or turn hills on.', 'info');
  let layerId = base.layerId;
  let removed = 0;
  await asOneStep(editor, MOUNTAINS_LABEL, async () => {
    if (!layerId) layerId = await editor.addLayer('stamps', MOUNTAINS_LAYER_NAME, { worldgenMountains: true, ySort: true });
    removed = await replaceGenerated(editor, layerId, MOUNTAINS_LABEL, MOUNTAIN_ID_PREFIX, plan.objects);
  });
  const parts = [plan.mountains ? `${fmt(plan.mountains)} mountain${plan.mountains === 1 ? '' : 's'}` : '', plan.hills ? `${fmt(plan.hills)} hill${plan.hills === 1 ? '' : 's'}` : ''].filter(Boolean);
  const message = `Placed ${parts.join(' and ')}${plan.capped ? ` (capped at ${fmt(cap)})` : ''}`;
  return { applied: true, placed: plan.objects.length, removed, layerId, spacing: Math.round(mFoot * 0.6 * 100) / 100, message, ms: performance.now() - t0, detail: { mountains: plan.mountains, hills: plan.hills } };
}
