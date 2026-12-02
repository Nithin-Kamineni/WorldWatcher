/** Which editor actions have a remappable key, and their defaults (Plan/06 §2). Built from the
 * editor's registered tools (Tool.hotkey / hotkeyByMode, so a tool's declared key IS its default)
 * plus the page-level actions (save, export, zoom, panels, ...). Pure: no React. */
import type { Tool, ToolGroupId } from '../tools/types';
import { toolHotkey } from '../tools/types';
import { KEY_MODES, effectiveKey, type BindingDef, type KeyMode, type KeymapOverrides } from './keymap';

type ToolLike = Pick<Tool, 'id' | 'label' | 'hint' | 'hotkey' | 'hotkeyByMode' | 'modes' | 'group'>;

/** B / E pick the brush that fits the active layer (terrainTools.brushForKey): one binding each,
 * not one per brush - so the brushes it chooses between have no key of their own by default. */
export const SMART_BRUSH_ID = 'brush.smart';
export const SMART_ERASER_ID = 'eraser.smart';
export const SMART_BRUSH_TOOLS = new Set(['brush', 'landBrush', 'textureBrush']);
export const SMART_ERASER_TOOLS = new Set(['eraser', 'landEraser', 'textureEraser', 'objectEraser']);

export const toolBindingId = (toolId: string) => `tool.${toolId}`;

const GROUP_TITLE: Record<ToolGroupId, string> = {
  navigate: 'Navigate',
  land: 'Land & water',
  paint: 'Paint',
  objects: 'Objects',
  paths: 'Paths & shapes',
  regions: 'Regions',
  text: 'Text',
  overlay: 'Overlay',
  battle: 'Battle',
  atlas: 'Atlas',
};

const BOTH: readonly KeyMode[] = KEY_MODES;
const both = (key: string) => ({ atlas: key, battlemap: key });

/** Page-level actions (EditorPage runs them; editorActions.ts). Order = the `?` sheet's order. */
export const ACTION_BINDINGS: readonly BindingDef[] = [
  { id: 'edit.undo', label: 'Undo', group: 'Edit', defaults: both('Ctrl+Z'), modes: BOTH },
  { id: 'edit.redo', label: 'Redo', group: 'Edit', defaults: both('Ctrl+Shift+Z'), modes: BOTH },
  { id: 'edit.redoAlt', label: 'Redo (second key)', group: 'Edit', defaults: both('Ctrl+Y'), modes: BOTH },
  // Plan/11 D9: the one new default key of the redesign. The popover is steps AND snapshots, so
  // "Snapshots" is what it is reached for - the Map menu names it that too.
  { id: 'history.open', label: 'Snapshots and history', hint: 'The named steps you can go back to, and your snapshots.', group: 'Edit', defaults: both('Ctrl+Alt+S'), modes: BOTH },
  { id: 'project.save', label: 'Save now', hint: 'Saving is automatic; this saves right away.', group: 'File', defaults: both('Ctrl+S'), modes: BOTH },
  { id: 'project.export', label: 'Export PNG', hint: 'Render the whole map at full size.', group: 'File', defaults: both('Ctrl+E'), modes: BOTH },
  { id: 'project.publish', label: 'Publish to the Atlas', hint: 'GM and player renders for the Atlas page.', group: 'File', defaults: { atlas: 'Ctrl+Shift+E' }, modes: ['atlas'] },
  { id: 'landmass.wizard', label: 'Landmass wizard', hint: 'Generate a continent, islands or a pangaea from a seed.', group: 'Land & water', defaults: { atlas: 'Ctrl+G' }, modes: ['atlas'] },
  { id: 'view.fit', label: 'Zoom to fit', group: 'View', defaults: both('Ctrl+0'), modes: BOTH },
  { id: 'view.actual', label: 'Zoom 100%', group: 'View', defaults: both('Ctrl+1'), modes: BOTH },
  { id: 'view.zoomIn', label: 'Zoom in', group: 'View', defaults: both('Ctrl+='), modes: BOTH },
  { id: 'view.zoomOut', label: 'Zoom out', group: 'View', defaults: both('Ctrl+-'), modes: BOTH },
  { id: 'view.panels', label: 'Hide / show panels', group: 'View', defaults: both('Tab'), modes: BOTH },
  { id: 'grid.toggle', label: 'Grid on / off', group: 'View', defaults: both('#'), modes: BOTH },
  { id: 'view.globe', label: 'Flat / Globe view', hint: 'Globe maps (2:1): the map wrapped on a sphere - drag rotates, wheel zooms, Home resets.', group: 'View', defaults: { atlas: 'Alt+G' }, modes: ['atlas'] },
  { id: 'view.nextMapView', label: 'Next map view', hint: 'Physical → Political → Climate → Biomes → Winds & currents → Magic (maps with a generated world or magic).', group: 'View', defaults: { atlas: 'Alt+V' }, modes: ['atlas'] },
  { id: 'view.lighting', label: 'Preview lighting', hint: 'Lights and night filters drawn live (view only).', group: 'View', defaults: {}, modes: ['battlemap'] },
  // Plan/11 UI8 (§3.7, §5.2): the map chat. Ctrl+J opens / closes it in its current layout;
  // chat.layout is the palette's "Map chat: next layout" (a page action, so it can take a key).
  { id: 'chat.toggle', label: 'Map chat', hint: 'Open or close the map chat (preview) in its current layout.', group: 'View', defaults: both('Ctrl+J'), modes: BOTH },
  { id: 'chat.layout', label: 'Map chat: next layout', hint: 'In the panel → beside the map → full screen.', group: 'View', defaults: {}, modes: BOTH },
  { id: 'assets.toggle', label: 'Asset browser', hint: 'Search stamps, packs and favourites.', group: 'Objects', defaults: both('A'), modes: BOTH },
  { id: 'help.shortcuts', label: 'Keyboard shortcuts', hint: 'This sheet - change any key here.', group: 'Help', defaults: both('?'), modes: BOTH },
  { id: 'help.tour', label: 'Editor tour', hint: 'A short walk through the editor.', group: 'Help', defaults: {}, modes: BOTH },
];

