/** Phase 6 automation: measuring (pure - nothing is written, the measure tool is view-only).
 * Units come from the open map (`doc.canvas.units`, the grid for squares / feet) unless the call
 * gives `perPixel` / `unit`, so it also works with no map open. */
import type { Editor } from '../Editor';
import type { GridSpec, UnitName } from '../document/types';
import { formatAreaResult, formatDistance, measureArea, measureDistance, type MeasureUnits } from '../overlay/measure';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const POINTS = S.arr(S.obj({ x: S.num(), y: S.num() }, ['x', 'y']), 'Image px points, in order.', { minItems: 2, maxItems: 10000 });
const UNIT_ARGS = {
  perPixel: S.num('Map units per image px (default: the open map\'s).', { minimum: 1e-12 }),
  unit: S.oneOf(['mi', 'km', 'ft', 'm'], "Unit name (default: the open map's)."),
};

interface Args {
  points: Array<{ x: number; y: number }>;
  perPixel?: number;
  unit?: UnitName;
}

function context(ed: Editor | null, a: Args): { units: MeasureUnits; grid: GridSpec | null; battlemap: boolean } {
  const doc = ed?.doc;
  const perPixel = a.perPixel ?? doc?.canvas.units.perPixel;
  const name = a.unit ?? doc?.canvas.units.name;
  if (!perPixel || !name) throw new AutomationError('No map is open: pass perPixel and unit.');
  return { units: { perPixel, name }, grid: doc?.canvas.grid ?? null, battlemap: doc?.mode === 'battlemap' };
}

const flat = (pts: Args['points']) => pts.flatMap((p) => [p.x, p.y]);

export function registerMeasureCommands(r: CommandRegistry): void {
  r.register<Args & { closed?: boolean }>({
    name: 'measure.distance',
    writes: [],
    description:
      'Distance along a polyline in map units (like the measure tool, M): px, units, unit, and with a grid squares (px / cell size), feet (squares x feetPerSquare) and cells counted the grid\'s way (5e diagonals / hex steps). `closed` adds the leg back to the start. Nothing is written.',
    args: S.obj({ points: POINTS, closed: S.bool('Add the closing leg (default false).'), ...UNIT_ARGS }, ['points']),
    needsEditor: false,
    run: (ctx, a) => {
      const c = context(ctx.host.editor(), a);
      const d = measureDistance(flat(a.points), c.units, c.grid, !!a.closed);
      return { ...d, text: formatDistance(d, c.battlemap) };
    },
  });

  r.register<Args>({
    name: 'measure.area',
    writes: [],
    description: 'Area of the closed polygon through the points (3+) in map units² (and grid cells when a grid is set), like the measure tool\'s area mode. Nothing is written.',
    args: S.obj({ points: { ...POINTS, minItems: 3 }, ...UNIT_ARGS }, ['points']),
    needsEditor: false,
    run: (ctx, a) => {
      const c = context(ctx.host.editor(), a);
      const res = measureArea(flat(a.points), c.units, c.grid);
      return { ...res, text: formatAreaResult(res) };
    },
  });
}
