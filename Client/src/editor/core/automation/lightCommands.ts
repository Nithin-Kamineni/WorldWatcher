/** Phase 7 lighting commands for the automation bridge: lights (add / set / remove / list), the
 * editor's "preview lighting" toggle, and filter layers (add / set / maskPaint). Each runs what the
 * light tool, its panel / menu, the layers panel and the filter-mask brush run
 * (battle/lightActions.ts, battle/filterActions.ts - one undo step, or the batch's), so an AI edit
 * is indistinguishable from clicks. Positions are world (image) px; radii are FEET. Pure. */
import { FILTER_KINDS, LIGHT_FLICKERS, LIGHT_PRESETS, filterParams, type FilterKind, type FilterParams, type LightFlicker, type LightItem } from '../document/battle';
import { findLayer } from '../document/createDocument';
import type { Editor } from '../Editor';
import { addLight, deleteLights, floorLights, lightUi, setLightPreview, setLights, type LightChanges } from '../battle/lightActions';
import { addFilterLayer, floorFilterLayers, paintFilterMask, setFilterParams, targetFilterLayer, type MaskShape } from '../battle/filterActions';
import { AutomationError, type CommandRegistry } from './registry';
import { S, type JsonSchema } from './schema';

const HEX = /^#[0-9a-fA-F]{6}$/;
const PRESET_NAMES = LIGHT_PRESETS.map((p) => p.name);

const lightFields: Record<string, JsonSchema> = {
  preset: S.oneOf(PRESET_NAMES, 'A preset (its bright / dim / colour / flicker; explicit fields override it).'),
  bright: S.num('Bright light radius in FEET.', { minimum: 0, maximum: 1000 }),
  dim: S.num('Dim light radius in FEET (>= bright).', { minimum: 0, maximum: 1000 }),
  colour: S.str('"#rrggbb".'),
  intensity: S.num('0..1 (default 1).', { minimum: 0, maximum: 1 }),
  flicker: S.oneOf([...LIGHT_FLICKERS], 'none | torch | pulse.'),
  ignoreWalls: S.bool('Shine through walls and closed doors (default false).'),
  gmOnly: S.bool('Hidden from players (default false).'),
};

type LightArgs = { preset?: string; bright?: number; dim?: number; colour?: string; intensity?: number; flicker?: LightFlicker; ignoreWalls?: boolean; gmOnly?: boolean };

function battlemap(ed: Editor): Editor {
  if (ed.doc.mode !== 'battlemap') throw new AutomationError('Lights and filters are battlemap features - open a battlemap project.');
  return ed;
}

function checkColour(c: string | undefined): void {
  if (c !== undefined && !HEX.test(c)) throw new AutomationError('colour must be "#rrggbb".');
}

function lightInfo(l: LightItem) {
  return { id: l.id, layer: l.layer, x: l.x, y: l.y, bright: l.bright, dim: l.dim, colour: l.colour, intensity: l.intensity ?? 1, flicker: l.flicker ?? 'none', ignoreWalls: !!l.ignoreWalls, gmOnly: !!l.gmOnly };
}

function filterInfo(ed: Editor, id: string) {
  const l = findLayer(ed.doc, id)!;
  const p = filterParams(l);
  return { id: l.id, name: l.name, ...p, visible: l.visible, opacity: l.opacity, floor: l.floor ?? null, maskTiles: ed.raster.get(l.id)?.tileCount ?? 0 };
}

function filterLayer(ed: Editor, id: string | undefined) {
  const l = id ? findLayer(ed.doc, id) : targetFilterLayer(ed);
  if (!l || l.kind !== 'filter') throw new AutomationError(id ? `"${id}" is not a filter layer.` : 'This floor has no filter layer - filter.add first.');
  return l;
}

