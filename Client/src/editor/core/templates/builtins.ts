/** Built-in map templates (Phase 9, the user's call): client RECIPES, not stored maps - a blank
 * project of the given mode and size, then a batch of automation commands run over it as one undo
 * step. The same commands the AI bridge and the UI use, so a recipe can never drift from what the
 * editor can do, and changing a recipe needs no data migration.
 *
 * Seeds are fixed, so "Continent" is the same continent every time (integer-hash procgen).
 *
 * Pure data + pure builders: no DOM, no Pixi. `templates.test.ts` runs every recipe on a real
 * Editor in node and checks the document it produces. */
import type { CommandCall } from '../automation/registry';
import type { MapMode } from '../document/types';

export type BuiltinTemplateId = 'continent' | 'archipelago' | 'dungeon' | 'tavern';

export interface BuiltinTemplate {
  id: BuiltinTemplateId;
  name: string;
  description: string;
  mode: MapMode;
  /** The blank project the recipe starts from (project.create / the store's create). */
  create: { width: number; height: number; pxPerSquare?: number; units?: { name: 'mi' | 'km' | 'ft' | 'm'; perPixel: number } };
  /** A CSS gradient for the picker card (built-ins have no thumbnail asset). */
  swatch: string;
  commands: CommandCall[];
}

// ------------------------------------------------------------------------------ battlemap helpers

const SQ = 140;
const px = (squares: number) => squares * SQ;

/** A room: material floor (a shape), its closed wall (corners in squares). */
function room(x0: number, y0: number, x1: number, y1: number, material: string): CommandCall[] {
  const [ax, ay, bx, by] = [px(x0), px(y0), px(x1), px(y1)];
  return [
    { name: 'shape.add', args: { kind: 'rect', box: { cx: (ax + bx) / 2, cy: (ay + by) / 2, rx: (bx - ax) / 2, ry: (by - ay) / 2 }, fill: { material, colour: '#6b6256', opacity: 1 }, border: false, select: false } },
    { name: 'wall.add', args: { points: [ax, ay, bx, ay, bx, by, ax, by], closed: true } },
  ];
}

/** A corridor floor (no wall of its own: rooms' doors open onto it). */
function floorStrip(x0: number, y0: number, x1: number, y1: number, material: string): CommandCall {
  const [ax, ay, bx, by] = [px(x0), px(y0), px(x1), px(y1)];
  return { name: 'shape.add', args: { kind: 'rect', box: { cx: (ax + bx) / 2, cy: (ay + by) / 2, rx: (bx - ax) / 2, ry: (by - ay) / 2 }, fill: { material, colour: '#6b6256', opacity: 1 }, border: false, select: false } };
}

/** A door on a wall at (x, y) in squares (on a wall line). */
const door = (x: number, y: number, extra: Record<string, unknown> = {}): CommandCall => ({ name: 'door.add', args: { x: px(x), y: px(y), ...extra } });
const light = (x: number, y: number, preset: string): CommandCall => ({ name: 'light.add', args: { x: px(x), y: px(y), preset } });

// ------------------------------------------------------------------------------ the four

export const BUILTIN_TEMPLATES: readonly BuiltinTemplate[] = [
  {
    id: 'continent',
    name: 'Continent',
    description: 'One big landmass with satellite islands, a lake and a compass rose, in the Adventure theme.',
    mode: 'atlas',
    create: { width: 8192, height: 4096, units: { name: 'mi', perPixel: 0.5 } },
    swatch: 'linear-gradient(135deg, #2f5d7c 0%, #2f5d7c 30%, #c9b27c 31%, #8aa05a 60%, #2f5d7c 61%)',
    commands: [
      { name: 'theme.set', args: { themeId: 'adventure' } },
      { name: 'landmass.generate', args: { pattern: 'continent', seed: 20261129, roughness: 0.55, waterLevel: 0.5 } },
      { name: 'compass.add', args: { x: 7400, y: 3500, size: 420 } },
    ],
  },
  {
    id: 'archipelago',
    name: 'Archipelago',
    description: 'A scatter of islands across open sea, in the Eastward theme.',
    mode: 'atlas',
    create: { width: 8192, height: 4096, units: { name: 'mi', perPixel: 0.25 } },
    swatch: 'radial-gradient(circle at 25% 35%, #d8c99a 0 9%, transparent 10%), radial-gradient(circle at 65% 60%, #d8c99a 0 12%, transparent 13%), radial-gradient(circle at 80% 25%, #d8c99a 0 6%, transparent 7%), #3f7f95',
    commands: [
      { name: 'theme.set', args: { themeId: 'eastward' } },
      { name: 'landmass.generate', args: { pattern: 'archipelago', seed: 7151, roughness: 0.6, waterLevel: 0.62 } },
      { name: 'compass.add', args: { x: 600, y: 600, size: 380 } },
    ],
  },
  {
    id: 'dungeon',
    name: 'Dungeon floor',
    description: 'Three flagstone rooms on a corridor, walled, with doors (one secret) and torches. 24 × 24 squares.',
    mode: 'battlemap',
    create: { width: px(24), height: px(24), pxPerSquare: SQ },
    swatch: 'linear-gradient(90deg, #1c1a18 0 10%, #77706a 10% 45%, #1c1a18 45% 55%, #77706a 55% 90%, #1c1a18 90%)',
    commands: [
      floorStrip(10, 5, 14, 7, 'dirt'),
      floorStrip(6, 9, 8, 14, 'dirt'),
      ...room(2, 2, 10, 9, 'flagstone'),
      ...room(14, 3, 22, 11, 'flagstone'),
      ...room(3, 14, 12, 22, 'cobble'),
      door(10, 6),
      door(14, 6),
      door(7, 9),
      door(7, 14, { secret: true }),
      light(6, 5.5, 'Torch'),
      light(18, 7, 'Torch'),
      light(7.5, 18, 'Candle'),
    ],
  },
  {
    id: 'tavern',
    name: 'Tavern',
    description: 'A plank-floored common room with a kitchen, a front door, a hearth and lanterns. 18 × 14 squares.',
    mode: 'battlemap',
    create: { width: px(18), height: px(14), pxPerSquare: SQ },
    swatch: 'repeating-linear-gradient(90deg, #8a5a32 0 14px, #7a4e2a 14px 16px), #8a5a32',
    commands: [
      ...room(1, 1, 17, 13, 'planks'),
      // The kitchen partition, with its own door.
      { name: 'wall.add', args: { points: [px(12), px(1), px(12), px(13)] } },
      door(9, 13),
      door(12, 7),
      light(6, 2, 'Torch'),
      light(4, 8, 'Lantern'),
      light(9, 8, 'Lantern'),
      light(14.5, 4, 'Candle'),
    ],
  },
];

export function builtinTemplate(id: string): BuiltinTemplate | undefined {
  return BUILTIN_TEMPLATES.find((t) => t.id === id);
}
