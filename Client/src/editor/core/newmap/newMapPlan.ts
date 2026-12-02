/** Plan 12 S1: New map settings -> what to create and the recipe that runs once the editor opens.
 * The recipe is ordinary automation commands (the same the wizard, the palette and the AI bridge
 * run), one undo step, so a new map can never do something the editor can't. Pure. */
import { previewSize, type LandmassProjection } from '../procgen/landmass';
import type { CommandCall } from '../automation/registry';
import { builtinTemplate } from '../templates/builtins';
import { solveWaterLevel } from './landSolve';
import { tierForScale } from '../worldgen/people/settings';
import { battleGenSettings, canvasSize, documentUnits, hexPx, kmPerPixel, mapKind, NEW_MAP_MAGIC_DEFAULTS, NEW_MAP_PEOPLE_DEFAULTS, reliefArgs, worldSettingsOf, type MapKind, type NewMapSettings } from './mapKinds';
import type { PreviewInput } from './preview';
import { normalizeCitySettings, SIZE_LABELS } from '../worldgen/city/settings';
import type { CitySettings } from '../worldgen/city/types';

export interface NewMapCreate {
  mode: 'atlas' | 'battlemap';
  width: number;
  height: number;
  units?: { name: 'km' | 'mi'; perPixel: number };
  pxPerSquare?: number;
  feetPerSquare?: number;
  projection?: 'equirect';
}

export interface NewMapRecipe {
  label: string;
  commands: CommandCall[];
  done: string;
}

export interface NewMapPlan {
  create: NewMapCreate;
  /** null = nothing to run (a blank map in the default look). */
  recipe: NewMapRecipe | null;
  startUnexplored: boolean;
}

/** The grid the preview and the land solver work on: 256 px on the long side (a globe 256 x 128). */
export function previewGrid(s: NewMapSettings): {
  width: number;
  height: number;
  projection: LandmassProjection;
} {
  const kind = mapKind(s.kind);
  const globe = kind.flavour === 'atlas' && kind.projection === 'equirect';
  if (globe) return { width: 256, height: 128, projection: 'equirect' };
  const c = canvasSize(s);
  return { ...previewSize(c.width, c.height, 256), projection: 'flat' };
}

/** The preview's input for an atlas kind's settings (null for battle / start-from kinds). */
export function previewInput(s: NewMapSettings, colours: PreviewInput['colours']): PreviewInput | null {
  const kind = mapKind(s.kind);
  if (kind.flavour !== 'atlas') return null;
  const g = previewGrid(s);
  return {
    land: s.land
      ? {
          pattern: s.land.pattern,
          roughness: s.land.roughness,
          detail: s.land.detail,
          seed: s.seed >>> 0,
          landPct: s.land.landPct,
        }
      : null,
    gridW: g.width,
    gridH: g.height,
    projection: g.projection,
    canvasW: canvasSize(s).width,
    kmPerPx: kmPerPixel(s),
    relief: s.relief,
    climate: s.climate,
    latitudes: g.projection === 'equirect' ? [90, -90] : [s.climate.latNorth, s.climate.latSouth],
    realms: kind.realms,
    colours,
    ...(kind.engine
      ? {
          world: worldSettingsOf(s),
          people: {
            on: !!s.people,
            seed: s.seed >>> 0,
            kingdoms: (s.people ?? NEW_MAP_PEOPLE_DEFAULTS).kingdoms,
            settlements: (s.people ?? NEW_MAP_PEOPLE_DEFAULTS).settlements,
            cultures: (s.people ?? NEW_MAP_PEOPLE_DEFAULTS).cultures,
          },
        }
      : {}),
  };
}

/** The landmass params a settings object generates (null = no land). */
export function landParams(s: NewMapSettings, waterLevel = 0.5) {
  if (!s.land) return null;
  return {
    pattern: s.land.pattern,
    roughness: s.land.roughness,
    detail: s.land.detail,
    waterLevel,
    seed: s.seed >>> 0,
    invert: false,
  };
}

/** Solve the water level for the settings' land % on the preview grid. */
export function solvedWaterLevel(s: NewMapSettings): { waterLevel: number; fraction: number } | null {
  // Engine kinds solve their own sea level (world.generate hits the land % exactly).
  if (worldSettingsOf(s)) return null;
  const p = landParams(s);
  if (!p || !s.land) return null;
  const g = previewGrid(s);
  return solveWaterLevel(p, s.land.landPct / 100, g.width, g.height, g.projection);
}

