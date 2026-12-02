/** The map chat's command vocabulary (Plan/11 §5.10b, §5.11, UI9): the ~45 generation commands
 * Claude may put in a plan, and the read-only queries `editor_query` may run.
 *
 * Not the whole registry (~250 commands): the text is sent with every `send` and goes into the
 * system prompt of a NEW Claude session only, so it is kept small (< 14k chars since Plan 12 S6, pinned by the
 * test). Everything here must exist in `createAutomationRegistry()` - the test checks that too.
 *
 * BARRIERS: a barrier command (registry `barrier: true`) closes the undo step it would join, so
 * it can never be inside a plan step's group. The vocabulary admits exactly the ones in
 * `VOCABULARY_BARRIERS` (today `canvas.makeGlobeReady`), and the text tells Claude to put each in
 * a step of its own, first. `snapshot.create` is not in it: the chat takes its own safety
 * snapshot before any plan of more than 5 steps (planPreview.ts). `project.publish` is never in a
 * plan - it is a button after "Applied".
 *
 * Pure: no React, no DOM. */
import type { JsonSchema } from '../automation/schema';

/** What a plan may run, in roughly the order a map is built. */
export const CHAT_VOCABULARY: readonly string[] = [
  // look
  'theme.set',
  'look.set',
  'look.reset',
  // land
  'landmass.generate',
  'land.fromImage',
  'land.paint',
  'land.erase',
  'coast.raise',
  'coast.lower',
  'canvas.makeGlobeReady',
  // relief and water
  'elevation.generate',
  'elevation.fromImage',
  'elevation.display',
  'lake.add',
  'river.add',
  'freshwater.paint',
  // ground
  'colour.addLayer',
  'colour.fromImage',
  'colour.fill',
  'colour.paint',
  'layer.add',
  'splat.setLayerMaterials',
  'splat.paint',
  // symbols
  'asset.pick',
  'objects.layer.add',
  'scatter.fill',
  'stamp.place',
  'prop.place',
  // people and kingdoms (Plan 12 S6: generators, never hand-drawn)
  'people.generate',
  'kingdoms.generate',
  'settlements.generate',
  'roads.generate',
  'landmarks.generate',
  'cultures.generate',
  // economy, faiths, monsters (Plan 12 S7)
  'trade.generate',
  'religions.generate',
  'lairs.generate',
  'ruins.generate',
  // magic (Plan 12 S8)
  'magic.generate',
  // paths and regions
  'path.add',
  'territory.add',
  'territory.linkFaction',
  // labels and cartography
  'label.add',
  'label.fitToPath',
  'compass.add',
  'windrose.add',
  'scaleBar.add',
  'frame.set',
  'box.add',
  'grid.set',
  // pins
  'pinGroup.add',
  'pin.add',
  // unexplored
  'unexplored.hideAll',
  'unexplored.reveal',
  'unexplored.setStyle',
  // tags and view
  'project.setMapTags',
  'project.setArtStyle',
  'camera.fit',
];

/** Barrier commands the vocabulary admits - each must be a plan step of its own (see the header). */
export const VOCABULARY_BARRIERS: readonly string[] = ['canvas.makeGlobeReady'];

/** What `editor_query` may run (the backend relays it to the editor): commands that write
 * NOTHING - no document change, no undo step, no view state. Anything else is refused. */
export const READ_ONLY_QUERIES: readonly string[] = [
  'world.describe',
  'people.info',
  'magic.info',
  'town.info',
  'heraldry.get',
  'doc.query',
  'view.screenshot',
  'select.get',
  'label.list',
  'label.presets',
  'territory.list',
  'path.list',
  'path.styles',
  'shape.list',
  'pin.list',
  'objects.list',
  'overlay.list',
  'overlay.styles',
  'trace.list',
  'river.list',
  'river.preview',
  'landmass.preview',
  'scatter.preview',
  'freshwater.get',
  'unexplored.get',
  'asset.search',
  'asset.suggest',
  'asset.styles',
  'material.list',
  'splat.getLayer',
  'palette.get',
  'prop.list',
  'theme.list',
  'theme.saved',
  'font.list',
  'grid.get',
  'grid.cellAt',
  'name.tables',
  'measure.distance',
  'measure.area',
  'globe.state',
];

