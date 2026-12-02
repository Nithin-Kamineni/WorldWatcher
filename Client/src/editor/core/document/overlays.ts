/** Cartography overlays (Phase 6, Plan/03 §8, Plan/01 §11): boxes / cartouches, the frame, compass
 * roses, windrose rhumb lines, the scale bar and the trace image.
 *
 * `doc.overlays` is an UNORDERED set keyed by `id` - the `overlays` VectorCollection, so every
 * edit is a `VectorDelta` through `Editor.writeVector` (journal, undo, strokes, layer delete: all
 * the Phase 5 machinery). Items live on `overlays` layers (group 'overlay').
 *
 * Decided 2026-11-29: compass, rhumb lines, scale bar, frame and boxes are document items and are
 * EXPORTED; the trace image is an uploaded project asset that is NEVER exported; the grid is a
 * document setting (`doc.canvas.grid`, exported unless the export dialog says not); measure is
 * view-only (never here).
 *
 * Render order (EditorScene `overlaySlots`): trace under everything (or over everything when
 * `above`), boxes just under the labels (a cartouche sits behind its text), everything else above
 * the labels. Draw order inside a slot: z, then id.
 *
 * Optional fields are omitted when default. Pure; `labels.test.ts`. */
import { normalizeStroke, type LabelStroke } from './labels';
import type { TravelPace } from '../../../types/tableTop';
import { isTravelPace } from '../../../utils/travelPaces';

export const OVERLAY_KINDS = ['box', 'frame', 'compass', 'windrose', 'scaleBar', 'trace'] as const;
export type OverlayKind = (typeof OVERLAY_KINDS)[number];

/** Wonderdraft's 9-patch boxes (textures/boxes, margins in `.wonderdraft_9patch`). */
export const BOX_TEXTURES = ['checkered_opaque', 'double_pen_opaque', 'entwined_corner_opaque', 'fancy_paper', 'old_ink_opaque', 'solid_line_opaque'] as const;
/** Wonderdraft's 17 9-patch frames (textures/frames). `solid_line_tansparent` is WD's own spelling. */
export const FRAME_TEXTURES = [
  'celtic_dotted',
  'celtic_leaves',
  'celtic_woven_1',
  'celtic_woven_2',
  'checkered_opaque',
  'checkered_transparent',
  'double_pen_opaque',
  'double_pen_transparent',
  'double_pen_vignette',
  'entwined_corner_opaque',
  'entwined_corner_transparent',
  'hatch_opaque',
  'hatch_transparent',
  'old_ink_opaque',
  'old_ink_transparent',
  'solid_line_opaque',
  'solid_line_tansparent',
] as const;

interface OverlayBase {
  id: string;
  /** An `overlays` layer. */
  layer: string;
  /** Order inside its render slot; ties break on id. Default 0. */
  z?: number;
  /** 0..1, default 1. */
  opacity?: number;
}

/** A 9-patch text box / cartouche (WD box tool). Centre + half-size like a Phase 5 rect shape. */
export interface BoxItem extends OverlayBase {
  kind: 'box';
  cx: number;
  cy: number;
  /** Half width / height, image px. */
  rx: number;
  ry: number;
  /** Radians, clockwise. */
  rot?: number;
  /** A BOX_TEXTURES name (or a FRAME_TEXTURES one - frames make big cartouches). */
  texture: string;
  /** '#rrggbb' multiplied into the texture; '#ffffff' = as drawn. */
  tint: string;
  /** Scales the 9-patch margins (WD margin_scale). Default 1. */
  marginScale?: number;
}

/** The map frame (WD: one per map): a 9-patch round the whole canvas. */
export interface FrameItem extends OverlayBase {
  kind: 'frame';
  texture: string;
  tint: string;
  /** Scales the 9-patch margins (WD "scale"). Default 1. */
  scale?: number;
}

/** A compass rose: one of the catalogue's compass stamps (Phase 4 assets, WD compass_roses). */
export interface CompassItem extends OverlayBase {
  kind: 'compass';
  x: number;
  y: number;
  /** Diameter, image px. */
  size: number;
  rot?: number;
  /** Editor asset id (`/api/editor-assets`), or null = the built-in drawn rose. */
  assetId: string | null;
  /** '#rrggbb' tint, white = as drawn. */
  tint: string;
  /** WD custom-colour compass stamps (R / G / B keyed in the art): the three slot colours. Omitted
   * = the renderer's parchment defaults; ignored by plain stamps and the built-in rose. */
  colours?: [string, string, string];
}