/** Scale + shift a built-in layout's commands (authored at 140 px squares from the origin). */
export function transformLayout(commands: readonly CommandCall[], k: number, offX: number, offY: number): CommandCall[] {
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return commands.map((c) => {
    const a = { ...(c.args as Record<string, unknown>) };
    if (typeof a.x === 'number') a.x = r(a.x * k + offX);
    if (typeof a.y === 'number') a.y = r(a.y * k + offY);
    if (Array.isArray(a.points)) a.points = (a.points as number[]).map((v, i) => r(v * k + (i % 2 ? offY : offX)));
    if (a.box && typeof a.box === 'object') {
      const b = a.box as { cx: number; cy: number; rx: number; ry: number };
      a.box = {
        cx: r(b.cx * k + offX),
        cy: r(b.cy * k + offY),
        rx: r(b.rx * k),
        ry: r(b.ry * k),
      };
    }
    return { name: c.name, args: a };
  });
}

/** A starting layout placed on the settings' grid: centred, whole squares. */
export function layoutCommands(s: NewMapSettings): CommandCall[] {
  if (!s.layout) return [];
  const t = builtinTemplate(s.layout);
  if (!t || !t.create.pxPerSquare) return [];
  const sq = t.create.pxPerSquare;
  const lw = Math.round(t.create.width / sq);
  const lh = Math.round(t.create.height / sq);
  const k = s.pxPerSquare / sq;
  const ox = Math.max(0, Math.floor((s.squaresX - lw) / 2)) * s.pxPerSquare;
  const oy = Math.max(0, Math.floor((s.squaresY - lh) / 2)) * s.pxPerSquare;
  return transformLayout(t.commands, k, ox, oy);
}

/** Squares a layout needs (the grid can't go below it). */
export function layoutSquares(layout: NewMapSettings['layout']): [number, number] | null {
  const t = layout ? builtinTemplate(layout) : undefined;
  if (!t?.create.pxPerSquare) return null;
  return [Math.round(t.create.width / t.create.pxPerSquare), Math.round(t.create.height / t.create.pxPerSquare)];
}

const kindNoun = (kind: MapKind) => kind.title.toLowerCase();

/** `magic.generate`'s arguments for the Magic group (S8). The seed is the map's, kept inside the
 * command's 31-bit range. */
export function magicArgs(s: NewMapSettings): Record<string, unknown> {
  const m = s.magic ?? NEW_MAP_MAGIC_DEFAULTS;
  return { seed: (s.seed >>> 0) & 0x7fffffff, ley: m.ley, wild: m.wild, dead: m.dead, planar: m.planar, islands: m.islands };
}

/** `city.generate`'s arguments for a settlement kind (S12): exactly the CitySettings fields, the
 * seed the map's (31-bit), districts copied. null when the settings carry no city. */
export function cityArgs(s: NewMapSettings): Record<string, unknown> | null {
  if (!s.city) return null;
  const c = normalizeCitySettings({ ...s.city, seed: (s.seed >>> 0) & 0x7fffffff });
  return { ...c, districts: [...c.districts] };
}

/** The settings the city preview draws: the map's seed with the city groups. */
export function cityPreviewSettings(s: NewMapSettings): CitySettings | null {
  return s.city ? normalizeCitySettings({ ...s.city, seed: (s.seed >>> 0) & 0x7fffffff }) : null;
}

/** `people.generate`'s arguments for the People group (the seed is the map's, so the preview's
 * kingdoms are the ones Create makes; landmarks show from the tier the map's scale reads at). */
export function peopleArgs(s: NewMapSettings): Record<string, unknown> {
  const p = s.people ?? NEW_MAP_PEOPLE_DEFAULTS;
  const kmPx = kmPerPixel(s);
  const widthKm = kmPx ? kmPx * canvasSize(s).width : null;
  return {
    seed: s.seed >>> 0,
    ...(p.kingdoms === null ? {} : { kingdoms: p.kingdoms }),
    settlements: p.settlements,
    cultures: p.cultures,
    landmarks: p.landmarks,
    landmarkTier: tierForScale(widthKm),
  };
}

/** Everything Create does, from the settings. `waterLevel` = the solver's answer (pass it in when
 * the screen already has it; otherwise it is solved here). */
