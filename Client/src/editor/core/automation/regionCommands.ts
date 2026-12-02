/** Phase 5 territory commands for the automation bridge: add (with coast snapping), update,
 * remove, order, list (with area in units² and px²), select. Each runs what the territory tool and
 * its panel / menu run (vector/regionActions.ts, Editor.editVector: one undo step, or the batch's
 * step), so an AI edit is indistinguishable from clicks. Pure. */
import { BORDER_STYLES, type BorderStyle, type RegionItem } from '../document/vector';
import type { Editor } from '../Editor';
import { allLayers } from '../document/createDocument';
import { refreshTerritoryOverlay } from '../tools/territoryTool';
import { loadCoast } from '../vector/coastProvider';
import { expandCoastEdges, snapToCoast, type CoastSnap } from '../vector/coastSnap';
import {
  TERRITORY_TOOL_ID,
  addTerritory,
  deleteTerritory,
  moveTerritory,
  selectTerritory,
  selectedTerritoryId,
  territoryAreaInfo,
  territoryAreaText,
  territoryLayer,
  territoryStyle,
  updateTerritory,
  type SortMove,
} from '../vector/regionActions';
import { ensureVectorLayer } from '../vector/vectorLayers';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

interface Pt {
  x: number;
  y: number;
}

interface StyleArgs {
  colour?: string;
  borderWidth?: number;
  borderStyle?: BorderStyle;
  innerOpacity?: number;
  smoothing?: number;
  sort?: number;
  name?: string;
}

interface AddArgs extends StyleArgs {
  points: Pt[];
  layer?: string;
  coastSnap?: boolean;
  snapRadius?: number;
  landOnly?: boolean;
}

