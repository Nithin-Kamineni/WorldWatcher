/** Territory actions (Phase 5, Plan/03 §7): ONE module shared by the territory tool's keys, the
 * options panel, the right-click menu (U10) and the automation commands, so a click and its
 * command are the same code. Every content change is one undo step with a readable name (U4).
 *
 * Also the territory selection (UI state, one per editor in a WeakMap like objectSelection) and
 * the area readout (units² and px², as Wonderdraft shows both). Pure apart from the Editor. */
import { allLayers, findLayer } from '../document/createDocument';
import { BORDER_STYLES, compareRegionOrder, newVectorId, type BorderStyle, type RegionItem } from '../document/vector';
import type { Editor } from '../Editor';
import type { ToolOptionValues } from '../tools/types';
import { regionGeometry } from './geometry';
import { formatArea, areaInUnits } from './polygon';
import { ensureVectorLayer, vectorTargetLayer } from './vectorLayers';

export const TERRITORY_TOOL_ID = 'territory';

// ------------------------------------------------------------------------------ options

/** The territory tool's options as a style (colour is stored 0xRRGGBB like the colour brush). */
export interface TerritoryStyle {
  colour: string;
  borderWidth: number;
  borderStyle: BorderStyle;
  innerOpacity: number;
  smoothing: number;
  sort: number;
}

export const TERRITORY_DEFAULTS: TerritoryStyle = { colour: '#1f4fa8', borderWidth: 6, borderStyle: 'dash', innerOpacity: 0.25, smoothing: 0.2, sort: 0 };

export const hexOf = (n: number): string => `#${(Math.max(0, Math.min(0xffffff, Math.round(n))) >>> 0).toString(16).padStart(6, '0')}`;
export const numOf = (hex: string): number => parseInt(hex.slice(1), 16);

export function territoryStyle(o: ToolOptionValues | undefined): TerritoryStyle {
  const d = TERRITORY_DEFAULTS;
  const num = (k: string, def: number) => (o && typeof o[k] === 'number' && Number.isFinite(o[k]) ? o[k] : def);
  const styleIdx = Math.round(num('borderStyle', BORDER_STYLES.indexOf(d.borderStyle)));
  return {
    colour: o && typeof o.colour === 'number' ? hexOf(o.colour) : d.colour,
    borderWidth: Math.max(0, num('borderWidth', d.borderWidth)),
    borderStyle: BORDER_STYLES[Math.max(0, Math.min(BORDER_STYLES.length - 1, styleIdx))],
    innerOpacity: Math.max(0, Math.min(1, num('innerOpacity', d.innerOpacity))),
    smoothing: Math.max(0, Math.min(1, num('smoothing', d.smoothing))),
    sort: Math.round(num('sort', d.sort)),
  };
}

/** A new territory's item from a style (optional fields omitted when default). */
export function makeTerritory(layer: string, points: number[], style: TerritoryStyle, name?: string, id = newVectorId('regions')): RegionItem {
  const r: RegionItem = { id, layer, points, colour: style.colour, borderWidth: style.borderWidth, borderStyle: style.borderStyle, innerOpacity: style.innerOpacity };
  if (style.smoothing > 0) r.smoothing = style.smoothing;
  if (style.sort !== 0) r.sort = style.sort;
  if (name) r.name = name;
  return r;
}

/** Apply partial changes, keeping the "omit when default" rule. */
export function withChanges(item: RegionItem, changes: Partial<Omit<RegionItem, 'id'>>): RegionItem {
  const next: RegionItem = { ...item, ...changes };
  if (!next.smoothing) delete next.smoothing;
  if (!next.sort) delete next.sort;
  if (!next.name) delete next.name;
  return next;
}

// ------------------------------------------------------------------------------ selection

interface SelState {
  id: string | null;
}
const sel = new WeakMap<object, SelState>();

export function selectedTerritoryId(editor: object): string | null {
  return sel.get(editor)?.id ?? null;
}

export function selectedTerritory(editor: Editor): RegionItem | null {
  const id = selectedTerritoryId(editor);
  return id ? (editor.vectorItem('regions', id) ?? null) : null;
}

export function selectTerritory(editor: Editor, id: string | null): void {
  const s = sel.get(editor) ?? { id: null };
  sel.set(editor, s);
  if (s.id === id) return;
  s.id = id;
  editor.emit();
}

// ------------------------------------------------------------------------------ queries

/** Topmost territory under (x, y) (inside, or within `tol` px of its border). */
export function hitTerritory(editor: Editor, x: number, y: number, tol: number): RegionItem | null {
  const visible = new Set(allLayers(editor.doc).filter((l) => l.kind === 'regions' && l.visible).map((l) => l.id));
  const hits = editor.vectorIndex.hitTest(x, y, tol, { coll: 'regions', layers: visible });
  return (hits[0]?.item as RegionItem | undefined) ?? null;
}

export function territoryAreaPx(item: RegionItem): number {
  return regionGeometry(item).area;
}

/** "2,500 mi² · 10,000 px²". */
export function territoryAreaText(editor: Editor, item: RegionItem): string {
  const u = editor.doc.canvas.units;
  return formatArea(territoryAreaPx(item), u.perPixel, u.name);
}

