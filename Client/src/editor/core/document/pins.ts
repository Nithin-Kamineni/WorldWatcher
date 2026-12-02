/** Atlas pins (Phase 8, Plan/05 §5.2, Plan/03 §9).
 *
 * `doc.pins` is the `pins` VectorCollection: an UNORDERED set keyed by id, edited only through
 * `Editor.writeVector` deltas (journal `{t:'vector'}`, one-step drags, Esc, layer delete) - the
 * same machinery as paths, territories, labels and overlays.
 *
 * **Pin groups ARE `pins` layers** (decided 2026-11-29: groups per map). A layer already has
 * `visible` (the toggle), `gmOnly` (Q4: a GM-only group) and `params` (the group's colour and
 * glyph), it already lists in the layers panel, and deleting it already takes its items. A new
 * detail map copies its parent's pin layers.
 *
 * A pin stores a LINK, never text (reference, never duplicate): `{ type, id }` into an article,
 * NPC, faction, quest, map, note or another map project. The name shown is the entity's live
 * name (core/atlas/links.ts); a deleted entity leaves a "missing link" pin the editor flags.
 *
 * Pure; `pins.test.ts`. */
import type { Layer } from './types';

export const PIN_ENTITY_TYPES = ['article', 'npc', 'faction', 'quest', 'map', 'note', 'project'] as const;
export type PinEntityType = (typeof PIN_ENTITY_TYPES)[number];

export const PIN_ENTITY_LABEL: Record<PinEntityType, string> = {
  article: 'Article',
  npc: 'NPC',
  faction: 'Faction',
  quest: 'Quest',
  map: 'Battle map',
  note: 'Note',
  project: 'Detail map',
};

export interface PinLink {
  type: PinEntityType;
  /** The entity's uuid (a map project's id for `project`). */
  id: string;
}

/** Glyphs a pin can carry (drawn by the viewer's and the editor's pin renderers). The default
 * glyph follows the link type (`defaultPinGlyph`); a group can set its own; a pin can override. */
export const PIN_GLYPHS = [
  'pin',
  'city',
  'town',
  'castle',
  'dungeon',
  'cave',
  'ruins',
  'temple',
  'tower',
  'port',
  'camp',
  'battle',
  'skull',
  'treasure',
  'star',
  'person',
  'shield',
  'scroll',
  'map',
  'note',
] as const;
export type PinGlyph = (typeof PIN_GLYPHS)[number];

export function defaultPinGlyph(type: PinEntityType | undefined): PinGlyph {
  switch (type) {
    case 'npc':
      return 'person';
    case 'faction':
      return 'shield';
    case 'quest':
      return 'scroll';
    case 'map':
    case 'project':
      return 'map';
    case 'note':
      return 'note';
    case 'article':
    default:
      return 'pin';
  }
}

export interface PinItem {
  id: string;
  /** A `pins` layer = the pin's group. */
  layer: string;
  /** Image px (the pin's tip). */
  x: number;
  y: number;
  /** What the pin points at. Omitted = an unlinked pin (allowed while placing; flagged). */
  link?: PinLink;
  /** Overrides the group's / the link type's glyph. */
  glyph?: PinGlyph;
  /** Q4: hidden from players. Default false (pins are player-visible by default). */
  gmOnly?: boolean;
  /** Order inside the layer; ties break on id. Default 0. */
  z?: number;
  /** Plan 12 S6: landmark importance, 1 legendary (world) .. 5 street level (city). A pins layer's
   * `params.showFromTier` hides the pins finer than it (`pinShownAtTier`). Omitted = always shown. */
  tier?: PinTier;
}

export type PinTier = 1 | 2 | 3 | 4 | 5;

/** Plan 12 S6: a pins layer's `params.showFromTier` (1..5), or null = every pin shows. */
export function layerShowFromTier(layer: Pick<Layer, 'params'> | undefined): number | null {
  const v = layer?.params?.showFromTier;
  return typeof v === 'number' && Number.isFinite(v) && v >= 1 ? v : null;
}

/** Plan 12 S6 (density slider): does this pin show under its group's `showFromTier`? A pin with no
 * tier always shows; one with a tier shows when tier <= showFromTier. A view choice, never a
 * visibility rule - the player filter ignores it. */
export function pinShownAtTier(pin: Pick<PinItem, 'tier'>, layer: Pick<Layer, 'params'> | undefined): boolean {
  if (pin.tier === undefined) return true;
  const max = layerShowFromTier(layer);
  return max === null || pin.tier <= max;
}

/** A pin group's look, kept in its layer's `params`. */
export interface PinGroupStyle {
  colour: string;
  glyph: PinGlyph;
}

