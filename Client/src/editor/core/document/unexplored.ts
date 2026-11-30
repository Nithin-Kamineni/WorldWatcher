/** The Unexplored layer (Plan/10 GLB1): the "terra incognita" blackout of an ATLAS map. ONE R8
 * mask per document (like freshwater, document/freshwater.ts), layer kind 'unexplored', the fixed
 * id below, in the 'overlay' group. 255 = unexplored (hidden from players), 0 = explored.
 *
 *   - Stored at 1:4 (rasterStoreFormat: half the document's R8 scale), so an 8K map's mask is
 *     2048 x 1024 - the edge is soft and noise-broken at draw time, never stair-stepped.
 *   - A new layer starts EMPTY (everything explored). "Hide everything" / "Start with everything
 *     unexplored" fill it; the reveal brush (F) erases, the hide brush (Shift+F) paints.
 *   - The GM sees the map under a veil (`gmOpacity`) with a dashed edge; players get it opaque in
 *     its `style` - baked into the player render, and the player filter
 *     (atlas/visibility.ts == services/atlas_visibility.py) drops what lies under it.
 *   - Never gmOnly for players' purposes: a GM-only blackout would hide nothing, so the filter
 *     keeps this layer whatever its flags say.
 *
 * Added by `ensureUnexploredLayer` (a journaled writeDoc, NOT an undo step - infrastructure, like
 * freshwater). No schema bump: migrate() accepts the kind and forces the id.
 *
 * Pure apart from the `Editor` it is handed; never imports Editor at runtime. */
import type { Editor } from '../Editor';
import type { Layer, MapProjectDoc } from './types';

export const UNEXPLORED_LAYER_ID = 'unexplored';

/** Mask px per document-raster px: the Unexplored mask is half the document's R8 scale (1:4 at
 * the default 1:2). Mirrored in Server/app/services/unexplored_mask.py (UNEXPLORED_SCALE_FACTOR). */
export const UNEXPLORED_SCALE_FACTOR = 0.5;

/** A mask value at or above this is "unexplored" for the player rules (pins, territories...). */
export const UNEXPLORED_THRESHOLD = 128;

export type UnexploredStyle = 'parchment' | 'black' | 'mist';
export const UNEXPLORED_STYLES: readonly UnexploredStyle[] = ['parchment', 'black', 'mist'];
export const UNEXPLORED_STYLE_LABELS: Record<UnexploredStyle, string> = { parchment: 'Parchment', black: 'Black', mist: 'Mist' };

export interface UnexploredParams {
  style: UnexploredStyle;
  /** 0..1: how soft and wide the noise-broken edge is (0 = a crisp torn line). */
  edge: number;
  /** 0..1: the GM's veil (the editor's view). Players always get it opaque. */
  gmOpacity: number;
  /** Optional words ("Terra incognita") drawn faintly across the parchment; '' / absent = none. */
  label?: string;
}

export const UNEXPLORED_DEFAULTS: UnexploredParams = { style: 'parchment', edge: 0.5, gmOpacity: 0.55 };

const clamp01 = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d);

/** The layer's params with defaults filled in and junk dropped. */
export function unexploredParams(layer: Pick<Layer, 'params'> | undefined | null): UnexploredParams {
  const p = (layer?.params ?? {}) as Record<string, unknown>;
  const style = UNEXPLORED_STYLES.includes(p.style as UnexploredStyle) ? (p.style as UnexploredStyle) : UNEXPLORED_DEFAULTS.style;
  const label = typeof p.label === 'string' && p.label.trim() ? p.label.slice(0, 64) : undefined;
  return { style, edge: clamp01(p.edge, UNEXPLORED_DEFAULTS.edge), gmOpacity: clamp01(p.gmOpacity, UNEXPLORED_DEFAULTS.gmOpacity), ...(label ? { label } : {}) };
}

/** The Unexplored layer as ensureUnexploredLayer makes it. */
export function makeUnexploredLayer(): Layer {
  return { id: UNEXPLORED_LAYER_ID, kind: 'unexplored', name: 'Unexplored', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: false, params: { ...UNEXPLORED_DEFAULTS } };
}

/** The document's Unexplored layer, if it has one. */
export function findUnexploredLayer(doc: Pick<MapProjectDoc, 'groups'>): Layer | undefined {
  for (const g of doc.groups) for (const l of g.layers) if (l.kind === 'unexplored') return l;
  return undefined;
}

/** Does the SAVED document hide anything (an Unexplored layer with at least one mask tile)?
 * Empty tiles are never stored (SparseMaskTiles drops them), so a tile = a hidden pixel. */
export function documentHasUnexplored(doc: Pick<MapProjectDoc, 'groups' | 'raster'>): boolean {
  const layer = findUnexploredLayer(doc);
  return !!layer && (doc.raster?.tiles ?? []).some((t) => t.layer === layer.id);
}

