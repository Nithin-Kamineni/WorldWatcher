/** Print tiles (Phase 9): how an exported map splits onto paper pages. The PDF itself is built
 * by the backend (`POST /jobs/print`, Server/app/services/print_tiles.py `plan()`); this is the
 * same maths for the dialog's live page count and preview - KEEP THE TWO IN STEP
 * (printTiles.test.ts and tests/test_editor_output.py pin the same cases).
 *
 * The user's calls (2026-11-29): A4 / A3 / Letter at 300 dpi; battlemaps at 1 inch per 5 ft
 * square (`mode 'scale'`), atlas maps fit to N x M pages (`mode 'fit'`); the orientation is
 * picked automatically - fewer pages for a fixed scale, the bigger print for a fit; 10 mm
 * overlap (0-20) between neighbours; crop marks, "B3" page labels, an overview sheet. Pure. */

export const PAPERS = { a4: { w: 210, h: 297, label: 'A4' }, a3: { w: 297, h: 420, label: 'A3' }, letter: { w: 215.9, h: 279.4, label: 'Letter' } } as const;
export type Paper = keyof typeof PAPERS;
export const PAPER_IDS = Object.keys(PAPERS) as Paper[];
export const PRINT_DPI = 300;
export const MM_PER_IN = 25.4;
export const MAX_PAGES = 200;
export const DEFAULT_OVERLAP_MM = 10;
export const DEFAULT_MARGIN_MM = 6;

export interface PrintOptions {
  paper: Paper;
  overlapMm: number;
  marginMm: number;
  mode: 'scale' | 'fit';
  /** `scale`: image px per printed inch (a battlemap: px per 5 ft square). */
  pxPerInch?: number;
  /** `fit`: the page budget. */
  pagesX: number;
  pagesY: number;
  orientation: 'auto' | 'portrait' | 'landscape';
}

export interface PrintTile {
  col: number;
  row: number;
  label: string;
  /** The image rect printed on this page (image px). */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PrintPlan {
  paper: Paper;
  orientation: 'portrait' | 'landscape';
  pageMm: [number, number];
  printableMm: [number, number];
  pxPerMm: number;
  cols: number;
  rows: number;
  pages: number;
  tiles: PrintTile[];
  /** The printed size of the whole image, mm. */
  printMm: [number, number];
}

/** 0 -> A, 25 -> Z, 26 -> AA. */
export function columnLabel(i: number): string {
  let out = '';
  let n = i + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export const pageLabel = (col: number, row: number) => `${columnLabel(col)}${row + 1}`;

function count(size: number, tile: number, overlap: number): number {
  if (size <= tile + 1e-6) return 1;
  const step = tile - overlap;
  if (step <= 0) throw new Error('The overlap is as big as the printable area');
  return 1 + Math.ceil((size - tile) / step - 1e-9);
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

export function planPrint(width: number, height: number, o: PrintOptions): PrintPlan {
  const paper = PAPERS[o.paper];
  if (!paper) throw new Error(`Unknown paper "${o.paper}"`);
  if (width < 1 || height < 1) throw new Error('Empty image');
  const overlap = Math.min(20, Math.max(0, o.overlapMm));
  const margin = o.marginMm;
  type Opt = { orient: 'portrait' | 'landscape'; pw: number; ph: number; aw: number; ah: number; ppm: number; cols: number; rows: number };
  const opts: Opt[] = [];
  for (const orient of ['portrait', 'landscape'] as const) {
    if (o.orientation !== 'auto' && o.orientation !== orient) continue;
    const [pw, ph] = orient === 'portrait' ? [paper.w, paper.h] : [paper.h, paper.w];
    const aw = pw - 2 * margin;
    const ah = ph - 2 * margin;
    if (aw <= overlap || ah <= overlap) throw new Error('The margins leave no printable area');
    let ppm: number;
    if (o.mode === 'scale') {
      if (!o.pxPerInch || o.pxPerInch <= 0) throw new Error('A fixed-scale print needs px per inch');
      ppm = o.pxPerInch / MM_PER_IN;
    } else {
      const nx = Math.max(1, Math.floor(o.pagesX));
      const ny = Math.max(1, Math.floor(o.pagesY));
      ppm = Math.max(width / (nx * aw - (nx - 1) * overlap), height / (ny * ah - (ny - 1) * overlap));
    }
    opts.push({ orient, pw, ph, aw, ah, ppm, cols: count(width, aw * ppm, overlap * ppm), rows: count(height, ah * ppm, overlap * ppm) });
  }
  const portraitFirst = (a: Opt, b: Opt) => (a.orient === 'portrait' ? 0 : 1) - (b.orient === 'portrait' ? 0 : 1);
  opts.sort((a, b) =>
    o.mode === 'fit'
      ? Math.round(a.ppm * 1e9) - Math.round(b.ppm * 1e9) || a.cols * a.rows - b.cols * b.rows || portraitFirst(a, b)
      : a.cols * a.rows - b.cols * b.rows || portraitFirst(a, b),
  );
  const best = opts[0];
  if (best.cols * best.rows > MAX_PAGES) throw new Error(`That would be ${best.cols * best.rows} pages (the limit is ${MAX_PAGES})`);
  const tw = best.aw * best.ppm;
  const th = best.ah * best.ppm;
  const ov = overlap * best.ppm;
  const tiles: PrintTile[] = [];
  for (let r = 0; r < best.rows; r++) {
    for (let c = 0; c < best.cols; c++) {
      const x = c * (tw - ov);
      const y = r * (th - ov);
      tiles.push({ col: c, row: r, label: pageLabel(c, r), x: round3(x), y: round3(y), w: round3(Math.min(tw, width - x)), h: round3(Math.min(th, height - y)) });
    }
  }
  return {
    paper: o.paper,
    orientation: best.orient,
    pageMm: [best.pw, best.ph],
    printableMm: [round3(best.aw), round3(best.ah)],
    pxPerMm: best.ppm,
    cols: best.cols,
    rows: best.rows,
    pages: best.cols * best.rows,
    tiles,
    printMm: [Math.round((width / best.ppm) * 10) / 10, Math.round((height / best.ppm) * 10) / 10],
  };
}

/** A battlemap's print scale: one grid square (5 ft) per inch, in the exported image's px. */
export function battlemapPxPerInch(pxPerSquare: number, exportScale = 1): number {
  return Math.max(1, pxPerSquare * exportScale);
}
