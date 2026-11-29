/** Pin marker bitmaps (Phase 8): the teardrop + glyph from core/atlas/pinGlyphPaths.ts (the same
 * art the Atlas viewer draws), rasterised ONCE per look into a 256² canvas with its outline, drop
 * shadow and badges baked in, and shared by every pin with that look. Mipmapped, so a marker drawn
 * at its ~40 px screen size stays crisp and smooth at every zoom (it never scales with the map).
 *
 * Variants: `ok` (filled, white glyph), `unlinked` (hollow and dashed: link me), `missing` (a red
 * "!" badge: the linked entity is gone), plus a lock badge for GM-only, a halo for the selected
 * pin, and `ghost` (the next pin, translucent). */
import { CanvasSource, Texture } from 'pixi.js';
import { PIN_GLYPH_PATHS, PIN_HEAD, PIN_TEARDROP_PATH, pinGlyphTransform, shadeHex } from '../core/atlas/pinGlyphPaths';
import type { PinGlyph } from '../core/document/pins';

/** Canvas px per viewBox unit. */
const K = 8;
/** Padding around the 24-unit marker (units) for the shadow, halo and badges. */
export const MARKER_PAD = 4;
/** Canvas side in units / px. */
export const MARKER_UNITS = 24 + 2 * MARKER_PAD;
export const MARKER_TEX_PX = MARKER_UNITS * K;
/** Sprite anchor = the tip (12, 23) in the padded box. */
export const MARKER_ANCHOR = { x: (12 + MARKER_PAD) / MARKER_UNITS, y: (23 + MARKER_PAD) / MARKER_UNITS };

export type MarkerState = 'ok' | 'unlinked' | 'missing';

export interface MarkerLook {
  colour: string;
  glyph: PinGlyph;
  state: MarkerState;
  gm: boolean;
  selected: boolean;
}

export const markerKey = (l: MarkerLook): string => `${l.colour}|${l.glyph}|${l.state}|${l.gm ? 1 : 0}|${l.selected ? 1 : 0}`;

const paths = new Map<string, Path2D>();
function path(d: string): Path2D {
  let p = paths.get(d);
  if (!p) paths.set(d, (p = new Path2D(d)));
  return p;
}

/** Draw a marker into a fresh canvas (CPU copy; survives context loss). */
export function drawMarker(look: MarkerLook): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = MARKER_TEX_PX;
  const ctx = c.getContext('2d')!;
  ctx.setTransform(K, 0, 0, K, MARKER_PAD * K, MARKER_PAD * K);
  const tear = path(PIN_TEARDROP_PATH);
  const { colour } = look;
  const rim = shadeHex(colour, 0.38);
  const { cx, cy } = PIN_HEAD;

  if (look.selected) {
    // Halo: a soft glow ring around the head.
    ctx.save();
    ctx.shadowColor = 'rgba(79,195,247,0.9)';
    ctx.shadowBlur = 2.2 * K;
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#4fc3f7';
    ctx.beginPath();
    ctx.arc(cx, cy, 10.2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // White outline under everything, carrying the drop shadow (crisp on any terrain).
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 2.4 * K;
  ctx.shadowOffsetY = 1.1 * K;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2.4;
  ctx.strokeStyle = look.state === 'unlinked' ? 'rgba(255,255,255,0.85)' : '#ffffff';
  ctx.stroke(tear);
  ctx.restore();

  if (look.state === 'unlinked') {
    ctx.fillStyle = 'rgba(255,255,255,0.94)';
    ctx.fill(tear);
    ctx.save();
    ctx.setLineDash([2.1, 1.5]);
    ctx.lineWidth = 1.3;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = colour;
    ctx.stroke(tear);
    ctx.restore();
  } else {
    const g = ctx.createLinearGradient(0, 1, 0, 23);
    g.addColorStop(0, shadeHex(colour, -0.22));
    g.addColorStop(0.55, colour);
    g.addColorStop(1, shadeHex(colour, 0.18));
    ctx.fillStyle = g;
    ctx.fill(tear);
    ctx.lineWidth = 0.9;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = rim;
    ctx.stroke(tear);
    // A faint top highlight on the head.
    ctx.save();
    ctx.clip(tear);
    const hl = ctx.createRadialGradient(cx - 2.5, cy - 4, 0.5, cx - 2.5, cy - 4, 7);
    hl.addColorStop(0, 'rgba(255,255,255,0.28)');
    hl.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = hl;
    ctx.fillRect(0, 0, 24, 24);
    ctx.restore();
  }

  // Glyph.
  const gp = PIN_GLYPH_PATHS[look.glyph] ?? PIN_GLYPH_PATHS.pin;
  ctx.save();
  ctx.transform(...pinGlyphTransform());
  ctx.fillStyle = look.state === 'unlinked' ? colour : '#ffffff';
  ctx.globalAlpha = look.state === 'missing' ? 0.75 : 1;
  ctx.fill(path(gp.d), gp.fillRule);
  ctx.restore();

  if (look.state === 'missing') badge(ctx, cx + 7.2, cy - 6.2, 4.1, '#d32f2f', (b) => {
    // "!"
    b.fillStyle = '#ffffff';
    b.beginPath();
    b.roundRect(-0.65, -2.6, 1.3, 3.4, 0.6);
    b.fill();
    b.beginPath();
    b.arc(0, 2.1, 0.75, 0, Math.PI * 2);
    b.fill();
  });
  if (look.gm) badge(ctx, cx - 7.4, cy + 5.4, 3.7, '#263238', (b) => {
    // A padlock.
    b.strokeStyle = '#ffffff';
    b.lineWidth = 0.8;
    b.beginPath();
    b.arc(0, -0.6, 1.25, Math.PI, 0);
    b.lineTo(1.25, 0.2);
    b.moveTo(-1.25, 0.2);
    b.lineTo(-1.25, -0.6);
    b.stroke();
    b.fillStyle = '#ffffff';
    b.beginPath();
    b.roundRect(-1.9, -0.1, 3.8, 2.6, 0.5);
    b.fill();
  });
  return c;
}

function badge(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string, glyph: (c: CanvasRenderingContext2D) => void): void {
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.4)';
  ctx.shadowBlur = 1.2 * K;
  ctx.shadowOffsetY = 0.4 * K;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(x, y, r - 0.75, 0, Math.PI * 2);
  ctx.fill();
  ctx.translate(x, y);
  glyph(ctx);
  ctx.restore();
}

/** Canvases per look (page lifetime, the CPU copy) and their textures (per Pixi build). */
export class MarkerCache {
  private canvases = new Map<string, HTMLCanvasElement>();
  private textures = new Map<string, Texture>();

  texture(look: MarkerLook): Texture {
    const k = markerKey(look);
    let t = this.textures.get(k);
    if (!t) {
      let c = this.canvases.get(k);
      if (!c) this.canvases.set(k, (c = drawMarker(look)));
      t = new Texture({ source: new CanvasSource({ resource: c, autoGenerateMipmaps: true, scaleMode: 'linear' }) });
      this.textures.set(k, t);
    }
    return t;
  }

  /** Drop the GPU textures (context loss / teardown); the canvases stay. */
  dropTextures(): void {
    for (const t of this.textures.values()) t.destroy(true);
    this.textures.clear();
  }

  get size(): number {
    return this.canvases.size;
  }
}
