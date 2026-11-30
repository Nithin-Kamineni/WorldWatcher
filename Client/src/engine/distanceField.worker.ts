/** Distance-field worker (charter S2: anything over 4 ms leaves the main thread).
 *
 * Keeps its own mirror of the land mask tiles, so the main thread only ever posts the tiles a
 * stroke changed (transferred, not copied twice), and recomputes the whole signed field on
 * request. Phase 2 replaces the compute with GPU jump flooding; this stays as its reference. */
import { expose, transfer } from 'comlink';
import { encodeSignedField, landGridFromTiles } from './distanceField';

const tiles = new Map<number, Uint8Array>();
let grid: Uint8Array | undefined;
let previous: Uint8Array | undefined;

const api = {
  /** Replace (or, with a null payload, drop) mirrored tiles. */
  putTiles(entries: Array<[number, Uint8Array | null]>): void {
    for (const [key, data] of entries) {
      if (data) tiles.set(key, data);
      else tiles.delete(key);
    }
  },
  /** Full recompute. Returns only the rows that changed since the last result (`rows` is
   * `[firstRow, endRow)`, `field` holds just those rows, transferred), so the main thread copies
   * and uploads a strip instead of the whole 4 MB texture. `rows` is null when nothing changed. */
  compute(
    tilesX: number,
    tilesY: number,
    tileSize: number,
    factor: number,
    worldPerTexel: number,
    /** Plan/10 GLB7: globe maps wrap left-right with this period in field texels; 0 = flat. */
    wrapX = 0,
  ): { field: Uint8Array; rows: [number, number] | null; width: number; height: number; ms: number } {
    const t0 = performance.now();
    const land = landGridFromTiles(tiles, tilesX, tilesY, tileSize, factor, grid);
    grid = land.grid;
    const { width, height } = land;
    const full = encodeSignedField(land.grid, width, height, worldPerTexel, undefined, wrapX);
    const rowDiffers = (y: number) => {
      const row = y * width;
      for (let x = 0; x < width; x++) if (full[row + x] !== previous![row + x]) return true;
      return false;
    };
    let first = 0;
    let end = height;
    if (previous && previous.length === full.length) {
      first = -1;
      for (let y = 0; y < height; y++) if (rowDiffers(y)) { first = y; break; }
      if (first < 0) {
        previous = full;
        return { field: new Uint8Array(0), rows: null, width, height, ms: performance.now() - t0 };
      }
      end = first + 1;
      for (let y = height - 1; y > first; y--) if (rowDiffers(y)) { end = y + 1; break; }
    }
    previous = full;
    const field = full.slice(first * width, end * width);
    const ms = performance.now() - t0;
    return transfer({ field, rows: [first, end] as [number, number], width, height, ms }, [field.buffer]);
  },
  /** Forget everything (a different document is being opened in the same worker). */
  reset(): void {
    tiles.clear();
    grid = undefined;
    previous = undefined;
  },
};

export type DistanceFieldWorkerApi = typeof api;

expose(api);