interface UpdateArgs extends StyleArgs {
  id: string;
  points?: Pt[];
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const pt = S.obj({ x: S.num('World px.'), y: S.num('World px.') }, ['x', 'y']);
const styleProps = {
  colour: S.str('"#rrggbb". Default: the territory tool\'s remembered colour.'),
  borderWidth: S.num('Image px.', { minimum: 0, maximum: 256 }),
  borderStyle: S.oneOf([...BORDER_STYLES], 'One of Wonderdraft\'s 4 border strips.'),
  innerOpacity: S.num('Fill alpha 0..1.', { minimum: 0, maximum: 1 }),
  smoothing: S.num('0..1 (Chaikin rounds).', { minimum: 0, maximum: 1 }),
  sort: S.int('Sort order: a higher territory hides lower ones (fill and border) inside itself.'),
  name: S.str('Display name.'),
};

function info(ed: Editor, r: RegionItem) {
  const a = territoryAreaInfo(ed, r);
  return {
    id: r.id,
    layer: r.layer,
    name: r.name ?? null,
    colour: r.colour,
    borderWidth: r.borderWidth,
    borderStyle: r.borderStyle,
    innerOpacity: r.innerOpacity,
    smoothing: r.smoothing ?? 0,
    sort: r.sort ?? 0,
    pointCount: r.points.length / 2,
    area: { px: Math.round(a.px), units: Math.round(a.units * 100) / 100, unit: `${a.unit}²`, text: territoryAreaText(ed, r) },
  };
}

function checkColour(c: string | undefined): void {
  if (c !== undefined && !HEX.test(c)) throw new AutomationError(`colour must be "#rrggbb", got "${c}".`);
}

function existing(ed: Editor, id: string): RegionItem {
  const r = ed.vectorItem('regions', id);
  if (!r) throw new AutomationError(`No territory "${id}".`);
  return r;
}

export function registerRegionCommands(r: CommandRegistry): void {
  r.register<AddArgs>({
    name: 'territory.add',
    writes: ['territories', 'layers'],
    description:
      'Draw a territory (Wonderdraft region) through `points` (world px, >= 3, a closed polygon), like the territory tool (Y). Style fields default to the tool\'s remembered options. coastSnap: snap every point within `snapRadius` (default 32 px) of the coastline onto it (the distance field\'s zero contour), and where two consecutive points are both snapped the edge follows the coast the shorter way round instead of cutting straight across - as Shift does in the tool. Goes on `layer`, else the active / first regions layer, else a new "Regions" layer. One undo step. Returns the territory with its area (units² and px²), and how many points snapped.',
    args: S.obj({ points: S.arr(pt, 'At least 3.', { minItems: 3, maxItems: 100000 }), layer: S.str('A regions layer id.'), coastSnap: S.bool('Snap to the coast (default false).'), snapRadius: S.num('World px, default 32.', { minimum: 0, maximum: 4096 }), landOnly: S.bool('With coastSnap: keep the outline on land - the outline is densified and every point over water snaps onto the nearest coast whatever its distance, so a rough outline never bulges into the sea (default false).'), ...styleProps }, ['points']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      checkColour(a.colour);
      if (a.layer && !territoryLayer(ed, a.layer)) throw new AutomationError(`"${a.layer}" is not a regions layer.`);
      let pts = a.points.flatMap((p) => [p.x, p.y]);
      let snapped = 0;
      if (a.coastSnap) {
        const cc = await loadCoast(ed);
        if (!cc || !cc.contours.length) throw new AutomationError('This map has no coastline to snap to (a battlemap, or no land yet).');
        const radius = a.snapRadius ?? 32;
        let src = a.points;
        let overWater: (p: Pt) => boolean = () => false;
        if (a.landOnly) {
          const land = allLayers(ed.doc).find((l) => l.kind === 'land');
          if (land) {
            const store = ed.rasterFor(land.id);
            overWater = (p) => store.sample(p.x, p.y) < 128;
            // Densify so an edge crossing a bay gets points in the water to pull onto the coast.
            src = densify(a.points, Math.max(16, radius / 2));
          }
        }
        const far = Math.max(ed.doc.canvas.width, ed.doc.canvas.height) / 4;
        const snaps: Array<CoastSnap | null> = src.map((p) => snapToCoast(cc, p.x, p.y, overWater(p) ? far : radius));
        snapped = snaps.filter(Boolean).length;
        const placed = src.flatMap((p, i) => (snaps[i] ? [snaps[i]!.x, snaps[i]!.y] : [p.x, p.y]));
        pts = expandCoastEdges(cc, placed, snaps, true);
      }
      const base = territoryStyle(ed.toolOptions(TERRITORY_TOOL_ID));
      const style = {
        colour: a.colour ?? base.colour,
        borderWidth: a.borderWidth ?? base.borderWidth,
        borderStyle: a.borderStyle ?? base.borderStyle,
        innerOpacity: a.innerOpacity ?? base.innerOpacity,
        smoothing: a.smoothing ?? base.smoothing,
        sort: a.sort ?? base.sort,
      };
      const layer = a.layer ?? (await ensureVectorLayer(ed, 'regions'));
      const item = await addTerritory(ed, pts, style, { name: a.name, layer });
      if (!item) throw new AutomationError(ed.vectorEditBlocker('regions', layer) ?? 'Could not draw the territory.');
      return { ...info(ed, item), snapped };
    },
  });

  r.register<UpdateArgs>({
    name: 'territory.update',
    description: 'Change a territory: any style field, its name ("" clears it) or its `points`. One undo step. Returns the territory with its area.',
    args: S.obj({ id: S.str('Territory id.'), points: S.arr(pt, 'New outline, >= 3 points.', { minItems: 3, maxItems: 100000 }), ...styleProps }, ['id']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      checkColour(a.colour);
      existing(ed, a.id);
      const changes: Partial<RegionItem> = {};
      for (const k of ['colour', 'borderWidth', 'borderStyle', 'innerOpacity', 'smoothing', 'sort', 'name'] as const) if (a[k] !== undefined) (changes as Record<string, unknown>)[k] = a[k];
      if (a.points) changes.points = a.points.flatMap((p) => [p.x, p.y]);
      const next = await updateTerritory(ed, a.id, changes);
      if (!next) throw new AutomationError(ed.vectorEditBlocker('regions', existing(ed, a.id).layer) ?? 'Could not update the territory.');
      return info(ed, next);
    },
  });

  r.register<{ ids: string[] }>({
    name: 'territory.remove',
    description: 'Delete territories by id (unknown ids are ignored). One undo step per territory inside the batch\'s step. Returns { removed, remaining }.',
    args: S.obj({ ids: S.arr(S.str(), 'Territory ids.', { minItems: 1, maxItems: 10000 }) }, ['ids']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      let removed = 0;
      for (const id of a.ids) if (ed.vectorItem('regions', id) && (await deleteTerritory(ed, id))) removed++;
      refreshTerritoryOverlay(ed);
      return { removed, remaining: ed.doc.regions.length };
    },
  });

  r.register<{ id: string; move: SortMove }>({
    name: 'territory.order',
    description: 'Bring a territory forward / to the front, or send it backward / to the back, past the territories it overlaps on its layer (changes its sort order; a higher one hides lower ones inside itself). One undo step. Returns the territory.',
    args: S.obj({ id: S.str('Territory id.'), move: S.oneOf(['forward', 'backward', 'front', 'back']) }, ['id', 'move']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      existing(ed, a.id);
      const next = await moveTerritory(ed, a.id, a.move);
      return info(ed, next ?? existing(ed, a.id));
    },
  });

  r.register<{ layer?: string; withPoints?: boolean }>({
    name: 'territory.list',
    writes: [],
    description: 'Every territory (optionally on one regions layer), bottom to top, each with its style, sort order and area in map units² and px² (Wonderdraft shows both). withPoints adds the stored outline as [{x, y}]. Returns { total, territories, selected }.',
    args: S.obj({ layer: S.str('A regions layer id.'), withPoints: S.bool('Include the outline points.') }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const list = ed.doc.regions.filter((t) => !a.layer || t.layer === a.layer);
      const sorted = [...list].sort((p, q) => (p.sort ?? 0) - (q.sort ?? 0) || (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
      const territories = sorted.map((t) => {
        const o: Record<string, unknown> = info(ed, t);
        if (a.withPoints) {
          const pts: Pt[] = [];
          for (let i = 0; i < t.points.length; i += 2) pts.push({ x: t.points[i], y: t.points[i + 1] });
          o.points = pts;
        }
        return o;
      });
      return { total: territories.length, territories, selected: selectedTerritoryId(ed) };
    },
  });

  r.register<{ id?: string | null }>({
    name: 'territory.select',
    description: 'Select a territory (its handles and area show in the territory tool), or clear the selection with no id. Not an undo step. Returns { selected }.',
    args: S.obj({ id: S.str('Territory id; omit to clear.') }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (a.id) existing(ed, a.id);
      selectTerritory(ed, a.id ?? null);
      refreshTerritoryOverlay(ed);
      return { selected: selectedTerritoryId(ed) };
    },
  });
}

/** Insert points along each edge of a closed polygon so no edge is longer than `step`. */
function densify(points: readonly Pt[], step: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
    for (let k = 0; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
}