/**
 * `ensureUnexploredLayer(editor)` - resolves to UNEXPLORED_LAYER_ID, adding the layer first when
 * the document has none. Atlas maps only (resolves null on a battlemap: fog of war is theirs).
 *
 * Adding it is a plain `editor.writeDoc` (journaled and saved, NOT an undo step), like
 * ensureFreshwaterLayer. It goes FIRST in the 'overlay' group. Unlike the water group, other edits
 * do patch the overlay group's layer list (pin groups, overlays layers), so undoing one made
 * before the layer existed would restore a list without it; `installUnexploredGuard` puts it back
 * (tools/unexploredTools.ts installs it with the tools), so the blackout is never silently lost.
 */
export function ensureUnexploredLayer(editor: Editor): Promise<string | null> {
  const doc = editor.doc;
  if (doc.mode !== 'atlas') return Promise.resolve(null);
  const existing = findUnexploredLayer(doc);
  if (existing) return Promise.resolve(existing.id);
  let gi = doc.groups.findIndex((g) => g.id === 'overlay');
  if (gi < 0) {
    editor.writeDoc([{ path: ['groups'], value: [...doc.groups, { id: 'overlay', layers: [], collapsed: false }] }]);
    gi = editor.doc.groups.length - 1;
  }
  const layers = [makeUnexploredLayer(), ...editor.doc.groups[gi].layers];
  editor.writeDoc([{ path: ['groups', gi, 'layers'], value: layers }]);
  return Promise.resolve(UNEXPLORED_LAYER_ID);
}

/** Keep the layer alive while its mask has tiles: an undo of an older overlay-group edit can
 * restore a layer list from before the layer existed. Re-adds it (journaled writeDoc, keeping the
 * params it last had) on the next microtask. Returns the unsubscribe. */
export function installUnexploredGuard(editor: Editor): () => void {
  let last: Layer | null = findUnexploredLayer(editor.doc) ?? null;
  let queued = false;
  return editor.subscribe(() => {
    const now = findUnexploredLayer(editor.doc);
    if (now) {
      last = now;
      return;
    }
    if (queued || editor.doc.mode !== 'atlas') return;
    const store = editor.raster.get(UNEXPLORED_LAYER_ID);
    if (!store || store.tileCount === 0) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (findUnexploredLayer(editor.doc) || !(editor.raster.get(UNEXPLORED_LAYER_ID)?.tileCount ?? 0)) return;
      const gi = editor.doc.groups.findIndex((g) => g.id === 'overlay');
      if (gi < 0) return;
      const layer = last ? { ...last, id: UNEXPLORED_LAYER_ID } : makeUnexploredLayer();
      editor.writeDoc([{ path: ['groups', gi, 'layers'], value: [layer, ...editor.doc.groups[gi].layers] }]);
    });
  });
}

/** (x, y) image px -> is it unexplored? Built from the live mask store (`store.sample` is 0..255). */
export function maskSampler(store: { sample(x: number, y: number): number }): (x: number, y: number) => boolean {
  return (x, y) => store.sample(x, y) >= UNEXPLORED_THRESHOLD;
}

/** Fraction of the canvas that is unexplored (>= threshold), for the status bar / layer panel.
 * Counts mask px over the stored tiles only - cheap (an 8K map has at most 8 tiles). */
export function unexploredFraction(store: { maskWidth: number; maskHeight: number; tileSize: number; entries(): IterableIterator<[number, Uint8Array]> }): number {
  const total = store.maskWidth * store.maskHeight;
  if (!total) return 0;
  const ts = store.tileSize;
  let hidden = 0;
  for (const [key, tile] of store.entries()) {
    const tx = key % 65536;
    const ty = Math.floor(key / 65536);
    const w = Math.max(0, Math.min(ts, store.maskWidth - tx * ts));
    const h = Math.max(0, Math.min(ts, store.maskHeight - ty * ts));
    for (let y = 0; y < h; y++) {
      const row = y * ts;
      for (let x = 0; x < w; x++) if (tile[row + x] >= UNEXPLORED_THRESHOLD) hidden++;
    }
  }
  return hidden / total;
}

// ---------------------------------------------------------------- "Start with everything unexplored"

/** New Map's checkbox (NewMapDialog) asks for it before the editor exists; the editor applies it
 * once, on open (`applyPendingUnexplored`, core/unexplored/unexploredActions.ts). Per tab. */
const pendingStart = new Set<string>();

export function requestStartUnexplored(projectId: string): void {
  pendingStart.add(projectId);
}

/** True once for a project that asked to start unexplored (and forgets it). */
export function takeStartUnexplored(projectId: string): boolean {
  return pendingStart.delete(projectId);
}