/** Windrose rhumb lines (WD windrose.gd): `divisions` lines from the centre, fading out. */
export interface WindroseItem extends OverlayBase {
  kind: 'windrose';
  x: number;
  y: number;
  rot?: number;
  colour: string;
  /** Image px. */
  lineWidth: number;
  /** Number of rays: 4..64. WD default 16. */
  divisions: number;
  /** Image px: rays start here ... */
  innerRadius: number;
  /** ... and end here (WD's default reaches past the map edge). */
  outerRadius: number;
  /** Concentric circles drawn between the radii. Default 0. */
  circles?: number;
  /** 0..1: how much of the ray's far end fades out. Default 0.5. */
  fadeOut?: number;
}

export type ScaleNumbers = 'all' | 'ends' | 'none';

/** Scale bar (WD scale.gd) tied to `doc.canvas.units`: `segments x segmentUnits` map units long. */
export interface ScaleBarItem extends OverlayBase {
  kind: 'scaleBar';
  /** Left end of the bar, image px. */
  x: number;
  y: number;
  /** Map units per segment (in `doc.canvas.units.name`). */
  segmentUnits: number;
  segments: number;
  /** Bar height, image px. */
  height: number;
  lineWidth: number;
  /** Alternating segment fill colours and the line colour: [a, b, line]. */
  colours: [string, string, string];
  numbers: ScaleNumbers;
  /** Text after the last number, e.g. "Miles". */
  unitLabel: string;
  font: string;
  /** Image px. */
  fontSize: number;
  fontColour: string;
  outline?: LabelStroke | null;
  /** Plan 12 S10 R12: also say how many days the bar is at this travel pace (a caption and day
   * ticks under it, core/overlay/scaleBarDays.ts). Omitted = off. */
  daysPace?: TravelPace;
}

export type TraceBlend = 'normal' | 'multiply' | 'screen' | 'overlay';

/** A reference image to trace (WD trace tool). Uploaded as a project asset; NEVER exported. */
export interface TraceItem extends OverlayBase {
  kind: 'trace';
  /** `assets` row id (uploaded through the normal asset upload). */
  assetId: string;
  /** Centre, image px. */
  cx: number;
  cy: number;
  /** Image px per source px. */
  scale: number;
  rot?: number;
  blend?: TraceBlend;
  /** Draw over everything instead of under everything. Default false. */
  above?: boolean;
  /** Locked: the trace tool won't drag it (the options panel still edits it). Default false. */
  locked?: boolean;
}

export type OverlayItem = BoxItem | FrameItem | CompassItem | WindroseItem | ScaleBarItem | TraceItem;

/** Kinds exported with the map (everything but the trace image). */
export const EXPORTED_OVERLAY_KINDS: ReadonlySet<OverlayKind> = new Set<OverlayKind>(['box', 'frame', 'compass', 'windrose', 'scaleBar']);

// ------------------------------------------------------------------------------ normalise

const HEX = /^#[0-9a-fA-F]{6}$/;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const colour = (v: unknown, d: string) => (typeof v === 'string' && HEX.test(v) ? v : d);
const pos = (v: unknown, d: number, max = 1e6) => (finite(v) && v > 0 ? Math.min(v, max) : d);

function base(raw: Record<string, unknown>, o: OverlayBase): void {
  if (finite(raw.z) && raw.z !== 0) o.z = raw.z;
  if (finite(raw.opacity) && raw.opacity < 1) o.opacity = clamp(raw.opacity, 0, 1);
}

function rot(raw: Record<string, unknown>, o: { rot?: number }): void {
  if (finite(raw.rot) && raw.rot !== 0) o.rot = raw.rot;
}

