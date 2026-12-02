/** What a command writes (Plan 12 S1, checklist NM2): the map chat's scope guard.
 *
 * Every automation command the map chat may plan with declares `writes` - a list from this small
 * fixed set - in its registration (`AutomationCommand.writes`, optionally refined per call by
 * `writesFor(args)`). The plan card shows it ("Will change: territories (new layer)"), a step that
 * writes something the DM did not ask for starts unticked, and Protect land refuses `land` /
 * `elevation` outright (editor/core/chat/planScope.ts).
 *
 * Read-only commands write `[]`. `layers` means "adds or changes a layer" - most add-commands make
 * their layer on first use, so they carry it beside their real scope.
 *
 * Pure: no React, no DOM. */
import type { LayerKind } from '../document/types';

export const WRITE_SCOPES = [
  'land',
  'elevation',
  'water',
  'ground',
  'symbols',
  'paths',
  'territories',
  'labels',
  'cartography',
  'pins',
  'unexplored',
  'look',
  'layers',
  'canvas',
  'tags',
] as const;

export type WriteScope = (typeof WRITE_SCOPES)[number];

/** People-facing names, lower case (they go mid-sentence: "Will change: land, rivers & lakes"). */
export const WRITE_SCOPE_LABELS: Record<WriteScope, string> = {
  land: 'land',
  elevation: 'elevation',
  water: 'rivers & lakes',
  ground: 'ground paint',
  symbols: 'stamps',
  paths: 'paths',
  territories: 'territories',
  labels: 'labels',
  cartography: 'cartography',
  pins: 'pins',
  unexplored: 'unexplored',
  look: 'look',
  layers: 'layers',
  canvas: 'canvas size',
  tags: 'map tags',
};

export const isWriteScope = (v: unknown): v is WriteScope => typeof v === 'string' && (WRITE_SCOPES as readonly string[]).includes(v);

/** The layer kinds a scope's content lives on - what "every layer of it is locked" checks. A scope
 * with none (look, canvas, tags, layers) is never protected by a lock. */
export const SCOPE_LAYER_KINDS: Partial<Record<WriteScope, readonly LayerKind[]>> = {
  land: ['land'],
  elevation: ['elevation'],
  water: ['freshwater'],
  ground: ['colourPaint', 'texturePaint'],
  symbols: ['stamps'],
  paths: ['paths'],
  territories: ['regions'],
  labels: ['labels'],
  cartography: ['overlays'],
  pins: ['pins'],
  unexplored: ['unexplored'],
};

/** The scope a layer of this kind holds (`layer.add` by kind). */
export function scopeOfLayerKind(kind: string): WriteScope | null {
  for (const s of WRITE_SCOPES) if (SCOPE_LAYER_KINDS[s]?.includes(kind as LayerKind)) return s;
  return null;
}

/** "land", "land and elevation", "land, rivers & lakes and stamps". */
export function scopeListText(scopes: readonly WriteScope[]): string {
  const names = scopes.map((s) => WRITE_SCOPE_LABELS[s]);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
