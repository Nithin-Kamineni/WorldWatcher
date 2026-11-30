/** Export options (Phase 9, ED6a 9): what the export dialog and `project.export` turn into a
 * render - output size, region, layer subset, grid, floor, format - as pure maths. The render
 * itself is editor/io/exporter.ts (2048² chunks streamed to the backend job; the browser never
 * holds the whole bitmap).
 *
 * Sizes are presets on the LONG edge of what is exported (the whole canvas or a region):
 * 1K / 2K / 4K / 8K, or "native" (1:1 image px). 16K is the experimental switch (the user's
 * call, 2026-11-29): an 8K map rendered at 2x - export only, no 16K canvas - which the backend
 * refuses when the assets drive has < 3 GB free, or while another export runs.
 *
 * Pure: no DOM, no Pixi. `exportPlan.test.ts`. */
import { allLayers } from '../document/createDocument';
import type { Layer, LayerGroupId, MapProjectDoc } from '../document/types';
import { GROUP_LABELS, GROUP_ORDER } from '../document/types';

export const EXPORT_FORMATS = ['png', 'jpeg', 'webp'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export const FORMAT_LABELS: Record<ExportFormat, string> = { png: 'PNG (lossless)', jpeg: 'JPEG', webp: 'WebP' };
export const FORMAT_EXT: Record<ExportFormat, string> = { png: 'png', jpeg: 'jpg', webp: 'webp' };

export const SIZE_PRESETS = ['native', '1k', '2k', '4k', '8k', '16k'] as const;
export type SizePreset = (typeof SIZE_PRESETS)[number];
export const PRESET_LONG_EDGE: Record<Exclude<SizePreset, 'native'>, number> = { '1k': 1024, '2k': 2048, '4k': 4096, '8k': 8192, '16k': 16384 };
export const PRESET_LABELS: Record<SizePreset, string> = { native: 'Native (1:1)', '1k': '1K', '2k': '2K', '4k': '4K', '8k': '8K', '16k': '16K' };

/** Longest side without the experimental switch (Plan/05 §1.1). */
export const MAX_STANDARD_SIDE = 8192;
export const MAX_EXPERIMENTAL_SIDE = 16384;
/** Never upscale past 2x (the 16K rule: an 8K map at 2x). */
export const MAX_SCALE = 2;
/** WebP's hard limit per side. */
export const WEBP_MAX_SIDE = 16383;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ExportSettings {
  format: ExportFormat;
  /** 1..100 for JPEG / WebP. */
  quality: number;
  size: SizePreset;
  /** The 16K switch. */
  experimental: boolean;
  /** Image px of the canvas; null = the whole map. */
  region: Rect | null;
  /** Layer ids NOT drawn (unchecked in the layer tree). */
  hiddenLayers: string[];
  /** null = the map's own "include grid in exports". */
  includeGrid: boolean | null;
  /** Battlemaps: which floor (null = the one shown). */
  floorId: string | null;
  /** Build the play-map tile pyramid (only a whole-map native PNG updates the project's render). */
  pyramid: boolean;
  /** Draw the CC BY credit line bottom-right. */
  attribution: boolean;
}

export const DEFAULT_EXPORT: ExportSettings = {
  format: 'png',
  quality: 92,
  size: 'native',
  experimental: false,
  region: null,
  hiddenLayers: [],
  includeGrid: null,
  floorId: null,
  pyramid: true,
  attribution: true,
};

/** A region clamped onto the canvas (integer px, >= 1 px), or null for "whole map". */
export function clampRegion(r: Rect | null | undefined, canvas: { width: number; height: number }): Rect | null {
  if (!r) return null;
  const x0 = Math.max(0, Math.min(canvas.width - 1, Math.floor(Math.min(r.x, r.x + r.width))));
  const y0 = Math.max(0, Math.min(canvas.height - 1, Math.floor(Math.min(r.y, r.y + r.height))));
  const x1 = Math.max(x0 + 1, Math.min(canvas.width, Math.ceil(Math.max(r.x, r.x + r.width))));
  const y1 = Math.max(y0 + 1, Math.min(canvas.height, Math.ceil(Math.max(r.y, r.y + r.height))));
  if (x0 === 0 && y0 === 0 && x1 === canvas.width && y1 === canvas.height) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export interface OutputSize {
  width: number;
  height: number;
  /** Output px per image px. */
  scale: number;
  /** The source rect in image px (the whole canvas when no region). */
  source: Rect;
}

/** Output size for a preset. A preset bigger than 2x the source is capped at 2x; 16K without
 * the switch falls back to 8K. */
export function outputSize(canvas: { width: number; height: number }, region: Rect | null, size: SizePreset, experimental = false): OutputSize {
  const source = clampRegion(region, canvas) ?? { x: 0, y: 0, width: canvas.width, height: canvas.height };
  const long = Math.max(source.width, source.height);
  let scale = 1;
  if (size !== 'native') {
    const want = size === '16k' && !experimental ? PRESET_LONG_EDGE['8k'] : PRESET_LONG_EDGE[size];
    scale = Math.min(MAX_SCALE, want / long);
  }
  const cap = experimental ? MAX_EXPERIMENTAL_SIDE : MAX_STANDARD_SIDE;
  scale = Math.min(scale, cap / long);
  // Round to a scale whose output px are whole.
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  return { width, height, scale: width / source.width, source };
}

/** The output exceeds 8K on a side: only with the experimental switch. */
export const needsExperimental = (o: { width: number; height: number }) => Math.max(o.width, o.height) > MAX_STANDARD_SIDE;

/** The presets offered for a canvas: native, the ones that are a real change of size (<= 2x),
 * and 16K only on a map whose long edge makes 16K a <= 2x render. */
export function availablePresets(canvas: { width: number; height: number }, region: Rect | null): SizePreset[] {
  const source = clampRegion(region, canvas) ?? { x: 0, y: 0, width: canvas.width, height: canvas.height };
  const long = Math.max(source.width, source.height);
  return SIZE_PRESETS.filter((p) => p === 'native' || (PRESET_LONG_EDGE[p] <= long * MAX_SCALE && (p !== '16k' || long >= 8192)));
}

export interface ChunkRect {
  cx: number;
  cy: number;
  /** Output px. */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The output split into `chunk`² pieces, row-major (what the backend job expects). */
export function exportChunks(width: number, height: number, chunk: number): ChunkRect[] {
  const out: ChunkRect[] = [];
  for (let cy = 0; cy * chunk < height; cy++) {
    for (let cx = 0; cx * chunk < width; cx++) {
      const x = cx * chunk;
      const y = cy * chunk;
      out.push({ cx, cy, x, y, w: Math.min(chunk, width - x), h: Math.min(chunk, height - y) });
    }
  }
  return out;
}

/** Where chunk (x, y) of the output renders from: `renderRegion(x, y, w, h, scale)` takes OUTPUT
 * px of a world scaled by `scale`, so a region's offset is scaled too. */
export function chunkOrigin(o: OutputSize, c: Pick<ChunkRect, 'x' | 'y'>): { x: number; y: number } {
  return { x: Math.round(o.source.x * o.scale) + c.x, y: Math.round(o.source.y * o.scale) + c.y };
}

/** Whether these settings are the project's own render (a whole-map native PNG of every layer):
 * only that may update `rendered_asset_id` + the pyramid the play map uses. Anything else is a
 * file export ('file' variant: no project column). */
export function isProjectRender(s: Pick<ExportSettings, 'format' | 'size' | 'region' | 'hiddenLayers' | 'floorId' | 'experimental' | 'attribution'>, doc: Pick<MapProjectDoc, 'canvas'>, credits: readonly string[] = []): boolean {
  return s.format === 'png' && s.size === 'native' && !s.experimental && !clampRegion(s.region, doc.canvas) && s.hiddenLayers.length === 0 && !s.floorId && !(s.attribution && credits.length);
}

// ------------------------------------------------------------------------------ layer tree

export interface LayerTreeGroup {
  id: LayerGroupId;
  label: string;
  layers: { id: string; name: string; kind: string; visible: boolean }[];
}

/** Layers never drawn into an export whatever the tree says (editor-only). */
const NEVER_EXPORTED = new Set(['walls', 'lights', 'pins']);

/** The export dialog's checkbox tree: groups in draw order, each with its exportable layers (a
 * battlemap floor filter applies: only that floor's layers). */
export function exportLayerTree(doc: MapProjectDoc, floorId?: string | null): LayerTreeGroup[] {
  const out: LayerTreeGroup[] = [];
  for (const gid of GROUP_ORDER) {
    const g = doc.groups.find((x) => x.id === gid);
    if (!g) continue;
    const layers = g.layers
      .filter((l) => !NEVER_EXPORTED.has(l.kind) && (!floorId || layerFloor(doc, l) === floorId))
      .map((l) => ({ id: l.id, name: l.name, kind: l.kind, visible: l.visible }));
    if (layers.length) out.push({ id: gid, label: GROUP_LABELS[gid], layers });
  }
  return out;
}

function layerFloor(doc: MapProjectDoc, l: Layer): string | undefined {
  return l.floor ?? doc.floors?.[0]?.id;
}

/** Hidden set for a selection of layer ids to INCLUDE (anything else is hidden). Unknown ids in
 * `include` are ignored. */
export function hiddenFromIncluded(doc: MapProjectDoc, include: readonly string[]): string[] {
  const keep = new Set(include);
  return allLayers(doc).filter((l) => !keep.has(l.id)).map((l) => l.id);
}

/** A suggested file name: "Sword Coast.png", "Sword Coast (region).jpg". */
export function exportFileName(name: string, s: Pick<ExportSettings, 'format' | 'region'>): string {
  const base = (name || 'map').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'map';
  return `${base}${s.region ? ' (region)' : ''}.${FORMAT_EXT[s.format]}`;
}

/** Bytes as "1.2 GB" / "340 MB". */
export function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} kB`;
}