export function normalizeOverlay(raw: unknown): OverlayItem | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.layer !== 'string') return null;
  const id = raw.id;
  const layer = raw.layer;
  switch (raw.kind) {
    case 'box': {
      if (!finite(raw.cx) || !finite(raw.cy)) return null;
      const o: BoxItem = { kind: 'box', id, layer, cx: raw.cx, cy: raw.cy, rx: pos(raw.rx, 200), ry: pos(raw.ry, 80), texture: typeof raw.texture === 'string' && raw.texture ? raw.texture : 'fancy_paper', tint: colour(raw.tint, '#ffffff') };
      rot(raw, o);
      if (finite(raw.marginScale) && raw.marginScale > 0 && raw.marginScale !== 1) o.marginScale = Math.min(raw.marginScale, 32);
      base(raw, o);
      return o;
    }
    case 'frame': {
      const o: FrameItem = { kind: 'frame', id, layer, texture: typeof raw.texture === 'string' && raw.texture ? raw.texture : 'celtic_dotted', tint: colour(raw.tint, '#ffffff') };
      if (finite(raw.scale) && raw.scale > 0 && raw.scale !== 1) o.scale = Math.min(raw.scale, 32);
      base(raw, o);
      return o;
    }
    case 'compass': {
      if (!finite(raw.x) || !finite(raw.y)) return null;
      const o: CompassItem = { kind: 'compass', id, layer, x: raw.x, y: raw.y, size: pos(raw.size, 600, 16384), assetId: typeof raw.assetId === 'string' && raw.assetId ? raw.assetId : null, tint: colour(raw.tint, '#ffffff') };
      if (Array.isArray(raw.colours) && raw.colours.length === 3 && raw.colours.every((c) => typeof c === 'string' && HEX.test(c))) o.colours = [raw.colours[0], raw.colours[1], raw.colours[2]] as [string, string, string];
      rot(raw, o);
      base(raw, o);
      return o;
    }
    case 'windrose': {
      if (!finite(raw.x) || !finite(raw.y)) return null;
      const inner = finite(raw.innerRadius) && raw.innerRadius >= 0 ? raw.innerRadius : 0;
      const o: WindroseItem = {
        kind: 'windrose',
        id,
        layer,
        x: raw.x,
        y: raw.y,
        colour: colour(raw.colour, '#3e3728'),
        lineWidth: pos(raw.lineWidth, 3, 256),
        divisions: finite(raw.divisions) ? clamp(Math.round(raw.divisions), 4, 64) : 16,
        innerRadius: inner,
        outerRadius: Math.max(inner + 1, pos(raw.outerRadius, 4000, 65536)),
      };
      rot(raw, o);
      if (finite(raw.circles) && raw.circles > 0) o.circles = clamp(Math.round(raw.circles), 0, 16);
      if (finite(raw.fadeOut) && raw.fadeOut !== 0.5) o.fadeOut = clamp(raw.fadeOut, 0, 1);
      base(raw, o);
      return o;
    }
    case 'scaleBar': {
      if (!finite(raw.x) || !finite(raw.y)) return null;
      const c = Array.isArray(raw.colours) ? raw.colours : [];
      const o: ScaleBarItem = {
        kind: 'scaleBar',
        id,
        layer,
        x: raw.x,
        y: raw.y,
        segmentUnits: pos(raw.segmentUnits, 10),
        segments: finite(raw.segments) ? clamp(Math.round(raw.segments), 1, 20) : 4,
        height: pos(raw.height, 24, 2048),
        lineWidth: finite(raw.lineWidth) && raw.lineWidth >= 0 ? Math.min(raw.lineWidth, 256) : 3,
        colours: [colour(c[0], '#2b2118'), colour(c[1], '#f2e8d0'), colour(c[2], '#2b2118')],
        numbers: raw.numbers === 'ends' || raw.numbers === 'none' ? raw.numbers : 'all',
        unitLabel: typeof raw.unitLabel === 'string' ? raw.unitLabel.slice(0, 40) : 'Miles',
        font: typeof raw.font === 'string' && raw.font ? raw.font : 'IM Fell DW Pica',
        fontSize: pos(raw.fontSize, 48, 4096),
        fontColour: colour(raw.fontColour, '#2b2118'),
      };
      const outline = normalizeStroke(raw.outline);
      if (outline) o.outline = outline;
      if (isTravelPace(raw.daysPace)) o.daysPace = raw.daysPace;
      base(raw, o);
      return o;
    }
    case 'trace': {
      if (typeof raw.assetId !== 'string' || !raw.assetId || !finite(raw.cx) || !finite(raw.cy)) return null;
      const o: TraceItem = { kind: 'trace', id, layer, assetId: raw.assetId, cx: raw.cx, cy: raw.cy, scale: pos(raw.scale, 1, 1024) };
      rot(raw, o);
      if (raw.blend === 'multiply' || raw.blend === 'screen' || raw.blend === 'overlay') o.blend = raw.blend;
      if (raw.above === true) o.above = true;
      if (raw.locked === true) o.locked = true;
      // A trace image is a working aid: default half see-through. Kept even at 1 - a missing
      // opacity reloads as 0.5, so dropping it would turn an opaque trace see-through on reload.
      o.opacity = finite(raw.opacity) ? clamp(raw.opacity, 0, 1) : 0.5;
      if (finite(raw.z) && raw.z !== 0) o.z = raw.z;
      return o;
    }
    default:
      return null;
  }
}

/** A stored collection: invalid entries dropped, duplicate ids keep the first, and only the FIRST
 * frame is kept (a map has one frame, WD-style). */
export function normalizeOverlays(raw: unknown): OverlayItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  let frame = false;
  const out: OverlayItem[] = [];
  for (const r of raw) {
    const it = normalizeOverlay(r);
    if (!it || seen.has(it.id)) continue;
    if (it.kind === 'frame') {
      if (frame) continue;
      frame = true;
    }
    seen.add(it.id);
    out.push(it);
  }
  return out;
}

/** The map's frame item, if any. */
export function frameOf(overlays: readonly OverlayItem[]): FrameItem | undefined {
  return overlays.find((o): o is FrameItem => o.kind === 'frame');
}
