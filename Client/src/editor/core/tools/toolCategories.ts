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
}

export const TOOL_CATEGORIES: readonly ToolCategory[] = [
  { id: 'select', label: 'Select', hint: 'Pick, move and edit what is on the map', tools: ['select'] },
  { id: 'view', label: 'Pan & zoom', hint: 'Move around the map', tools: ['pan', 'zoom', 'measure'] },
  { id: 'land', label: 'Land', hint: 'Paint, erase and reshape the landmass', tools: ['landBrush', 'landEraser', 'raiseCoast', 'lowerCoast', 'lasso'] },
  { id: 'relief', label: 'Elevation', hint: 'Hills, mountains, hill shading and contour lines', tools: ['elevationRaise', 'elevationLower'] },
  { id: 'water', label: 'Water', hint: 'Lakes and rivers on the land', tools: ['freshwaterBrush', 'freshwaterEraser', 'lake', 'river'] },
  {
    id: 'paint',
    label: 'Paint',
    hint: 'Ground textures and colour',
    tools: ['textureBrush', 'textureEraser', 'colourBrush', 'colourEraser', 'colourFill', 'eyedropper', 'brush', 'eraser'],
  },
  { id: 'symbols', label: 'Symbols', hint: 'Stamps, scattered forests and fills', tools: ['stamp', 'scatter', 'areaFill', 'objectEraser'] },
  { id: 'paths', label: 'Paths & shapes', hint: 'Roads, borders and shapes', tools: ['path', 'pathEdit', 'shape'] },
  { id: 'regions', label: 'Regions', hint: 'Territories and kingdoms', tools: ['territory'] },
  { id: 'text', label: 'Labels', hint: 'Names, boxes and cartouches', tools: ['label', 'box'] },
  { id: 'overlays', label: 'Cartography', hint: 'Compass, scale bar, frame and trace images', tools: ['cartography', 'trace'] },
  { id: 'pins', label: 'Pins', hint: 'Link places to articles, NPCs and quests', tools: ['pin'] },
  { id: 'unexplored', label: 'Unexplored', hint: 'Hide what the players have not found yet', tools: ['unexploredReveal', 'unexploredHide'] },
  { id: 'walls', label: 'Walls & doors', hint: 'Walls and doors that block sight', tools: ['wall', 'wallEdit', 'door'] },
  { id: 'lights', label: 'Lights & filters', hint: 'Light sources, night, mist and other filters', tools: ['light', 'filterMask'] },
];

/** The categories with their tools filtered by `shown` (the map's mode), empty ones dropped, plus an
 * 'other' category for any shown tool no category lists. */
export function visibleCategories(shown: (toolId: string) => boolean, order: readonly string[] = TOOL_ORDER): ToolCategory[] {
  const listed = new Set(TOOL_CATEGORIES.flatMap((c) => c.tools));
  const out = TOOL_CATEGORIES.map((c) => ({ ...c, tools: c.tools.filter(shown) })).filter((c) => c.tools.length);
  const rest = order.filter((id) => !listed.has(id) && shown(id));
  if (rest.length) out.push({ id: 'other', label: 'More tools', hint: 'Other tools', tools: rest });
  return out;
}

/** The categories an editor shows: its registered tools that fit the map's mode. */
export function categoriesFor(editor: Editor): ToolCategory[] {
  const mode = editor.doc.mode;
  return visibleCategories((id) => {
    const t = editor.tools.get(id);
    return !!t && (!t.modes || t.modes.includes(mode));
  });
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