/** Every binding for these tools, smart brush keys first, then tools (rail order as given), then
 * the page actions, then the keys assigned to palette commands (`cmd.*`, UI6). */
export function editorBindings(tools: Iterable<ToolLike>, commandKeys: CommandKeys = {}): BindingDef[] {
  const list = [...tools];
  const toolDefs: BindingDef[] = [];
  const smartModes = (ids: Set<string>): KeyMode[] => KEY_MODES.filter((m) => list.some((t) => ids.has(t.id) && (!t.modes || t.modes.includes(m))));
  const bm = smartModes(SMART_BRUSH_TOOLS);
  const em = smartModes(SMART_ERASER_TOOLS);
  if (bm.length)
    toolDefs.push({ id: SMART_BRUSH_ID, label: 'Brush', hint: 'The brush that fits the active layer: land, texture, colour or mask.', group: 'Tools', defaults: Object.fromEntries(bm.map((m) => [m, 'B'])), modes: bm });
  if (em.length)
    toolDefs.push({ id: SMART_ERASER_ID, label: 'Eraser', hint: 'The eraser that fits the active layer (on a stamps layer: the object eraser).', group: 'Tools', defaults: Object.fromEntries(em.map((m) => [m, 'E'])), modes: em });
  for (const t of list) {
    const modes = KEY_MODES.filter((m) => !t.modes || t.modes.includes(m));
    if (!modes.length) continue;
    const smart = SMART_BRUSH_TOOLS.has(t.id) || SMART_ERASER_TOOLS.has(t.id);
    const defaults: Partial<Record<KeyMode, string>> = {};
    if (!smart) for (const m of modes) defaults[m] = toolHotkey(t, m);
    toolDefs.push({ id: toolBindingId(t.id), label: t.label, hint: t.hint, group: GROUP_TITLE[t.group] ?? 'Tools', defaults, modes });
  }
  return [...toolDefs, ...ACTION_BINDINGS, ...commandBindingDefs(commandKeys)];
}

/** The key shown for a tool (tooltips, status bar, palette): its own binding, else - for a brush
 * B / E choose between - the smart key. '' = none. */
export function toolKey(defs: readonly BindingDef[], overrides: KeymapOverrides, toolId: string, mode: KeyMode): string {
  const own = defs.find((d) => d.id === toolBindingId(toolId));
  const k = own ? effectiveKey(own, overrides, mode) : '';
  if (k) return k;
  const smartId = SMART_BRUSH_TOOLS.has(toolId) ? SMART_BRUSH_ID : SMART_ERASER_TOOLS.has(toolId) ? SMART_ERASER_ID : null;
  const smart = smartId ? defs.find((d) => d.id === smartId) : undefined;
  return smart ? effectiveKey(smart, overrides, mode) : '';
}

