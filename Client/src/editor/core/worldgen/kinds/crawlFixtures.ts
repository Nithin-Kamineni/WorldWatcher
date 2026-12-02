/** Test fixtures for the S13 crawl generators: a synthetic island grid. Not imported by app code. */
import type { CrawlGrid } from './crawlCommon';

/** A 2048 x 1024 canvas on a 128 x 64 grid: an island (ellipse) with a central mountain dome, a
 * bay cut into its south coast, a lake in the west, sea everywhere else. */
export function islandGrid(opts: { kmPerPx?: number | null; noLand?: boolean } = {}): CrawlGrid {
  const w = 128;
  const h = 64;
  const land = new Uint8Array(w * h);
  const elevM = new Int16Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (opts.noLand) continue;
      const i = y * w + x;
      const dx = (x - 64) / 44;
      const dy = (y - 32) / 22;
      const r2 = dx * dx + dy * dy;
      const bay = (x - 70) * (x - 70) + (y - 52) * (y - 52) < 49;
      if (r2 < 1 && !bay) {
        land[i] = 1;
        elevM[i] = Math.round(2400 * Math.max(0, 1 - r2 * 1.6));
      }
      if ((x - 38) * (x - 38) + (y - 30) * (y - 30) < 16 && land[i] === 1) {
        land[i] = 2;
        elevM[i] = 0;
      }
    }
  return { w, h, canvas: { width: 2048, height: 1024 }, land, elevM, river: new Uint8Array(w * h), biome: null, fromWorld: false, kmPerPx: opts.kmPerPx === undefined ? 1 : opts.kmPerPx };
}
