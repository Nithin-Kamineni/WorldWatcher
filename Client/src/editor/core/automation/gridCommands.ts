/** Phase 6 automation: the map grid (`doc.canvas.grid`). Each command is the same call the grid
 * panel / # key makes (overlay/gridActions.ts), so one undo step each and the same journal. */
import type { GridSpec } from '../document/types';
import { cellLabel, gridShaderParams } from '../overlay/grid';
import { setGrid, toggleGrid, type GridPatch } from '../overlay/gridActions';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const GRID_ARGS = S.obj({
  kind: S.oneOf(['none', 'square', 'hex'], 'none / square / hex.'),
  hexOrientation: S.oneOf(['flat', 'pointed'], 'Hex only: flat top (WD "flat hex") or pointy top.'),
  pxPerSquare: S.num("Cell size in image px: a square's side, a hex's flat-to-flat width (8..2048).", { minimum: 8, maximum: 2048 }),
  feetPerSquare: S.num('Feet per cell (battlemap measurements).', { minimum: 0.1, maximum: 1000 }),
  visible: S.bool('Drawn (the # key toggles this).'),
  colour: S.str('"#rrggbb".', { minLength: 7, maxLength: 7 }),
  opacity: S.num('0..1.', { minimum: 0, maximum: 1 }),
  lineWidth: S.num('Line width in image px (0.25..256); never thinner than ~1 screen px on screen.', { minimum: 0.25, maximum: 256 }),
  offsetX: S.num('Image px the grid is shifted by.'),
  offsetY: S.num('Image px the grid is shifted by.'),
  aboveObjects: S.bool('Drawn above the stamps (true) or just under them, above paths and territories.'),
  exported: S.bool('Included in exports (the export menu can override per export).'),
});

function describe(g: GridSpec) {
  const p = gridShaderParams(g);
  return { grid: g, drawn: g.kind !== 'none' && g.visible && p.kind !== 0 };
}

export function registerGridCommands(r: CommandRegistry): void {
  r.register<Record<string, never>>({
    name: 'grid.get',
    writes: [],
    description: 'The open map\'s grid (doc.canvas.grid: kind, hexOrientation, pxPerSquare, feetPerSquare, visible, colour, opacity, lineWidth, offsets, aboveObjects, exported) and whether it is drawn.',
    args: S.obj({}),
    run: (ctx) => describe(ctx.editor().doc.canvas.grid),
  });

  r.register<GridPatch>({
    name: 'grid.set',
    writes: ['cartography'],
    description: 'Change any grid fields (one undo step): type none / square / hex (+ hexOrientation flat / pointed), size, line width, colour, opacity, offset, above or below objects, include in exports. Returns the grid.',
    args: GRID_ARGS,
    run: async (ctx, a) => {
      if (!Object.keys(a).length) throw new AutomationError('grid.set needs at least one field.');
      const ed = ctx.editor();
      await setGrid(ed, a);
      return describe(ed.doc.canvas.grid);
    },
  });

  r.register<Record<string, never>>({
    name: 'grid.toggle',
    description: 'Show / hide the grid like the # key (one undo step). A map with no grid type gets a square grid (battlemap) or a flat hex grid (atlas).',
    args: S.obj({}),
    run: async (ctx) => {
      const ed = ctx.editor();
      await toggleGrid(ed);
      return describe(ed.doc.canvas.grid);
    },
  });

  r.register<{ x: number; y: number }>({
    name: 'grid.cellAt',
    writes: [],
    description: 'The grid cell under an image point: "square C7" / "hex C7" (column letters + row number), or "" with no grid.',
    args: S.obj({ x: S.num('Image px.'), y: S.num('Image px.') }, ['x', 'y']),
    run: (ctx, a) => ({ cell: cellLabel(ctx.editor().doc.canvas.grid, a.x, a.y) }),
  });
}
