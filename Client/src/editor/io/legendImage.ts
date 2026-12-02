/** F9: the legend drawn onto a 2D canvas - for the "Download as PNG" item, handouts and the
 * printed atlas book (`renderLegendPng`), and the swatches of the on-canvas card
 * (`drawLegendSwatch`).
 *
 * Three looks: 'light' / 'dark' = a rounded card (transparent outside it), 'parchment' = ink on a
 * soft parchment box with a thin double rule and a display-serif "Legend" - a period map key.
 *
 * Pins are drawn from `pinMarkerSvg`, stamps from the catalogue's thumbnail; both are images, so
 * `drawLegend` draws what has LOADED and `renderLegendPng` / `preloadLegendImages` wait for them
 * first (a stamp whose thumbnail fails is simply skipped). Browser only (Image, canvas). */
import { apiUrl } from '../../api/client';
import { pinMarkerSvg } from '../core/atlas/pinGlyphPaths';
import type { LegendModel, LegendSwatch } from '../core/legend/legend';
import { DISPLAY_FONT } from '../../theme/editorTokens';

export type LegendTheme = 'light' | 'dark' | 'parchment';

export interface LegendDrawOptions {
  /** Multiplies every size (2 = a crisp print). Default 1. */
  scale?: number;
  theme?: LegendTheme;
  /** Default "Legend". */
  title?: string;
  /** Logical px (before `scale`). Default 300. */
  maxWidth?: number;
  /** A stamp's thumbnail URL; default the editor-asset thumb endpoint (generated `gen:` props
   * have none and are skipped unless this supplies one). */
  thumbUrl?: (assetId: string) => string | null | undefined;
}

interface Palette {
  bg: string;
  border: string;
  ink: string;
  muted: string;
  rule: string;
}

const PALETTES: Record<LegendTheme, Palette> = {
  light: { bg: 'rgba(251,248,242,0.96)', border: 'rgba(60,58,74,0.18)', ink: '#24211c', muted: '#6f6a61', rule: 'rgba(60,58,74,0.14)' },
  dark: { bg: 'rgba(28,26,35,0.94)', border: 'rgba(255,255,255,0.14)', ink: '#f1ede6', muted: '#a8a197', rule: 'rgba(255,255,255,0.10)' },
  parchment: { bg: '#efe4c9', border: '#5b4630', ink: '#3b2a1a', muted: '#6e5a40', rule: 'rgba(91,70,48,0.45)' },
};

const UI_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

// Logical metrics (x scale).
const M = { pad: 14, titleSize: 15, titleGap: 8, headSize: 10, headGap: 4, headTop: 8, labelSize: 12, row: 21, swW: 30, swH: 16, swGap: 9, countGap: 10, minW: 168 };

// ------------------------------------------------------------------------------ images

const images = new Map<string, { img: HTMLImageElement; state: 'loading' | 'ok' | 'error'; done: Promise<void> }>();

function loadImage(url: string): Promise<void> {
  const hit = images.get(url);
  if (hit) return hit.done;
  const img = new Image();
  if (!url.startsWith('data:')) img.crossOrigin = 'anonymous';
  img.decoding = 'async';
  const entry = { img, state: 'loading' as 'loading' | 'ok' | 'error', done: Promise.resolve() };
  entry.done = new Promise<void>((resolve) => {
    img.onload = () => {
      entry.state = 'ok';
      resolve();
    };
    img.onerror = () => {
      entry.state = 'error';
      resolve();
    };
  });
  img.src = url;
  images.set(url, entry);
  return entry.done;
}

function loaded(url: string | null): HTMLImageElement | null {
  if (!url) return null;
  const e = images.get(url);
  return e && e.state === 'ok' ? e.img : null;
}

