/** Plan 12 S8 (RR29, RR30, floating islands): the optional Magic stage's contract. Pure data.
 *
 * The stage reads a coarse grid of the map (<= 512 wide, the people stage's grid plus a FAULT field)
 * and the world's volcanoes / deposits / old battlefields, and returns ley lines, their nexuses,
 * wild / dead / planar zones and floating islands - every one with a reason read off the land, so a
 * DM can say why the tower stands where it does. Image px throughout (the canvas the grid covers). */

/** What a fault cell is: the plate boundary types of tectonics.ts, an old suture inside a continent,
 * or - on a map without a world - a ridge line guessed from the elevation layer. */
export const FAULT_KINDS = ['none', 'collision', 'arc-cont', 'trench', 'arc-ocean', 'rift', 'ridge', 'transform', 'suture', 'ridgeline'] as const;
export type FaultKind = (typeof FAULT_KINDS)[number];

export interface MagicInput {
  w: number;
  h: number;
  canvas: { width: number; height: number };
  /** Globes wrap east-west. */
  wrapX: boolean;
  /** km per canvas px (a nominal Earth on globes), or null. */
  kmPerPx: number | null;
  /** 1 land, 0 sea, 2 lake. */
  land: Uint8Array;
  /** Metres above the sea (0 at sea). */
  elevM: Int16Array;
  /** 0..255 forest cover. */
  forest: Uint8Array;
  /** 0..255: how close the cell is to a fault (255 on it, 0 beyond reach). */
  fault: Uint8Array;
  /** FAULT_KINDS index of the nearest fault. */
  faultKind: Uint8Array;
  /** Image px. */
  volcanoes: Array<{ x: number; y: number; active: boolean }>;
  deposits: Array<{ x: number; y: number; ore: string; richness: number }>;
  /** Old battlefields (the people stage's war ruins), image px. */
  battlefields: Array<{ x: number; y: number; name: string }>;
}

export interface MagicSettings {
  /** uint32 (defaults to the world's seed). */
  seed: number;
  /** 0..1: how many ley lines (0 = none, and then no nexuses either). */
  ley: number;
  /** 0..3 each: how many wild-magic, dead-magic and planar thin places. */
  wild: number;
  dead: number;
  planar: number;
  /** 0..8 floating islands. */
  islands: number;
}

export const NEXUS_KINDS = ['tower', 'temple', 'mithril', 'circle', 'maelstrom'] as const;
export type NexusKind = (typeof NEXUS_KINDS)[number];

export interface Nexus {
  /** Stable within a run: n0, n1, ... (ids in the document are derived from it). */
  ref: string;
  x: number;
  y: number;
  /** Ley lines meeting here. */
  degree: number;
  /** 1..3 */
  power: number;
  kind: NexusKind;
  /** The fault it sits on. */
  fault: FaultKind;
  onLand: boolean;
  name: string;
  /** One line: why it is here. */
  why: string;
}

export interface LeyLine {
  ref: string;
  /** Image px, flat [x0, y0, ...]; may run past the canvas edge on a globe (split on write). */
  points: number[];
  from: string;
  to: string;
  /** 1..3 */
  power: number;
  /** Share of its length that follows a fault or ridge, 0..1. */
  onFault: number;
  name: string;
}

export const ZONE_KINDS = ['wild', 'dead', 'planar'] as const;
export type ZoneKind = (typeof ZONE_KINDS)[number];
export const PLANES = ['feywild', 'shadowfell', 'fire', 'water', 'air', 'earth', 'astral'] as const;
export type Plane = (typeof PLANES)[number];
export const ZONE_REASONS = ['crossing', 'rift', 'volcano', 'battlefield', 'ley-desert', 'peak', 'forest', 'trench', 'island-scar'] as const;
export type ZoneReason = (typeof ZONE_REASONS)[number];

export interface MagicZone {
  ref: string;
  kind: ZoneKind;
  plane?: Plane;
  reason: ZoneReason;
  x: number;
  y: number;
  /** Image px. */
  radius: number;
  /** Closed outline, image px. */
  outline: number[];
  name: string;
  why: string;
  /** The nexus it grew from, when it did. */
  nexus?: string;
}

export interface FloatingIsland {
  ref: string;
  x: number;
  y: number;
  radius: number;
  outline: number[];
  /** Metres above the ground or sea under it. */
  altitudeM: number;
  /** anchored over its nexus, or drifting along its ley line. */
  motion: 'anchored' | 'drifting';
  heldBy: 'nexus' | 'ley-line' | 'lodestone';
  over: 'land' | 'sea';
  nexus?: string;
  name: string;
  why: string;
}

export type MagicStageId = 'faults' | 'nexuses' | 'ley' | 'zones' | 'islands';

export interface MagicResult {
  settings: MagicSettings;
  nexuses: Nexus[];
  leyLines: LeyLine[];
  zones: MagicZone[];
  islands: FloatingIsland[];
  timings: Array<{ id: MagicStageId; ms: number }>;
}
