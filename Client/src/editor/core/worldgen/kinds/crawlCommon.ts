/** Plan 12 S13: what the hex-crawl, point-crawl and sea-chart generators share - the coarse input
 * grid they read (structurally a subset of the people stage's `PeopleInput`, so the writers hand
 * them `peopleInputFor(editor)` as is), integer-hash randomness, value noise, a chamfer distance
 * transform and a small syllable name generator.
 *
 * Determinism rules (same as procgen): integer hashes only (`hash3`), no Math.random / Date / trig /
 * pow; sqrt is fine. Pure: no Editor, no DOM. */
import { hash3, valueNoise } from '../../atlas/childDetail';

/** The coarse map grid the generators read (<= 512 cells wide). */
export interface CrawlGrid {
  w: number;
  h: number;
  /** The canvas the image px are on. */
  canvas: { width: number; height: number };
  /** 1 land, 0 sea, 2 lake. */
  land: Uint8Array;
  /** Metres above the sea (0 on sea / unknown). */
  elevM: ArrayLike<number>;
  /** River size per cell, 0 none. */
  river?: Uint8Array | null;
  /** BIOME_IDS index (worldgen/biomes.ts), 255 = unknown. Only trusted when `fromWorld`. */
  biome?: Uint8Array | null;
  /** True when the grid came from a generated world's climate. */
  fromWorld?: boolean;
  /** km per canvas px, or null when the map has no real scale. */
  kmPerPx: number | null;
}

export const U32 = 4294967296;

/** 0..1 from an integer hash of (a, b) under `seed` and a salt. */
export function rnd(seed: number, salt: number, a: number, b: number): number {
  return hash3(a, b, (seed ^ Math.imul(salt, 0x2545f491)) | 0) / U32;
}

/** Value noise in 0..1 at image px (x, y), lattice `cell` px (rounded to an integer). */
export function noise01(x: number, y: number, cell: number, seed: number): number {
  return (valueNoise(x, y, Math.max(2, Math.round(cell)), seed | 0) + 1) / 2;
}

/** Grid cell index under image px (x, y), clamped. */
export function cellIndexAt(g: CrawlGrid, x: number, y: number): number {
  const cx = Math.min(g.w - 1, Math.max(0, Math.floor((x / g.canvas.width) * g.w)));
  const cy = Math.min(g.h - 1, Math.max(0, Math.floor((y / g.canvas.height) * g.h)));
  return cy * g.w + cx;
}

/** Image px per grid cell (x). */
export const cellPx = (g: CrawlGrid): number => g.canvas.width / g.w;

/** Share of the grid that is land (1) - lakes do not count. */
export function landShare(g: CrawlGrid): number {
  let n = 0;
  for (let i = 0; i < g.land.length; i++) if (g.land[i] === 1) n++;
  return g.land.length ? n / g.land.length : 0;
}

/** Highest elevation on the grid, metres. */
export function maxElev(g: CrawlGrid): number {
  let m = 0;
  for (let i = 0; i < g.elevM.length; i++) if (g.elevM[i] > m) m = g.elevM[i];
  return m;
}

/** Chamfer (3-4) distance, in CELLS, from every cell to the nearest cell where `target` is true
 * (0 on a target cell; a large number when there is none). Two passes, integer weights. */
export function chamferDistance(w: number, h: number, target: (i: number) => boolean): Float32Array {
  const BIG = 1 << 29;
  const d = new Int32Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = target(i) ? 0 : BIG;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let v = d[i];
      if (x > 0) v = Math.min(v, d[i - 1] + 3);
      if (y > 0) {
        v = Math.min(v, d[i - w] + 3);
        if (x > 0) v = Math.min(v, d[i - w - 1] + 4);
        if (x < w - 1) v = Math.min(v, d[i - w + 1] + 4);
      }
      d[i] = v;
    }
  for (let y = h - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      let v = d[i];
      if (x < w - 1) v = Math.min(v, d[i + 1] + 3);
      if (y < h - 1) {
        v = Math.min(v, d[i + w] + 3);
        if (x < w - 1) v = Math.min(v, d[i + w + 1] + 4);
        if (x > 0) v = Math.min(v, d[i + w - 1] + 4);
      }
      d[i] = v;
    }
  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = d[i] >= BIG ? 1e9 : d[i] / 3;
  return out;
}

const round1 = (v: number) => Math.round(v * 10) / 10;
export { round1 };

// ------------------------------------------------------------------------------ names

const ONSETS = ['B', 'Br', 'C', 'Car', 'D', 'Dun', 'E', 'El', 'F', 'G', 'Gr', 'H', 'K', 'Kel', 'L', 'M', 'Mor', 'N', 'O', 'P', 'R', 'S', 'St', 'T', 'Th', 'V', 'W', 'Y'];
const VOWELS = ['a', 'e', 'i', 'o', 'u', 'ae', 'ai', 'ea', 'ou', 'y'];
const CODAS = ['', 'n', 'r', 'l', 'th', 'm', 'nd', 'rk', 's', 'st', 'g', 'ck'];
const ENDINGS = ['ford', 'wick', 'mere', 'holt', 'stead', 'ham', 'by', 'ton', 'dale', 'moor', 'well', 'brook', 'fell', 'gate', 'hollow', 'more'];

/** A seeded place-name stem ("Kelmere", "Thornby"): onset + vowel (+ coda) + an English-ish ending
 * half the time, else a second syllable. */
export function nameStem(seed: number, n: number, salt = 0): string {
  const r = (k: number) => hash3(n, k + salt * 16, seed | 0);
  const a = ONSETS[r(1) % ONSETS.length] + VOWELS[r(2) % VOWELS.length] + CODAS[r(3) % CODAS.length];
  const tail = r(4) % 2 === 0 ? ENDINGS[r(5) % ENDINGS.length] : ONSETS[r(6) % ONSETS.length].toLowerCase() + VOWELS[r(7) % VOWELS.length] + CODAS[r(8) % CODAS.length];
  return a + tail;
}

/** `count` distinct stems (re-rolls a duplicate with another salt). */
export function uniqueStems(seed: number, count: number, salt = 0): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    let s = nameStem(seed, i, salt);
    for (let k = 1; seen.has(s) && k < 20; k++) s = nameStem(seed, i, salt + k * 7);
    seen.add(s);
    out.push(s);
  }
  return out;
}

/** "1½", "2", "½" - a value rounded to the nearest half. */
export function halves(v: number): string {
  const h = Math.max(1, Math.round(v * 2));
  const whole = Math.floor(h / 2);
  const half = h % 2 === 1;
  return whole === 0 ? '½' : `${whole}${half ? '½' : ''}`;
}

/** FNV-1a over a string -> 32-bit (golden fingerprints). */
export function fnv(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, '0');
}
