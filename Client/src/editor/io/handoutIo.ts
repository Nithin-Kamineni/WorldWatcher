/** F7 in-world handout maps (Plan 12 S11): the player's copy of this map as a picture.
 *
 * 1. The map is rendered like the publish's player pass - every GM-only rendered layer left out
 *    (`gmOnlyRenderedLayerIds`), no Unexplored blackout (the handout paints hidden ground as
 *    blank paper itself), pins never baked in - in <= 2048 px chunks at the asked size.
 * 2. The Unexplored mask and the land mask are sampled onto coarse grids (<= 1024 wide, tile by
 *    tile, `sampleStore`) and the pure post-process `makeHandout` (core/handout/handout.ts, in a
 *    worker) ages the paper, tears the edges, hides the unexplored, sketches guessed coasts and
 *    warps the picture for an unreliable cartographer.
 * 3. On a canvas: the player-visible pins as ink marks (THE player filter, `playerDocument`; a pin
 *    under the blackout is dropped when only the explored part is shown), "here be dragons", an
 *    optional title and an optional period legend (`buildLegend` with `player: true`).
 *
 * Nothing here writes the document: a handout is output, like an export. */
import type { Editor } from '../core/Editor';
import type { EditorScene } from '../render/EditorScene';
import { gmOnlyRenderedLayerIds } from '../core/atlas/renderKey';
import { playerDocument } from '../core/atlas/visibility';
import { pinShownAtTier } from '../core/document/pins';
import { UNEXPLORED_LAYER_ID } from '../core/document/unexplored';
import { landLayerId } from '../core/procgen/applyLandmass';
import { sampleStore } from '../core/procgen/applyDownhill';
import { DEFAULT_HANDOUT_OPTIONS, type HandoutOptions, type MaskGrid } from '../core/handout/handout';
import { buildLegend } from '../core/legend/legend';
import { drawLegend, measureLegend, preloadLegendImages } from './legendImage';
import { runHandout } from './handoutWorkerClient';
import { drawHandoutMarks } from './handoutDraw';
import { safeFileName, saveBytesAs } from '../../desktop/shell';

export const HANDOUT_SIZES = [1024, 2048, 4096] as const;
export type HandoutSize = (typeof HANDOUT_SIZES)[number];
const CHUNK = 2048;
const GRID_MAX = 1024;
const INK = '#3f3122';
const DISPLAY = '"Palatino Linotype", "Book Antiqua", Palatino, Georgia, serif';

export interface HandoutSpec {
  /** Long edge, output px. */
  size: number;
  options: HandoutOptions;
  /** Written across the top; blank = none. */
  title: string;
  /** A period map key in the bottom-right corner. */
  legend: boolean;
  /** Player-visible pins as ink marks. */
  pins: boolean;
}

export function defaultHandoutSpec(name = ''): HandoutSpec {
  return { size: 2048, options: { ...DEFAULT_HANDOUT_OPTIONS }, title: name, legend: false, pins: true };
}

/** Does this map have an Unexplored layer with anything hidden? (Else "explored only" is moot.) */
export function hasUnexplored(editor: Editor): boolean {
  const store = editor.raster.get(UNEXPLORED_LAYER_ID);
  return !!store && store.tileCount > 0;
}

function gridSize(W: number, H: number) {
  const step = Math.max(1, Math.ceil(Math.max(W, H) / GRID_MAX));
  return { step, w: Math.max(1, Math.ceil(W / step)), h: Math.max(1, Math.ceil(H / step)) };
}

/** 255 = explored (visible to players), from the Unexplored mask (255 = hidden). Null = none. */
export function exploredGrid(editor: Editor): MaskGrid | null {
  const store = editor.raster.get(UNEXPLORED_LAYER_ID);
  if (!store || store.tileCount === 0) return null;
  const { step, w, h } = gridSize(editor.doc.canvas.width, editor.doc.canvas.height);
  const data = new Uint8Array(w * h);
  sampleStore(store, w, h, step, data);
  for (let i = 0; i < data.length; i++) data[i] = 255 - data[i];
  return { data, width: w, height: h };
}