/** The pin marker as a data URL (also used by the React card). */
export function pinSwatchUrl(colour: string, glyph: Parameters<typeof pinMarkerSvg>[1], px = 48): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(pinMarkerSvg(colour, glyph, px))}`;
}

/** A stamp's thumbnail URL (null = none to show). */
export function stampSwatchUrl(assetId: string, opts: Pick<LegendDrawOptions, 'thumbUrl'> = {}): string | null {
  if (opts.thumbUrl) return opts.thumbUrl(assetId) ?? null;
  if (assetId.startsWith('gen:')) return null;
  return `${apiUrl(`/editor-assets/${encodeURIComponent(assetId)}/thumb`)}?size=96`;
}

function swatchUrl(w: LegendSwatch, opts: LegendDrawOptions): string | null {
  if (w.kind === 'pin') return pinSwatchUrl(w.colour, w.glyph);
  if (w.kind === 'stamp') return stampSwatchUrl(w.assetId, opts);
  return null;
}

/** Load every pin / stamp image the model needs (errors are swallowed - that swatch is skipped). */
export async function preloadLegendImages(model: LegendModel, opts: LegendDrawOptions = {}): Promise<void> {
  const urls = new Set<string>();
  for (const s of model.sections)
    for (const e of s.entries) {
      const u = swatchUrl(e.swatch, opts);
      if (u) urls.add(u);
    }
  await Promise.all([...urls].map(loadImage));
}

// ------------------------------------------------------------------------------ swatches

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function shade(hex: string, k: number): string {
  const m = /^#?([0-9a-f]{6})/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const f = (v: number) => Math.round(Math.min(255, Math.max(0, k < 0 ? v * (1 + k) : v + (255 - v) * k)));
  return `#${((f((n >> 16) & 255) << 16) | (f((n >> 8) & 255) << 8) | f(n & 255)).toString(16).padStart(6, '0')}`;
}

