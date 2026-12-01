/** The tool rail's categories (AU7, 2026-11-30): the rail shows one button per category, the
 * category's tools sit in a strip at the top of the options panel (Wonderdraft's mode bar + tool
 * panel). ~40 tools in one column made the rail longer than the window and hid what belonged
 * together. Pure data + the helpers both the rail and the strip use.
 *
 * Every tool in TOOL_ORDER must be in exactly one category (toolCategories.test.ts); a tool that
 * isn't lands in 'other' rather than vanishing from the screen. */
import type { Editor } from '../Editor';
import { TOOL_ORDER } from './builtinTools';

export interface ToolCategory {
  id: string;
  label: string;
  /** One line for the rail tooltip. */
  hint: string;
  tools: readonly string[];
  /** Plan/11 UI2 §3.5 / principle 5: the rail reads in the order a map gets built, with a thin
   * divider between the bands - 1 shape the world, 2 dress it, 3 name and share it, 4 battlemap. */
  band: 1 | 2 | 3 | 4;
}

/** Plan/11 UI2 (D9): tools that are real tools with real keys but are not worth a rail button.
 * Pan is Space / the middle button, zoom is the wheel and the view cluster; both keep H / Z and
 * the command palette. They are deliberately in no category, so `visibleCategories` must not
 * sweep them into "More tools" either. */
export const RAIL_HIDDEN_TOOLS: ReadonlySet<string> = new Set(['pan', 'zoom']);

/** Plan/11 UI2 (D7): the Phase 1 R8 brush / eraser are not offered on atlas maps - the colour and
 * texture brushes replaced them. B / E still reach them on an old R8 layer, and battlemaps keep
 * them on the rail. */
const HIDDEN_BY_MODE: Readonly<Record<'atlas' | 'battlemap', ReadonlySet<string>>> = {
  atlas: new Set(['brush', 'eraser']),
  battlemap: new Set(),
};

export const TOOL_CATEGORIES: readonly ToolCategory[] = [
  { id: 'select', label: 'Select', hint: 'Pick, move and edit what is on the map', tools: ['select'], band: 1 },
  { id: 'land', label: 'Land', hint: 'Paint, erase and reshape the landmass', tools: ['landBrush', 'landEraser', 'raiseCoast', 'lowerCoast', 'lasso'], band: 1 },
  { id: 'relief', label: 'Elevation', hint: 'Hills, mountains, hill shading and contour lines', tools: ['elevationRaise', 'elevationLower'], band: 1 },
  { id: 'water', label: 'Water', hint: 'Lakes and rivers on the land', tools: ['freshwaterBrush', 'freshwaterEraser', 'lake', 'river'], band: 1 },
  {
    id: 'paint',
    label: 'Paint',
    hint: 'Ground textures and colour',
    tools: ['textureBrush', 'textureEraser', 'colourBrush', 'colourEraser', 'colourFill', 'eyedropper', 'brush', 'eraser'],
    band: 2,
  },
  { id: 'symbols', label: 'Symbols', hint: 'Stamps, scattered forests and fills', tools: ['stamp', 'scatter', 'areaFill', 'objectEraser'], band: 2 },
  { id: 'paths', label: 'Paths & shapes', hint: 'Roads, borders and shapes', tools: ['path', 'pathEdit', 'shape'], band: 2 },
  { id: 'regions', label: 'Regions', hint: 'Territories and kingdoms', tools: ['territory'], band: 2 },
  { id: 'text', label: 'Labels', hint: 'Names, boxes and cartouches', tools: ['label', 'box'], band: 3 },
  { id: 'overlays', label: 'Cartography', hint: 'Compass, scale bar, frame, measure and trace images', tools: ['cartography', 'measure', 'trace'], band: 3 },
  { id: 'pins', label: 'Pins', hint: 'Link places to articles, NPCs and quests', tools: ['pin'], band: 3 },
  { id: 'unexplored', label: 'Unexplored', hint: 'Hide what the players have not found yet', tools: ['unexploredReveal', 'unexploredHide'], band: 3 },
  { id: 'walls', label: 'Walls & doors', hint: 'Walls and doors that block sight', tools: ['wall', 'wallEdit', 'door'], band: 4 },
  { id: 'lights', label: 'Lights & filters', hint: 'Light sources, night, mist and other filters', tools: ['light', 'filterMask'], band: 4 },
];

/** The categories with their tools filtered by `shown` (the map's mode), empty ones dropped, plus an
 * 'other' category for any shown tool no category lists and `RAIL_HIDDEN_TOOLS` does not excuse.
 * `mode` additionally drops the tools that mode keeps off the rail (D7). */
export function visibleCategories(shown: (toolId: string) => boolean, order: readonly string[] = TOOL_ORDER, mode: 'atlas' | 'battlemap' = 'atlas'): ToolCategory[] {
  const listed = new Set(TOOL_CATEGORIES.flatMap((c) => c.tools));
  const onRail = (id: string) => shown(id) && !HIDDEN_BY_MODE[mode].has(id);
  const out = TOOL_CATEGORIES.map((c) => ({ ...c, tools: c.tools.filter(onRail) })).filter((c) => c.tools.length);
  const rest = order.filter((id) => !listed.has(id) && !RAIL_HIDDEN_TOOLS.has(id) && onRail(id));
  if (rest.length) out.push({ id: 'other', label: 'More tools', hint: 'Other tools', tools: rest, band: 4 });
  return out;
}

/** The categories an editor shows: its registered tools that fit the map's mode. */
export function categoriesFor(editor: Editor): ToolCategory[] {
  const mode = editor.doc.mode;
  return visibleCategories(
    (id) => {
      const t = editor.tools.get(id);
      return !!t && (!t.modes || t.modes.includes(mode));
    },
    TOOL_ORDER,
    mode,
  );
}

export function categoryOf(toolId: string, cats: readonly ToolCategory[]): ToolCategory | undefined {
  return cats.find((c) => c.tools.includes(toolId));
}

/** The last tool picked in each category, per editor (UI state): clicking a category goes back to it. */
const lastUsed = new WeakMap<object, Map<string, string>>();

export function rememberTool(editor: object, categoryId: string, toolId: string): void {
  let m = lastUsed.get(editor);
  if (!m) lastUsed.set(editor, (m = new Map()));
  m.set(categoryId, toolId);
}

export function lastToolIn(editor: object, cat: ToolCategory): string {
  const t = lastUsed.get(editor)?.get(cat.id);
  return t && cat.tools.includes(t) ? t : cat.tools[0];
}
