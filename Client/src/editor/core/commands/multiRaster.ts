/** One raster edit spanning several stores of the same layer (Editor.beginMultiStroke /
 * editRasterMulti). Opens each store lazily: the first `open(rid)` hooks the store's
 * `beforeWrite` to a fresh RasterCommand, `close()` unhooks them all and hands the commands back
 * for the Editor to seal, journal and push as one step. Pure (no Editor import). */
import type { SparseMaskTiles } from '../../../engine/maskTiles';
import { ownsRaster } from '../document/rasterIds';
import { RasterCommand } from './commands';

interface Part {
  cmd: RasterCommand;
  store: SparseMaskTiles;
  prev: SparseMaskTiles['beforeWrite'];
}

export class MultiRasterEdit {
  readonly layerId: string;
  readonly label: string;
  private readonly parts = new Map<string, Part>();
  private readonly storeFor: (rasterId: string) => SparseMaskTiles;
  private closed = false;

  constructor(layerId: string, label: string, storeFor: (rasterId: string) => SparseMaskTiles) {
    this.layerId = layerId;
    this.label = label;
    this.storeFor = storeFor;
  }

  /** The store for `rasterId`, captured by this edit. Bound, so it can be handed out. */
  readonly open = (rasterId: string): SparseMaskTiles => {
    if (this.closed) throw new Error('This raster edit is already closed.');
    const have = this.parts.get(rasterId);
    if (have) return have.store;
    if (!ownsRaster(this.layerId, rasterId)) throw new Error(`Raster "${rasterId}" does not belong to layer "${this.layerId}".`);
    const store = this.storeFor(rasterId);
    const cmd = new RasterCommand(this.label, rasterId);
    const prev = store.beforeWrite;
    store.beforeWrite = (key, existing) => cmd.captureBefore(key, existing);
    this.parts.set(rasterId, { cmd, store, prev });
    return store;
  };

  get ids(): string[] {
    return [...this.parts.keys()];
  }

  /** Unhook every store. Idempotent; the parts come back in the order they were opened. */
  close(): { label: string; parts: Array<{ cmd: RasterCommand; store: SparseMaskTiles }> } {
    if (!this.closed) {
      this.closed = true;
      for (const p of this.parts.values()) p.store.beforeWrite = p.prev;
    }
    return { label: this.label, parts: [...this.parts.values()].map((p) => ({ cmd: p.cmd, store: p.store })) };
  }
}