/** One swatch into the box (x, y, w, h) - ctx px. `s` = the scale the line widths use. */
export function drawLegendSwatch(ctx: CanvasRenderingContext2D, w: LegendSwatch, x: number, y: number, bw: number, bh: number, s = 1, opts: LegendDrawOptions = {}): void {
  ctx.save();
  const cy = y + bh / 2;
  switch (w.kind) {
    case 'fill': {
      const inset = 1.5 * s;
      roundRect(ctx, x + inset, y + inset, bw - inset * 2, bh - inset * 2, 3 * s);
      ctx.globalAlpha = Math.max(0.12, w.opacity ?? 1);
      ctx.fillStyle = w.colour;
      ctx.fill();
      ctx.globalAlpha = 1;
      if (w.border) {
        ctx.strokeStyle = w.border;
        ctx.lineWidth = 1.5 * s;
        ctx.setLineDash(w.borderStyle === 'dashed' ? [4 * s, 2.5 * s] : w.borderStyle === 'dotted' ? [1.2 * s, 2 * s] : []);
        ctx.stroke();
      }
      break;
    }
    case 'line': {
      const lw = Math.min(6, Math.max(1, w.width)) * s;
      const x0 = x + 2 * s;
      const x1 = x + bw - 2 * s;
      const path = () => {
        ctx.beginPath();
        if (w.style === 'stream') {
          // A gentle wave reads as water.
          for (let i = 0; i <= 12; i++) {
            const px = x0 + ((x1 - x0) * i) / 12;
            const py = cy + Math.sin((i / 12) * Math.PI * 2) * 2.5 * s;
            if (i) ctx.lineTo(px, py);
            else ctx.moveTo(px, py);
          }
        } else {
          ctx.moveTo(x0, cy);
          ctx.lineTo(x1, cy);
        }
      };
      ctx.lineCap = w.dash && w.dash[0] <= 2 ? 'round' : 'butt';
      ctx.lineJoin = 'round';
      if (w.style === 'outlined' || w.style === 'road' || w.style === 'wall') {
        path();
        ctx.strokeStyle = shade(w.colour, -0.45);
        ctx.lineWidth = lw + 2 * s;
        ctx.stroke();
      }
      path();
      ctx.setLineDash(w.dash ? w.dash.map((d) => d * s) : []);
      ctx.strokeStyle = w.colour;
      ctx.lineWidth = w.style === 'double' ? lw * 0.4 : lw;
      if (w.style === 'double') {
        ctx.translate(0, -lw * 0.45);
        ctx.stroke();
        ctx.translate(0, lw * 0.9);
        ctx.stroke();
      } else ctx.stroke();
      ctx.setLineDash([]);
      if (w.style === 'cliff' || w.style === 'hash') {
        // Hachures under the line.
        ctx.lineWidth = 1 * s;
        ctx.beginPath();
        for (let px = x0 + 2 * s; px < x1; px += 4 * s) {
          ctx.moveTo(px, cy + lw / 2);
          ctx.lineTo(px - 1.5 * s, cy + lw / 2 + 3.5 * s);
        }
        ctx.stroke();
      } else if (w.style === 'cobble' || w.style === 'wall') {
        ctx.strokeStyle = shade(w.colour, -0.5);
        ctx.lineWidth = 0.8 * s;
        ctx.beginPath();
        for (let px = x0 + 4 * s; px < x1; px += 5 * s) {
          ctx.moveTo(px, cy - lw / 2);
          ctx.lineTo(px, cy + lw / 2);
        }
        ctx.stroke();
      }
      break;
    }
    case 'pin': {
      const img = loaded(swatchUrl(w, opts));
      const size = Math.min(bh + 4 * s, (w.size ?? 18) * s);
      if (img) ctx.drawImage(img, x + (bw - size) / 2, y + (bh - size) / 2 - 1 * s, size, size);
      else {
        ctx.fillStyle = w.colour;
        ctx.beginPath();
        ctx.arc(x + bw / 2, cy, size * 0.32, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case 'stamp': {
      const img = loaded(swatchUrl(w, opts));
      if (img && img.naturalWidth > 0) {
        const k = Math.min(bw / img.naturalWidth, (bh + 4 * s) / img.naturalHeight);
        const dw = img.naturalWidth * k;
        const dh = img.naturalHeight * k;
        ctx.drawImage(img, x + (bw - dw) / 2, y + (bh - dh) / 2, dw, dh);
      }
      break;
    }
  }
  ctx.restore();
}

// ------------------------------------------------------------------------------ layout

interface Row {
  kind: 'head' | 'entry' | 'more';
  text: string;
  count?: string;
  swatch?: LegendSwatch;
}

interface Layout {
  width: number;
  height: number;
  rows: Row[];
  labelMax: number;
  countW: number;
}

const fontTitle = (t: LegendTheme, s: number) => (t === 'parchment' ? `600 ${M.titleSize * 1.25 * s}px ${DISPLAY_FONT}` : `600 ${M.titleSize * s}px ${UI_FONT}`);
const fontHead = (t: LegendTheme, s: number) => (t === 'parchment' ? `italic ${M.headSize * 1.2 * s}px ${DISPLAY_FONT}` : `600 ${M.headSize * s}px ${UI_FONT}`);
const fontLabel = (t: LegendTheme, s: number) => (t === 'parchment' ? `${M.labelSize * 1.08 * s}px ${DISPLAY_FONT}` : `${M.labelSize * s}px ${UI_FONT}`);
const fontCount = (t: LegendTheme, s: number) => (t === 'parchment' ? `${M.labelSize * 0.95 * s}px ${DISPLAY_FONT}` : `${M.labelSize * 0.9 * s}px ${UI_FONT}`);

function rowsOf(model: LegendModel, theme: LegendTheme): Row[] {
  const rows: Row[] = [];
  for (const sec of model.sections) {
    rows.push({ kind: 'head', text: theme === 'parchment' ? sec.title : sec.title.toUpperCase() });
    for (const e of sec.entries) rows.push({ kind: 'entry', text: e.label, swatch: e.swatch, ...(e.count && e.count > 1 ? { count: e.count.toLocaleString() } : {}) });
    if (sec.more) rows.push({ kind: 'more', text: `+ ${sec.more} more` });
  }
  if (!rows.length) rows.push({ kind: 'more', text: 'Nothing to list here yet' });
  return rows;
}

function layout(ctx: CanvasRenderingContext2D, model: LegendModel, opts: LegendDrawOptions): Layout {
  const s = opts.scale ?? 1;
  const theme = opts.theme ?? 'light';
  const maxW = (opts.maxWidth ?? 300) * s;
  const rows = rowsOf(model, theme);
  ctx.save();
  ctx.font = fontTitle(theme, s);
  let need = ctx.measureText(opts.title ?? 'Legend').width + M.pad * 2 * s;
  ctx.font = fontCount(theme, s);
  let countW = 0;
  for (const r of rows) if (r.count) countW = Math.max(countW, ctx.measureText(r.count).width);
  for (const r of rows) {
    ctx.font = r.kind === 'head' ? fontHead(theme, s) : fontLabel(theme, s);
    const tw = ctx.measureText(r.text).width;
    const w = r.kind === 'entry' ? M.pad * 2 * s + (M.swW + M.swGap) * s + tw + (countW ? M.countGap * s + countW : 0) : M.pad * 2 * s + tw;
    need = Math.max(need, w);
  }
  ctx.restore();
  const width = Math.ceil(Math.min(maxW, Math.max(M.minW * s, need)));
  let height = M.pad * s + M.titleSize * (theme === 'parchment' ? 1.6 : 1.3) * s + M.titleGap * s;
  for (const r of rows) height += r.kind === 'head' ? (M.headTop + M.headSize * 1.3 + M.headGap) * s : M.row * s;
  height += M.pad * s * 0.8;
  if (theme === 'parchment') height += 4 * s;
  const labelMax = width - M.pad * 2 * s - (M.swW + M.swGap) * s - (countW ? M.countGap * s + countW : 0);
  return { width, height: Math.ceil(height), rows, labelMax, countW };
}

function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= max) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo).trimEnd()}…`;
}

let scratch: CanvasRenderingContext2D | null = null;
function scratchCtx(): CanvasRenderingContext2D {
  if (scratch) return scratch;
  const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : Object.assign(document.createElement('canvas'), { width: 1, height: 1 });
  scratch = c.getContext('2d') as CanvasRenderingContext2D;
  return scratch;
}

/** The legend's size in ctx px (logical size x scale). */
export function measureLegend(model: LegendModel, opts: LegendDrawOptions = {}): { width: number; height: number } {
  const l = layout(scratchCtx(), model, opts);
  return { width: l.width, height: l.height };
}

// ------------------------------------------------------------------------------ draw

/** Draw the legend with its top-left at (x, y), ctx px. Images not yet loaded are left out (await
 * `preloadLegendImages` first). Returns the size drawn. */
export function drawLegend(ctx: CanvasRenderingContext2D, model: LegendModel, x: number, y: number, opts: LegendDrawOptions = {}): { width: number; height: number } {
  const s = opts.scale ?? 1;
  const theme = opts.theme ?? 'light';
  const pal = PALETTES[theme];
  const l = layout(ctx, model, opts);
  const { width: W, height: H } = l;
  ctx.save();

  // Box.
  if (theme === 'parchment') {
    const g = ctx.createRadialGradient(x + W / 2, y + H / 2, Math.min(W, H) * 0.2, x + W / 2, y + H / 2, Math.max(W, H) * 0.75);
    g.addColorStop(0, '#f3ead3');
    g.addColorStop(1, '#e4d5b2');
    ctx.fillStyle = g;
    ctx.fillRect(x, y, W, H);
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.6 * s;
    ctx.strokeRect(x + 2 * s, y + 2 * s, W - 4 * s, H - 4 * s);
    ctx.lineWidth = 0.7 * s;
    ctx.strokeRect(x + 5.5 * s, y + 5.5 * s, W - 11 * s, H - 11 * s);
  } else {
    roundRect(ctx, x + 0.5 * s, y + 0.5 * s, W - s, H - s, 10 * s);
    ctx.fillStyle = pal.bg;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1 * s;
    ctx.stroke();
  }

  // Title.
  let cy = y + M.pad * s + (theme === 'parchment' ? 2 * s : 0);
  const title = opts.title ?? 'Legend';
  ctx.fillStyle = pal.ink;
  ctx.textBaseline = 'top';
  ctx.font = fontTitle(theme, s);
  if (theme === 'parchment') {
    ctx.textAlign = 'center';
    ctx.fillText(title, x + W / 2, cy);
    cy += M.titleSize * 1.6 * s;
    // A short rule with a diamond under the title.
    const mid = x + W / 2;
    const half = Math.min(W * 0.3, 70 * s);
    ctx.strokeStyle = pal.rule;
    ctx.lineWidth = 0.8 * s;
    ctx.beginPath();
    ctx.moveTo(mid - half, cy);
    ctx.lineTo(mid - 5 * s, cy);
    ctx.moveTo(mid + 5 * s, cy);
    ctx.lineTo(mid + half, cy);
    ctx.stroke();
    ctx.fillStyle = pal.border;
    ctx.beginPath();
    ctx.moveTo(mid, cy - 2.5 * s);
    ctx.lineTo(mid + 3 * s, cy);
    ctx.lineTo(mid, cy + 2.5 * s);
    ctx.lineTo(mid - 3 * s, cy);
    ctx.closePath();
    ctx.fill();
    ctx.textAlign = 'left';
  } else {
    ctx.textAlign = 'left';
    ctx.fillText(title, x + M.pad * s, cy);
    cy += M.titleSize * 1.3 * s;
  }
  cy += M.titleGap * s;

  const left = x + M.pad * s;
  const right = x + W - M.pad * s;
  for (const r of l.rows) {
    if (r.kind === 'head') {
      cy += M.headTop * s;
      ctx.font = fontHead(theme, s);
      ctx.fillStyle = pal.muted;
      ctx.textBaseline = 'top';
      if (theme !== 'parchment' && 'letterSpacing' in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${0.6 * s}px`;
      ctx.fillText(fit(ctx, r.text, right - left), left, cy);
      if ('letterSpacing' in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '0px';
      cy += (M.headSize * 1.3 + M.headGap) * s;
      continue;
    }
    const rowH = M.row * s;
    const mid = cy + rowH / 2;
    if (r.kind === 'more') {
      ctx.font = `italic ${fontLabel(theme, s)}`;
      ctx.fillStyle = pal.muted;
      ctx.textBaseline = 'middle';
      ctx.fillText(fit(ctx, r.text, right - left), left + (M.swW + M.swGap) * s, mid);
      cy += rowH;
      continue;
    }
    if (r.swatch) drawLegendSwatch(ctx, r.swatch, left, mid - (M.swH * s) / 2, M.swW * s, M.swH * s, s, opts);
    ctx.font = fontLabel(theme, s);
    ctx.fillStyle = pal.ink;
    ctx.textBaseline = 'middle';
    ctx.fillText(fit(ctx, r.text, l.labelMax), left + (M.swW + M.swGap) * s, mid);
    if (r.count) {
      ctx.font = fontCount(theme, s);
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'right';
      ctx.fillText(r.count, right, mid);
      ctx.textAlign = 'left';
    }
    cy += rowH;
  }
  ctx.restore();
  return { width: W, height: H };
}

/** The legend as a PNG (transparent outside the card for light / dark). Waits for the images. */
export async function renderLegendPng(model: LegendModel, opts: LegendDrawOptions = {}): Promise<Blob> {
  await preloadLegendImages(model, opts);
  // Fonts the canvas will use (the display serif is a system font; this only waits if a web font
  // of that name is still loading).
  try {
    await document.fonts?.ready;
  } catch {
    // no FontFaceSet - draw with what there is
  }
  const { width, height } = measureLegend(model, opts);
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(width, height);
    const ctx = c.getContext('2d') as unknown as CanvasRenderingContext2D;
    drawLegend(ctx, model, 0, 0, opts);
    return c.convertToBlob({ type: 'image/png' });
  }
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d')!;
  drawLegend(ctx, model, 0, 0, opts);
  return new Promise<Blob>((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('The legend could not be encoded.'))), 'image/png'));
}