export const isReadOnlyQuery = (name: string): boolean => READ_ONLY_QUERIES.includes(name);

/** Hand-written hints where the registry's description is too long or misses the point for a
 * planner. Replaces the description in the text. */
const NOTES: Record<string, string> = {
  'look.set': 'Override theme look keys (e.g. waterColour, landColour, coastStyle, depthBands 0..1); see theme.list.',
  'land.fromImage': 'Land mask from an image URL (white = land), e.g. what sketch_to_land returns. replace / add / subtract.',
  'elevation.fromImage': "Grey height map from an image URL (white = high), e.g. a script's output. replace / add / subtract.",
  'colour.fromImage': "RGB(A) picture from an image URL onto a colour layer (made if missing), e.g. a script's biome map. over / replace, alpha.",
  'canvas.makeGlobeReady': 'BARRIER: pads the map to 2:1 and makes it a globe. Put it ALONE in the FIRST step.',
  'asset.pick': 'Choose the stamps (ids from asset_search / asset.search) that stamp.place and scatter.fill use next.',
  'scatter.fill': 'Fill a region with the picked stamps (forests, mountains) at a density. region land / polygon / selection.',
  'colour.fill': 'Fill a colour layer over land / water / a polygon region.',
  'camera.fit': 'Frame the whole map. Good last step.',
  'path.add': 'Draw a road / border path. points is FLAT: [x0, y0, x1, y1, ...] image px.',
  'people.generate': 'Settle everything at once: settlements, roads, sea lanes, castles, kingdoms + provinces, cultures, landmarks, names.',
  'kingdoms.generate': 'Kingdoms + provinces on natural borders (ridges, rivers), with names and factions. Never touches land.',
  'settlements.generate': 'Cities, towns and villages where geography favours them, with names. area = polygon or selection.',
  'roads.generate': 'Roads between settlements (+ sea lanes; strongholds:true for castles at chokepoints).',
  'landmarks.generate': 'Landmarks by reason (lairs, mines, ruins, groves...) with tiers; GM-only pins.',
  'cultures.generate': 'Cultures / languages spreading from homelands (GM-only layer); they name places.',
  'trade.generate': 'Exports, imports and trade routes along roads and sea lanes.',
  'religions.generate': 'Religions from holy sites, with heresies; every town gets a faith (hidden layer).',
  'lairs.generate': 'Monster lairs by terrain, with hunting ranges (GM-only).',
  'ruins.generate': 'Ruins of failed towns, each with why and when.',
  'magic.generate': 'Ley lines on faults, nexuses, wild/dead/planar zones, floating islands. Only if magic is asked for.',
  'project.setMapTags': 'Tag what the map is (e.g. "env:coast", "env:mountain"); drives asset.suggest.',
};

const DESC_MAX = 94;
const SIG_MAX = 220;
const ENUM_MAX = 6;

function typeSig(s: JsonSchema, depth: number): string {
  if (s.enum && s.enum.length) {
    const vals = s.enum.map((v) => (typeof v === 'string' ? `'${v}'` : String(v)));
    return vals.length > ENUM_MAX ? `${vals.slice(0, ENUM_MAX - 1).join('|')}|…` : vals.join('|');
  }
  const types = !s.type ? [] : Array.isArray(s.type) ? s.type : [s.type];
  const t = types.filter((x) => x !== 'null')[0];
  const range = s.minimum !== undefined && s.maximum !== undefined && s.maximum - s.minimum <= 100000 ? `(${s.minimum}..${s.maximum})` : '';
  switch (t) {
    case 'integer':
      return `int${range}`;
    case 'number':
      return `num${range}`;
    case 'string':
      return 'str';
    case 'boolean':
      return 'bool';
    case 'array':
      return `[${s.items ? typeSig(s.items, depth + 1) : 'any'}]`;
    case 'object':
      return depth >= 2 || !s.properties ? '{…}' : objSig(s, depth + 1);
    default:
      return 'any';
  }
}