export function territoryAreaInfo(editor: Editor, item: RegionItem): { px: number; units: number; unit: string } {
  const u = editor.doc.canvas.units;
  const px = territoryAreaPx(item);
  return { px, units: areaInUnits(px, u.perPixel), unit: u.name };
}

export function territoryLabel(item: RegionItem): string {
  return item.name ? `"${item.name}"` : 'territory';
}

// ------------------------------------------------------------------------------ edits

/** Draw a territory (one undo step "Draw territory"; a "Regions" layer first if the map has none). */
export async function addTerritory(editor: Editor, points: number[], style: TerritoryStyle, opts: { name?: string; layer?: string } = {}): Promise<RegionItem | null> {
  if (points.length < 6) return null;
  const layer = opts.layer ?? (await ensureVectorLayer(editor, 'regions'));
  const item = makeTerritory(layer, points, style, opts.name);
  const ok = await editor.editVector('regions', opts.name ? `Draw territory "${opts.name}"` : 'Draw territory', { put: [item], remove: [] });
  return ok ? item : null;
}

export async function updateTerritory(editor: Editor, id: string, changes: Partial<Omit<RegionItem, 'id'>>, label?: string): Promise<RegionItem | null> {
  const item = editor.vectorItem('regions', id);
  if (!item) return null;
  const next = withChanges(item, changes);
  if (JSON.stringify(next) === JSON.stringify(item)) return item;
  const ok = await editor.editVector('regions', label ?? `Edit ${territoryLabel(item)}`, { put: [next], remove: [] });
  return ok ? next : null;
}

/** Option names for undo labels ("Change territory border width"). */
const STYLE_NAMES: Record<keyof TerritoryStyle, string> = { colour: 'colour', borderWidth: 'border width', borderStyle: 'border style', innerOpacity: 'inner opacity', smoothing: 'smoothing', sort: 'sort order' };

/** Apply one style option to a territory (the options panel with a territory selected). */
export function setTerritoryStyle<K extends keyof TerritoryStyle>(editor: Editor, id: string, key: K, value: TerritoryStyle[K]): Promise<RegionItem | null> {
  const item = editor.vectorItem('regions', id);
  if (!item) return Promise.resolve(null);
  return updateTerritory(editor, id, { [key]: value } as Partial<RegionItem>, `Change ${territoryLabel(item)} ${STYLE_NAMES[key]}`);
}

export function renameTerritory(editor: Editor, id: string, name: string): Promise<RegionItem | null> {
  const item = editor.vectorItem('regions', id);
  if (!item) return Promise.resolve(null);
  const n = name.trim();
  return updateTerritory(editor, id, { name: n || undefined }, n ? `Rename territory to "${n}"` : `Clear the name of ${territoryLabel(item)}`);
}

export async function deleteTerritory(editor: Editor, id: string): Promise<boolean> {
  const item = editor.vectorItem('regions', id);
  if (!item) return false;
  const ok = await editor.editVector('regions', `Delete ${territoryLabel(item)}`, { put: [], remove: [id] });
  if (ok && selectedTerritoryId(editor) === id) selectTerritory(editor, null);
  return ok;
}

export type SortMove = 'forward' | 'backward' | 'front' | 'back';

/** The sort value that moves `item` past the next overlapping territory on its layer (forward /
 * backward) or above / below all of them (front / back); null when it is already there. */
export function sortAfterMove(editor: Editor, item: RegionItem, move: SortMove): number | null {
  const b = regionGeometry(item).bounds;
  const others = editor.vectorIndex
    .search(b, 'regions')
    .map((e) => e.item as RegionItem)
    .filter((r) => r.id !== item.id && r.layer === item.layer)
    .sort(compareRegionOrder);
  const above = others.filter((r) => compareRegionOrder(r, item) > 0);
  const below = others.filter((r) => compareRegionOrder(r, item) < 0);
  const s = (r: RegionItem) => r.sort ?? 0;
  switch (move) {
    case 'forward':
      return above.length ? s(above[0]) + 1 : null;
    case 'backward':
      return below.length ? s(below[below.length - 1]) - 1 : null;
    case 'front':
      return above.length ? s(above[above.length - 1]) + 1 : null;
    case 'back':
      return below.length ? s(below[0]) - 1 : null;
  }
}

const MOVE_LABEL: Record<SortMove, string> = { forward: 'Bring forward', backward: 'Send backward', front: 'Bring to front', back: 'Send to back' };

export async function moveTerritory(editor: Editor, id: string, move: SortMove): Promise<RegionItem | null> {
  const item = editor.vectorItem('regions', id);
  if (!item) return null;
  const sort = sortAfterMove(editor, item, move);
  if (sort === null) return item;
  return updateTerritory(editor, id, { sort }, `${MOVE_LABEL[move]} ${territoryLabel(item)}`);
}

/** The regions layer a new territory goes on (no layer is created). */
export function territoryLayer(editor: Editor, id?: string): string | null {
  if (id) {
    const l = findLayer(editor.doc, id);
    return l && l.kind === 'regions' ? l.id : null;
  }
  return vectorTargetLayer(editor, 'regions');
}
