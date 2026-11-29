/** Filter layer actions (Phase 7, Plan/03 §10 "night / mist / underwater / vignette / grade"): one
 * module shared by the layers panel's "Add filter" menu and controls, the filter-mask brush
 * (Shift+O) and the automation commands. Each edit is one undo step.
 *
 * A filter layer (kind 'filter', group 'effects') = `params` (document/battle.ts FilterParams) + an
 * R8 mask store with the layer's id that marks where the filter is REMOVED - empty = the whole
 * map, so a new filter costs no tiles. Pure apart from the Editor. `filterActions.test.ts`. */
import { allLayers, findLayer } from '../document/createDocument';
import { FILTER_DEFAULTS, FILTER_KINDS, FILTER_LABEL, filterParams, layerFloor, type FilterKind, type FilterParams } from '../document/battle';
import type { Layer } from '../document/types';
import type { Editor } from '../Editor';

export const FILTER_MASK_TOOL_ID = 'filterMask';

const HEX = /^#[0-9a-fA-F]{6}$/;

export function isFilterKind(v: unknown): v is FilterKind {
  return (FILTER_KINDS as readonly string[]).includes(v as string);
}

/** Filter layers on the shown floor, bottom first. */
export function floorFilterLayers(editor: Editor): Layer[] {
  const floor = editor.activeFloorId;
  return allLayers(editor.doc).filter((l) => l.kind === 'filter' && layerFloor(editor.doc, l) === floor);
}

/** The filter the mask brush paints: the active layer when it is a filter, else the top one on the
 * shown floor. */
export function targetFilterLayer(editor: Editor): Layer | null {
  const active = editor.activeLayer;
  if (active?.kind === 'filter') return active;
  const list = floorFilterLayers(editor);
  return list[list.length - 1] ?? null;
}

/** Add a filter layer (on the shown floor, top of the effects group) - one undo step. */
export async function addFilterLayer(editor: Editor, kind: FilterKind, changes: Partial<Omit<FilterParams, 'filter'>> & { name?: string } = {}): Promise<string> {
  const { name, ...p } = changes;
  const params = cleanParams({ ...FILTER_DEFAULTS[kind], ...p, filter: kind });
  return editor.addLayer('filter', name ?? FILTER_LABEL[kind], params as unknown as Record<string, unknown>);
}

function cleanParams(p: FilterParams): FilterParams {
  const out: FilterParams = { filter: p.filter, strength: Math.min(1, Math.max(0, Number.isFinite(p.strength) ? p.strength : FILTER_DEFAULTS[p.filter].strength)), colour: HEX.test(p.colour) ? p.colour : FILTER_DEFAULTS[p.filter].colour };
  const c2 = p.colour2 && HEX.test(p.colour2) ? p.colour2 : FILTER_DEFAULTS[p.filter].colour2;
  if (c2) out.colour2 = c2;
  return out;
}

/** Change a filter layer's params (strength / colours / kind) - one undo step. Changing the kind
 * resets the colours to that kind's defaults unless given. */
export async function setFilterParams(editor: Editor, layerId: string, changes: Partial<FilterParams>, label?: string): Promise<FilterParams | null> {
  const layer = findLayer(editor.doc, layerId);
  if (!layer || layer.kind !== 'filter') return null;
  const cur = filterParams(layer);
  const kind = changes.filter && isFilterKind(changes.filter) ? changes.filter : cur.filter;
  const base = kind !== cur.filter ? { ...FILTER_DEFAULTS[kind], strength: cur.strength } : cur;
  const next = cleanParams({ ...base, ...changes, filter: kind });
  await editor.setLayer(layerId, { params: { ...layer.params, ...next } }, label ?? `Change "${layer.name}"`);
  return next;
}

export type MaskShape = { rect: { x: number; y: number; width: number; height: number } } | { circle: { x: number; y: number; radius: number; hardness?: number } };

/** Paint a filter's mask: 'remove' = the filter goes away there, 'restore' = it comes back. Image
 * px. One undo step. Resolves whether anything changed. */
export function paintFilterMask(editor: Editor, layerId: string, shape: MaskShape, mode: 'remove' | 'restore' = 'remove'): Promise<boolean> {
  const layer = findLayer(editor.doc, layerId);
  if (!layer || layer.kind !== 'filter') return Promise.resolve(false);
  const label = `${mode === 'remove' ? 'Remove' : 'Restore'} ${layer.name.toLowerCase()} ${'rect' in shape ? 'area' : 'circle'}`;
  return editor.editRaster(layerId, label, (store) => {
    if ('circle' in shape) {
      const c = shape.circle;
      store.stampDab({ x: c.x, y: c.y, radius: Math.max(1, c.radius), hardness: c.hardness ?? 0.85, mode: mode === 'remove' ? 'add' : 'erase', strength: 1 });
      return;
    }
    const r = shape.rect;
    const s = store.scale;
    const x0 = Math.floor(Math.max(0, r.x) * s);
    const y0 = Math.floor(Math.max(0, r.y) * s);
    const x1 = Math.ceil(Math.min(editor.doc.canvas.width, r.x + r.width) * s);
    const y1 = Math.ceil(Math.min(editor.doc.canvas.height, r.y + r.height) * s);
    const w = x1 - x0;
    const h = y1 - y0;
    if (w <= 0 || h <= 0) return;
    const src = new Uint8Array(w * h).fill(mode === 'remove' ? 255 : 0);
    store.writeRegion(x0, y0, w, h, src, mode === 'remove' ? 'max' : 'min');
  });
}

/** Clear a filter's mask (the filter covers the whole map again). One undo step. */
export function clearFilterMask(editor: Editor, layerId: string): Promise<boolean> {
  const layer = findLayer(editor.doc, layerId);
  if (!layer || layer.kind !== 'filter') return Promise.resolve(false);
  return editor.editRaster(layerId, `Clear ${layer.name.toLowerCase()} mask`, (store) => {
    for (const key of [...store.keys()]) store.replaceTile(key, null);
  });
}