/** The command palette's key. Fixed (the whole app answers it, not just the editor), so it is a
 * constant rather than a binding - but still ONE constant, so the status bar's button and the `?`
 * sheet can never disagree about it (Plan/11 T6). */
export const PALETTE_KEY = 'Ctrl+K';

/** The keys that are not remappable, for the `?` sheet. */
export const FIXED_KEYS: ReadonlyArray<{ keys: string; label: string }> = [
  { keys: 'Space + drag · middle / right drag', label: 'Pan' },
  { keys: 'Wheel', label: 'Zoom to the cursor' },
  { keys: '[  ]', label: 'Brush size' },
  { keys: 'Shift+[  Shift+]', label: 'Brush strength' },
  { keys: 'Enter · Esc · Backspace', label: 'Finish · cancel · remove last point' },
  { keys: 'Del', label: 'Delete the selection' },
  { keys: 'Arrows (Shift 10 px, Ctrl a cell)', label: 'Nudge the selection' },
  { keys: 'Ctrl+A / C / X / V / D', label: 'Select all · copy · cut · paste · duplicate' },
  { keys: 'Alt (held)', label: 'Snapping off / eyedropper while painting' },
  { keys: 'Alt+PageUp / PageDown', label: 'Previous / next floor (battlemaps)' },
  { keys: PALETTE_KEY, label: 'Command palette' },
];

// ------------------------------------------------------------------------------ command keys

/** Plan/11 UI6 (ED9a 2): a key for ANY palette command. The binding id is `cmd.<registry name>`;
 * the arguments it runs with were frozen from the palette's form (picker sentinels kept, so "the
 * selection" stays the selection). Stored beside the keymap (useEditorUiStore.commandKeys). */
export const COMMAND_BINDING_PREFIX = 'cmd.';
export const commandBindingId = (name: string) => `${COMMAND_BINDING_PREFIX}${name}`;
export const isCommandBinding = (id: string) => id.startsWith(COMMAND_BINDING_PREFIX);
export const commandOfBinding = (id: string) => id.slice(COMMAND_BINDING_PREFIX.length);

export interface CommandKey {
  /** Registry command name. */
  name: string;
  /** Frozen arguments (sentinels allowed). */
  args: Record<string, unknown>;
  /** The palette row's title, for the `?` sheet. */
  label: string;
  /** "Layer: the active layer" - what the frozen arguments are. */
  summary?: string;
}

/** binding id (`cmd.<name>`) -> what it runs. */
export type CommandKeys = Record<string, CommandKey>;

export const COMMANDS_GROUP = 'Commands';

/** The `?` sheet / resolver rows for the command keys: no default key (the key lives in the
 * keymap overrides like any remap), both map modes. */
export function commandBindingDefs(keys: CommandKeys): BindingDef[] {
  return Object.entries(keys).map(([id, k]) => ({ id, label: k.label, hint: k.summary || undefined, group: COMMANDS_GROUP, defaults: {}, modes: BOTH }));
}

/** A stored command-keys record as read back: junk dropped (hand-edited / older records must
 * never break the editor). */
export function sanitizeCommandKeys(raw: unknown): CommandKeys {
  const out: CommandKeys = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, rec] of Object.entries(raw as Record<string, unknown>)) {
    if (!isCommandBinding(id) || !rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
    const r = rec as Record<string, unknown>;
    if (typeof r.name !== 'string' || commandBindingId(r.name) !== id) continue;
    const args = r.args && typeof r.args === 'object' && !Array.isArray(r.args) ? (r.args as Record<string, unknown>) : {};
    out[id] = { name: r.name, args, label: typeof r.label === 'string' && r.label ? r.label : r.name, ...(typeof r.summary === 'string' && r.summary ? { summary: r.summary } : {}) };
  }
  return out;
}

/** A command key whose binding has no key any more (reset, unbound, swapped away) is gone: the
 * keymap is the truth for keys, this map only says what a `cmd.*` key runs. */
export function pruneCommandKeys(keys: CommandKeys, overrides: KeymapOverrides): CommandKeys {
  let changed = false;
  const out: CommandKeys = {};
  for (const [id, k] of Object.entries(keys)) {
    const o = overrides[id];
    const bound = !!o && Object.values(o).some((v) => typeof v === 'string' && v !== '');
    if (bound) out[id] = k;
    else changed = true;
  }
  return changed ? out : keys;
}