function objSig(s: JsonSchema, depth: number): string {
  const req = new Set(s.required ?? []);
  const parts = Object.entries(s.properties ?? {}).map(([k, p]) => `${k}${req.has(k) ? '' : '?'}:${typeSig(p, depth)}`);
  return `{${parts.join(', ')}}`;
}

/** `{seed?:int(0..4294967295), pattern?:'continent'|'archipelago'|…}`, cut at SIG_MAX on a comma. */
export function compactSignature(args: JsonSchema): string {
  const full = objSig(args, 0);
  if (full.length <= SIG_MAX) return full;
  const cut = full.lastIndexOf(', ', SIG_MAX - 3);
  return `${full.slice(0, cut > 0 ? cut : SIG_MAX - 3)}, …}`;
}

/** The first sentence of a description, at most DESC_MAX chars. */
export function shortDescription(description: string): string {
  const one = description.replace(/\s+/g, ' ').trim();
  const m = /^(.+?[.!?])(\s|$)/.exec(one);
  const first = m ? m[1] : one;
  return first.length <= DESC_MAX ? first : `${first.slice(0, DESC_MAX - 1).trimEnd()}…`;
}

/** Anything with `schema()` - the registry, or a test double. */
export interface VocabularySource {
  schema(): Array<{ name: string; description: string; args: JsonSchema; barrier: boolean; writes?: readonly string[] }>;
}

const HEADER = [
  'MAP CHAT VOCABULARY. A plan (propose_plan) is steps; each step is a label the DM reads plus commands {name, args} from this list only.',
  'Each step is its own undo step while previewing; the DM can untick, edit or re-roll any, so keep steps small and independent.',
  'Coordinates are image px (0,0 = top-left of the canvas). Give an explicit seed to anything random so a replay is identical.',
  'Commands marked BARRIER must be alone in their own step, first in the plan.',
  'Start with editor_query world.describe (landmasses L1...). Change only what was asked; other steps start unticked.',
  'Never hand-draw what a generator command can make: kingdoms.generate, settlements.generate, roads.generate, landmarks.generate, cultures.generate, trade.generate, religions.generate, lairs.generate, ruins.generate, magic.generate (not territory.add / pin.add for those).',
].join('\n');

/** The scopes the plan text names per command: the ones Protect land guards (planScope.ts). */
const NAMED_WRITES = ['land', 'elevation'] as const;

/** The vocabulary as compact text for the system prompt: `name {args}` + a one-line description,
 * then the read-only query names. Commands missing from `registry` are skipped. */
export function vocabularyText(registry: VocabularySource): string {
  const byName = new Map(registry.schema().map((c) => [c.name, c]));
  const lines: string[] = [HEADER, '', 'COMMANDS:'];
  for (const name of CHAT_VOCABULARY) {
    const c = byName.get(name);
    if (!c) continue;
    const desc = NOTES[name] ?? shortDescription(c.description);
    lines.push(`${name} ${compactSignature(c.args)}${c.barrier ? ' BARRIER' : ''}`);
    lines.push(`  ${desc}`);
  }
  const guarded = CHAT_VOCABULARY.filter((n) => NAMED_WRITES.some((w) => byName.get(n)?.writes?.includes(w)));
  if (guarded.length) lines.push(`LAND/ELEVATION (only if asked; Protect land refuses): ${guarded.join(', ')}.`);
  lines.push('', `READ-ONLY (editor_query only, never in a plan): ${READ_ONLY_QUERIES.filter((n) => byName.has(n)).join(', ')}.`);
  return lines.join('\n');
}
