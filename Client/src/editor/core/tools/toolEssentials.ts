/** Plan/11 UI2 §3.4 principle 4 ("essentials first"): the 3-6 controls a DM touches most for each
 * tool. Everything else that tool offers sits behind ONE remembered "More ▸" disclosure
 * (components/editor/ToolFields.tsx), so a tool shows at most six controls at rest.
 *
 * Pure data, so the rule is testable without a browser (toolEssentials.test.ts): every tool in
 * TOOL_ORDER has an entry, no entry is longer than six, and no id repeats inside one.
 *
 * The ids are the `<ToolField id="…">` names used by the options components - they are a contract
 * between this file and those components, not anything the document or the server sees. A tool
 * with an empty list has no options at all (pan, zoom, the eyedropper). */

export const MAX_ESSENTIALS = 6;

/** toolId -> the ids of its essential controls, in the order they should read. */
export const TOOL_ESSENTIALS: Readonly<Record<string, readonly string[]>> = {
  // Navigation and selection
  pan: [],
  zoom: [],
  select: ['mode', 'allLayers', 'guides'],

  // Phase 1 legacy R8 brush / eraser (hidden from the atlas rail by D7, still reachable by key)
  brush: ['size', 'hardness', 'strength'],
  eraser: ['size', 'hardness', 'strength'],

  // Phase 2 land
  landBrush: ['size', 'strength', 'roughness', 'tip'],
  landEraser: ['size', 'strength', 'roughness', 'tip'],
  raiseCoast: ['size', 'strength'],
  lowerCoast: ['size', 'strength'],
  lasso: ['actions'],

  // AU5 elevation (D8 b keeps the display controls in the tool, under More)
  elevationRaise: ['size', 'strength', 'generate', 'contours'],
  elevationLower: ['size', 'strength', 'generate', 'contours'],

  // Phase 3 freshwater, lakes and rivers
  freshwaterBrush: ['size', 'strength'],
  freshwaterEraser: ['size', 'strength'],
  lake: ['size', 'roughness', 'detail'],
  // §6 lists "Taper", which rivers have never had; Roughness is the one a DM reaches for instead.
  river: ['downhill', 'width', 'meander', 'roughness', 'commit'],

  // Phase 3 paint ('strength' is the slider the colour tools label "Opacity")
  textureBrush: ['materials', 'size', 'opacity', 'flow'],
  textureEraser: ['materials', 'size', 'opacity', 'flow'],
  colourBrush: ['colour', 'tip', 'size', 'strength'],
  colourEraser: ['colour', 'tip', 'size', 'strength'],
  colourFill: ['mode', 'colour', 'tolerance'],
  eyedropper: [],

  // Phase 4 symbols ('clip' is "Only on", 'avoid' is "Keep clear of", 'clickFill' is the region)
  stamp: ['assets', 'scale', 'rotation', 'shuffle'],
  scatter: ['assets', 'scale', 'density', 'spacing', 'clip'],
  areaFill: ['assets', 'clickFill', 'density', 'avoid'],
  objectEraser: ['size'],

  // Phase 5 paths, shapes and regions
  path: ['style', 'colour', 'width', 'roughness'],
  pathEdit: ['actions'],
  shape: ['kind', 'fill', 'border'],
  territory: ['name', 'colour', 'borderStyle', 'faction'],

  // Phase 6 labels and cartography
  label: ['preset', 'text', 'font', 'size', 'colour', 'curve'],
  box: ['texture', 'tint'],
  // §6 says "Mode + that mode's top 4"; `frame` takes the place of its "place" button, which the
  // tool has never had - you place by clicking the map.
  // Plan 12 S10 R12: `travelDays` = the scale bar's "Travel days" switch + pace.
  cartography: ['mode', 'style', 'size', 'colour', 'frame', 'travelDays'],
  // §6's "Show intervals" switch does not exist; the panel's one toggle is "Measure area".
  measure: ['intervals', 'interval', 'clear'],
  trace: ['image', 'opacity', 'lock'],

  // Phase 8 pins and the unexplored blackout
  pin: ['group', 'link', 'glyph', 'gmOnly'],
  // Plan 12 S10 R8: `revealBy` (Brush | Path | Territory | Cell); `size` shows in Brush / Cell,
  // `pathWidth` only in Path, so at most five render at once.
  unexploredReveal: ['revealBy', 'size', 'pathWidth', 'playersSee', 'preview'],
  unexploredHide: ['revealBy', 'size', 'pathWidth', 'playersSee', 'preview'],

  // Phase 7 battlemaps. `blocksSight` is the path / shape panels' switch, not the wall tool's -
  // a wall always blocks sight - and `kind` is the door's "Starts open".
  wall: ['snap', 'blocksSight', 'autoWalls'],
  wallEdit: ['snap', 'actions'],
  door: ['snap', 'kind', 'secret'],
  light: ['preset', 'bright', 'dim', 'colour', 'flicker'],
  filterMask: ['size', 'strength'],
};

/** The essential control ids for a tool. An unknown tool shows everything (nothing is hidden by
 * a missing entry - the unit test is what keeps the table complete). */
export function essentialsFor(toolId: string): readonly string[] | null {
  return TOOL_ESSENTIALS[toolId] ?? null;
}