export const DEFAULT_PIN_COLOUR = '#b23a2a';

export function pinGroupStyle(layer: Pick<Layer, 'params'> | undefined): PinGroupStyle {
  const p = layer?.params ?? {};
  const colour = typeof p.colour === 'string' && HEX.test(p.colour) ? p.colour : DEFAULT_PIN_COLOUR;
  const glyph = (PIN_GLYPHS as readonly string[]).includes(p.glyph as string) ? (p.glyph as PinGlyph) : 'pin';
  return { colour, glyph };
}

/** The groups a new atlas map's "Add pin group" menu offers first (WD/WA convention). */
export const SUGGESTED_PIN_GROUPS: ReadonlyArray<{ name: string; colour: string; glyph: PinGlyph; gmOnly: boolean }> = [
  { name: 'Cities', colour: '#b23a2a', glyph: 'city', gmOnly: false },
  { name: 'Dungeons', colour: '#4a3b6b', glyph: 'dungeon', gmOnly: false },
  { name: 'Quests', colour: '#c08a1e', glyph: 'scroll', gmOnly: false },
  { name: 'GM notes', colour: '#2f5d62', glyph: 'note', gmOnly: true },
];

/** The glyph a pin draws with: its own, else its group's (when not the plain pin), else the
 * link type's. */
export function pinGlyph(pin: PinItem, layer: Pick<Layer, 'params'> | undefined): PinGlyph {
  if (pin.glyph) return pin.glyph;
  const g = pinGroupStyle(layer).glyph;
  return g !== 'pin' ? g : defaultPinGlyph(pin.link?.type);
}

// ------------------------------------------------------------------------------ links

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX = /^#[0-9a-fA-F]{6}$/;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A valid link, or null: a known type and a uuid id (lower-cased). */
export function validatePinLink(raw: unknown): PinLink | null {
  if (!isObj(raw)) return null;
  if (!(PIN_ENTITY_TYPES as readonly string[]).includes(raw.type as string)) return null;
  if (typeof raw.id !== 'string' || !UUID_RE.test(raw.id)) return null;
  return { type: raw.type as PinEntityType, id: raw.id.toLowerCase() };
}

/** `type:id` - the key the link resolver and its caches use. */
export const linkKey = (l: PinLink): string => `${l.type}:${l.id}`;

// ------------------------------------------------------------------------------ normalise

export function normalizePin(raw: unknown): PinItem | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.layer !== 'string') return null;
  if (!finite(raw.x) || !finite(raw.y)) return null;
  const p: PinItem = { id: raw.id, layer: raw.layer, x: raw.x, y: raw.y };
  // An invalid link is dropped (the pin stays, unlinked - flagged, never silently deleted).
  const link = validatePinLink(raw.link);
  if (link) p.link = link;
  if ((PIN_GLYPHS as readonly string[]).includes(raw.glyph as string)) p.glyph = raw.glyph as PinGlyph;
  if (raw.gmOnly === true) p.gmOnly = true;
  if (finite(raw.z) && raw.z !== 0) p.z = raw.z;
  if (raw.tier === 1 || raw.tier === 2 || raw.tier === 3 || raw.tier === 4 || raw.tier === 5) p.tier = raw.tier;
  return p;
}

/** A stored collection: invalid entries dropped, duplicate ids keep the first. */
export function normalizePins(raw: unknown): PinItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: PinItem[] = [];
  for (const r of raw) {
    const it = normalizePin(r);
    if (!it || seen.has(it.id)) continue;
    seen.add(it.id);
    out.push(it);
  }
  return out;
}

/** Bounds of a pin in image px: just its tip. Pins draw at a fixed SCREEN size, so hit tests
 * add the marker's size (converted at the current zoom) as tolerance (`PIN_HIT_SCREEN_PX`). */
export function pinBounds(p: PinItem): { minX: number; minY: number; maxX: number; maxY: number } {
  return { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y };
}

/** Marker size on screen (px at UI scale 1): the teardrop is drawn above its tip. */
export const PIN_MARKER_SCREEN_PX = 30;
/** How far (screen px) from the tip a click still hits a pin - the marker sits above the tip. */
export const PIN_HIT_SCREEN_PX = 18;

/** Distance from (x, y) to a pin's marker in image px, or null beyond `tol` (image px). The
 * marker body is centred `0.6 * size` above the tip, so both the tip and the head hit. */
export function pinHitDistance(p: PinItem, x: number, y: number, tol: number): number | null {
  const dTip = Math.hypot(x - p.x, y - p.y);
  const dHead = Math.hypot(x - p.x, y - (p.y - tol * 1.2));
  const d = Math.min(dTip, dHead);
  return d <= tol ? d : null;
}