export function buildNewMapPlan(s: NewMapSettings, waterLevel?: number): NewMapPlan {
  const kind = mapKind(s.kind);
  const { width, height } = canvasSize(s);
  if (kind.flavour === 'battle') {
    const commands: CommandCall[] = [];
    // Plan 12 S13: a generated preset - the kind's generator lays the ground, floors, walls, doors
    // and lights itself (one command, which joins the recipe's undo step).
    const gen = battleGenSettings(s);
    if (gen && s.battleGen) {
      commands.push({ name: `${s.battleGen.kind}.generate`, args: { ...gen } });
      return {
        create: { mode: 'battlemap', width, height, pxPerSquare: s.pxPerSquare, feetPerSquare: 5 },
        recipe: { label: `New map: ${kind.title}`, commands, done: `Generated the ${kind.title.toLowerCase()} (seed ${gen.seed}) - undo (Ctrl+Z) takes it back to an empty grid` },
        startUnexplored: false,
      };
    }
    if (s.ground)
      commands.push({
        name: 'shape.add',
        args: {
          kind: 'rect',
          box: { cx: width / 2, cy: height / 2, rx: width / 2, ry: height / 2 },
          fill: { material: s.ground, colour: '#6b6256', opacity: 1 },
          border: false,
          select: false,
        },
      });
    commands.push(...layoutCommands(s));
    const preset = kind.presets.find((p) => p.id === s.preset);
    const done = s.layout ? `Started from the “${preset?.name ?? s.layout}” layout - undo (Ctrl+Z) takes it back to an empty map` : `Laid the ${s.ground?.replace(/-/g, ' ')} ground - undo (Ctrl+Z) clears it`;
    return {
      create: {
        mode: 'battlemap',
        width,
        height,
        pxPerSquare: s.pxPerSquare,
        feetPerSquare: 5,
      },
      recipe: commands.length ? { label: `New map: ${kind.title}`, commands, done } : null,
      startUnexplored: false,
    };
  }
  if (kind.flavour !== 'atlas') throw new Error(`"${kind.title}" is not made from settings.`);
  const globe = kind.projection === 'equirect';
  const commands: CommandCall[] = [];
  if (s.theme !== 'adventure') commands.push({ name: 'theme.set', args: { themeId: s.theme } });
  let landPct: number | null = null;
  const world = worldSettingsOf(s);
  if (world) {
    // Plan 12 S2: the world engine - plates, collision mountains, volcanoes; land + elevation in
    // one command (which joins the recipe's undo step).
    commands.push({ name: 'world.generate', args: { ...world } });
    landPct = Math.round(world.landPct);
    // Plan 12 S6: "Life and people" (off by default) settles the world it just made - same undo step.
    if (s.people) commands.push({ name: 'people.generate', args: peopleArgs(s) });
    // Plan 12 S8: the optional Magic stage (off by default) - after People, same undo step.
    if (s.magic) commands.push({ name: 'magic.generate', args: magicArgs(s) });
  } else if (s.land) {
    const wl = waterLevel ?? solvedWaterLevel(s)?.waterLevel ?? 0.5;
    commands.push({ name: 'landmass.generate', args: landParams(s, wl)! });
    landPct = Math.round(s.land.landPct);
    const relief = reliefArgs(s.relief, s.seed >>> 0, width);
    if (relief) commands.push({ name: 'elevation.generate', args: relief });
  }
  // Plan 12 S12: settlement kinds lay out the city - its own site, streets, walls and places.
  const city = kind.city ? cityArgs(s) : null;
  if (city) commands.push({ name: 'city.generate', args: city });
  const hex = hexPx(s);
  if (hex)
    commands.push({
      name: 'grid.set',
      args: {
        kind: 'hex',
        hexOrientation: 'flat',
        pxPerSquare: hex,
        visible: true,
      },
    });
  // Plan 12 S13: the kind's own generator (hex terrain after the grid, a point-crawl, a sea chart,
  // the Underdark, a planar diagram) - the map's seed, the generator's defaults.
  if (kind.kindGen) commands.push({ name: kind.kindGen, args: { seed: (s.seed >>> 0) & 0x7fffffff } });
  const preset = kind.presets.find((p) => p.id === s.preset);
  if (preset?.compass && s.land)
    commands.push({
      name: 'compass.add',
      args: {
        x: Math.round(width * 0.9),
        y: Math.round(height * 0.85),
        size: Math.max(8, Math.round((420 * width) / 8192)),
      },
    });
  const done = city
    ? `Laid out the ${SIZE_LABELS[city.size as CitySettings['size']].toLowerCase()} (seed ${city.seed as number}) - undo (Ctrl+Z) takes it back to a blank map`
    : landPct != null
      ? `Generated the ${kindNoun(kind)}${globe ? ' on the globe' : ''} (seed ${s.seed >>> 0}, ${landPct}% land${world ? ', plates and relief' : ''}${world && s.people ? ', settled' : ''}${world && s.magic ? ', magic' : ''}) - undo (Ctrl+Z) takes it back to open sea` : kind.kindGen
        ? `Generated the ${kindNoun(kind)} (seed ${(s.seed >>> 0) & 0x7fffffff}) - undo (Ctrl+Z) takes it back to a blank map`
        : `Set up the ${kindNoun(kind)} - undo (Ctrl+Z) takes it back`;
  return {
    create: {
      mode: 'atlas',
      width,
      height,
      units: documentUnits(s),
      ...(globe ? { projection: 'equirect' as const } : {}),
    },
    recipe: commands.length ? { label: `New map: ${kind.title}`, commands, done } : null,
    startUnexplored: s.startUnexplored,
  };
}