export function registerLightCommands(r: CommandRegistry): void {
  r.register<LightArgs & { x: number; y: number; layer?: string }>({
    name: 'light.add',
    description:
      'Place a light at (x, y) world px, like the light tool (O) - NOT snapped (snap yourself to square centres if wanted). Radii in feet (5e bright / dim); walls and closed doors block it unless ignoreWalls. Goes on `layer` (a lights layer), else the active / first one on the shown floor, else a new "Lights" layer. One undo step. Returns the light.',
    args: S.obj({ x: S.num('World px.'), y: S.num('World px.'), layer: S.str('A lights layer id.'), ...lightFields }, ['x', 'y']),
    run: async (ctx, a) => {
      const ed = battlemap(ctx.editor());
      checkColour(a.colour);
      if (a.layer && findLayer(ed.doc, a.layer)?.kind !== 'lights') throw new AutomationError(`"${a.layer}" is not a lights layer.`);
      const l = await addLight(ed, a);
      if (!l) throw new AutomationError(ed.vectorEditBlocker('lights', a.layer ?? ed.activeLayerId) ?? 'Could not place the light.');
      return lightInfo(l);
    },
  });

  r.register<LightArgs & { id: string; x?: number; y?: number }>({
    name: 'light.set',
    description: 'Change a light: move it (x, y world px), apply a preset, or set any field. One undo step. Returns the light.',
    args: S.obj({ id: S.str('Light id.'), x: S.num('World px.'), y: S.num('World px.'), ...lightFields }, ['id']),
    run: async (ctx, a) => {
      const ed = battlemap(ctx.editor());
      checkColour(a.colour);
      const { id, ...changes } = a;
      if (!ed.vectorItem('lights', id)) throw new AutomationError(`No light "${id}".`);
      await setLights(ed, [id], changes as LightChanges);
      return lightInfo(ed.vectorItem('lights', id)!);
    },
  });

  r.register<{ ids: string[] }>({
    name: 'light.remove',
    description: 'Delete lights. One undo step. Returns how many were removed.',
    args: S.obj({ ids: S.arr(S.str(), 'Light ids.', { minItems: 1 }) }, ['ids']),
    run: async (ctx, a) => {
      const ed = battlemap(ctx.editor());
      const have = a.ids.filter((id) => ed.vectorItem('lights', id));
      if (have.length) await deleteLights(ed, have);
      return { removed: have.length };
    },
  });

  r.register<{ all?: boolean }>({
    name: 'light.list',
    description: 'The lights on the shown floor\'s visible lights layers (what the preview draws), or every light with all: true. Also the presets and whether the preview is on.',
    args: S.obj({ all: S.bool('Every light in the document, any floor / layer.') }),
    run: (ctx, a) => {
      const ed = battlemap(ctx.editor());
      const lights = a.all ? ed.doc.lights : floorLights(ed);
      return { lights: lights.map(lightInfo), preview: lightUi(ed).preview, presets: LIGHT_PRESETS };
    },
  });

  r.register<{ on: boolean }>({
    name: 'lights.preview',
    description: 'Turn the editor\'s live lighting preview (lights + night filters) on or off. View state - not saved, not undoable.',
    args: S.obj({ on: S.bool('Show the lighting preview.') }, ['on']),
    run: (ctx, a) => {
      const ed = battlemap(ctx.editor());
      setLightPreview(ed, a.on);
      return { preview: lightUi(ed).preview };
    },
  });

  // ---------------------------------------------------------------------------- filters

  const filterFields: Record<string, JsonSchema> = {
    strength: S.num('0..1.', { minimum: 0, maximum: 1 }),
    colour: S.str('"#rrggbb" (night blue, mist white, underwater teal, vignette edge, grade shadows).'),
    colour2: S.str('"#rrggbb" - grade only: the highlight colour.'),
  };

  r.register<{ filter: FilterKind; name?: string; strength?: number; colour?: string; colour2?: string }>({
    name: 'filter.add',
    description:
      'Add a filter layer on the shown floor (night, mist, underwater, vignette, grade). It covers the whole map until its mask is painted (filter.maskPaint). Night becomes the floor\'s ambient darkness on the play map (lights cut through it); the others are baked into a sent image. One undo step. Returns the filter.',
    args: S.obj({ filter: S.oneOf([...FILTER_KINDS]), name: S.str('Layer name (default the filter\'s).'), ...filterFields }, ['filter']),
    run: async (ctx, a) => {
      const ed = battlemap(ctx.editor());
      checkColour(a.colour);
      checkColour(a.colour2);
      const { filter, ...rest } = a;
      const id = await addFilterLayer(ed, filter, rest);
      return filterInfo(ed, id);
    },
  });

  r.register<{ id?: string; filter?: FilterKind; strength?: number; colour?: string; colour2?: string }>({
    name: 'filter.set',
    description: 'Change a filter layer\'s kind / strength / colours (default: the active or top filter on the shown floor). One undo step.',
    args: S.obj({ id: S.str('Filter layer id.'), filter: S.oneOf([...FILTER_KINDS]), ...filterFields }),
    run: async (ctx, a) => {
      const ed = battlemap(ctx.editor());
      checkColour(a.colour);
      checkColour(a.colour2);
      const l = filterLayer(ed, a.id);
      const { id: _id, ...changes } = a;
      void _id;
      await setFilterParams(ed, l.id, changes as Partial<FilterParams>);
      return filterInfo(ed, l.id);
    },
  });

  r.register<{ id?: string; mode?: 'remove' | 'restore'; rect?: { x: number; y: number; width: number; height: number }; circle?: { x: number; y: number; radius: number; hardness?: number } }>({
    name: 'filter.maskPaint',
    description:
      'Paint a filter layer\'s mask, world px: mode "remove" (default) takes the filter away there (a lit room in a night map), "restore" brings it back. Give exactly one of rect or circle. One undo step. Returns the filter (maskTiles = painted tiles).',
    args: S.obj({
      id: S.str('Filter layer id (default the active or top filter on the shown floor).'),
      mode: S.oneOf(['remove', 'restore']),
      rect: S.obj({ x: S.num(), y: S.num(), width: S.num('', { minimum: 0 }), height: S.num('', { minimum: 0 }) }, ['x', 'y', 'width', 'height']),
      circle: S.obj({ x: S.num(), y: S.num(), radius: S.num('', { minimum: 0 }), hardness: S.num('0..1 (default 0.85).', { minimum: 0, maximum: 1 }) }, ['x', 'y', 'radius']),
    }),
    run: async (ctx, a) => {
      const ed = battlemap(ctx.editor());
      if (!!a.rect === !!a.circle) throw new AutomationError('Give exactly one of rect or circle.');
      const l = filterLayer(ed, a.id);
      const shape: MaskShape = a.rect ? { rect: a.rect } : { circle: a.circle! };
      const changed = await paintFilterMask(ed, l.id, shape, a.mode ?? 'remove');
      return { ...filterInfo(ed, l.id), changed };
    },
  });

  r.register<Record<string, never>>({
    name: 'filter.list',
    description: 'The filter layers on the shown floor, bottom first.',
    args: S.obj({}),
    run: (ctx) => {
      const ed = battlemap(ctx.editor());
      return { filters: floorFilterLayers(ed).map((l) => filterInfo(ed, l.id)) };
    },
  });
}