/** 255 = land. Null on a map without a land layer (battlemaps). */
export function landGrid(editor: Editor): MaskGrid | null {
  const id = landLayerId(editor);
  const store = id ? editor.raster.get(id) : undefined;
  if (!store || store.tileCount === 0) return null;
  const { step, w, h } = gridSize(editor.doc.canvas.width, editor.doc.canvas.height);
  const data = new Uint8Array(w * h);
  sampleStore(store, w, h, step, data, 128);
  for (let i = 0; i < data.length; i++) data[i] = data[i] ? 255 : 0;
  return { data, width: w, height: h };
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const aborted = () => new DOMException('Handout cancelled', 'AbortError');

/** The map as the players' render, straight RGBA at `size` on the long edge. */
export async function renderPlayerPicture(scene: EditorScene, editor: Editor, size: number, signal?: AbortSignal): Promise<{ rgba: Uint8Array; width: number; height: number; scale: number }> {
  const { width: W, height: H } = editor.doc.canvas;
  const scale = size / Math.max(W, H);
  const ow = Math.max(1, Math.round(W * scale));
  const oh = Math.max(1, Math.round(H * scale));
  const rgba = new Uint8Array(ow * oh * 4);
  const hidden = gmOnlyRenderedLayerIds(editor.doc);
  for (let y = 0; y < oh; y += CHUNK) {
    for (let x = 0; x < ow; x += CHUNK) {
      if (signal?.aborted) throw aborted();
      const w = Math.min(CHUNK, ow - x);
      const h = Math.min(CHUNK, oh - y);
      scene.exportHiddenLayers = hidden;
      scene.exportUnexplored = 'hidden';
      let px: Uint8Array;
      try {
        px = scene.renderRegion(x, y, w, h, scale);
      } finally {
        scene.exportHiddenLayers = null;
        scene.exportUnexplored = 'hidden';
      }
      for (let r = 0; r < h; r++) rgba.set(px.subarray(r * w * 4, (r + 1) * w * 4), ((y + r) * ow + x) * 4);
      await nextFrame();
    }
  }
  return { rgba, width: ow, height: oh, scale };
}

function sampleGrid(g: MaskGrid, u: number, v: number): number {
  const x = Math.min(g.width - 1, Math.max(0, Math.floor(u * g.width)));
  const y = Math.min(g.height - 1, Math.max(0, Math.floor(v * g.height)));
  return g.data[y * g.width + x];
}

function drawPins(ctx: CanvasRenderingContext2D, editor: Editor, scale: number, explored: MaskGrid | null, unit: number) {
  const doc = playerDocument(editor.doc);
  const layers = new Map(doc.groups.flatMap((g) => g.layers).map((l) => [l.id, l]));
  const { width: W, height: H } = doc.canvas;
  ctx.save();
  ctx.strokeStyle = INK;
  ctx.fillStyle = INK;
  ctx.globalAlpha = 0.85;
  for (const pin of doc.pins ?? []) {
    const layer = layers.get(pin.layer);
    if (!layer || !layer.visible || !pinShownAtTier(pin, layer)) continue;
    if (explored && sampleGrid(explored, pin.x / W, pin.y / H) < 128) continue;
    const x = pin.x * scale;
    const y = pin.y * scale;
    const big = pin.tier !== undefined && pin.tier <= 2;
    const r = (big ? 5.5 : 3.6) * unit;
    ctx.lineWidth = Math.max(1, 1.3 * unit);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, big ? r * 0.45 : r * 0.38, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/** The finished handout on a canvas. */
export async function renderHandout(scene: EditorScene, editor: Editor, spec: HandoutSpec, signal?: AbortSignal): Promise<HTMLCanvasElement> {
  const pic = await renderPlayerPicture(scene, editor, spec.size, signal);
  const explored = exploredGrid(editor);
  const land = landGrid(editor);
  const result = await runHandout({ rgba: pic.rgba, width: pic.width, height: pic.height, explored: explored && { ...explored, data: explored.data.slice() }, land }, spec.options, signal);
  if (signal?.aborted) throw aborted();
  const canvas = document.createElement('canvas');
  canvas.width = result.width;
  canvas.height = result.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No 2D canvas available');
  ctx.putImageData(new ImageData(new Uint8ClampedArray(result.rgba.buffer as ArrayBuffer, result.rgba.byteOffset, result.rgba.byteLength), result.width, result.height), 0, 0);
  const unit = Math.max(result.width, result.height) / 2048;
  const shownExplored = spec.options.exploredOnly ? explored : null;
  if (spec.pins) drawPins(ctx, editor, pic.scale, shownExplored, unit);
  if (spec.options.dragons) drawHandoutMarks(ctx, result.dragons);
  const inset = Math.round(Math.min(result.width, result.height) * 0.07);
  const title = spec.title.trim();
  if (title) {
    ctx.save();
    const px = Math.round(Math.max(18, result.width * 0.034));
    ctx.font = `italic 600 ${px}px ${DISPLAY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = INK;
    ctx.globalAlpha = 0.9;
    ctx.fillText(title, result.width / 2, inset * 0.9, result.width - inset * 2);
    ctx.restore();
  }
  if (spec.legend) {
    const model = buildLegend({ doc: editor.doc, player: true });
    if (!model.empty) {
      const opts = { scale: unit * 1.1, theme: 'parchment' as const, title: 'Legend', maxWidth: result.width * 0.3 };
      const m = measureLegend(model, opts);
      await preloadLegendImages(model, opts);
      drawLegend(ctx, model, result.width - inset - m.width, result.height - inset - m.height, opts);
    }
  }
  return canvas;
}

export async function canvasPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!blob) throw new Error('Could not encode the handout');
  return new Uint8Array(await blob.arrayBuffer());
}

/** Save as… the handout PNG. */
export async function saveHandout(canvas: HTMLCanvasElement, name: string) {
  const bytes = await canvasPng(canvas);
  return saveBytesAs(bytes, { suggestedName: safeFileName(`${name || 'Map'} handout`, 'png'), filters: [{ name: 'PNG image', extensions: ['png'] }] });
}
