/** Pin marker bitmaps for the Atlas viewer: the shared art (editor/core/atlas/pinGlyphPaths.ts)
 * rasterised with Canvas2D at the marker's exact SCREEN size x the renderer resolution, so a pin
 * is pixel-crisp at every zoom (it never scales with the map). One bitmap per
 * (colour, glyph, state, size, resolution), cached; the CPU canvas is kept so a context-loss
 * rebuild just re-uploads it. */
import { CanvasSource, Texture } from 'pixi.js';
import type { PinGlyph } from '../../../editor/core/document/pins';
import { PIN_GLYPH_PATHS, PIN_HEAD, PIN_TEARDROP_PATH, PIN_TIP, pinGlyphTransform, shadeHex } from '../../../editor/core/atlas/pinGlyphPaths';

export type PinVisualState = 'ok' | 'missing' | 'unlinked' | 'loading';

export interface MarkerBitmap {
  canvas: HTMLCanvasElement;
  /** Anchor (0..1) of the teardrop's tip inside the bitmap. */
  anchorX: number;
  anchorY: number;
  /** CSS px of the bitmap. */
  cssW: number;
  cssH: number;
}

const paths = new Map<string, Path2D>();
const path2d = (d: string): Path2D => {
  let p = paths.get(d);
  if (!p) {
    p = new Path2D(d);
    paths.set(d, p);
  }
  return p;
};

const MISSING_COLOUR = '#7c7570';
const WARN = '#e8a33a';

/** Draws one marker. `size` = CSS px of the 24-unit viewBox; `res` = device px per CSS px. */
export function drawMarker(colour: string, glyph: PinGlyph, state: PinVisualState, size: number, res: number): MarkerBitmap {
  const pad = Math.ceil(size * 0.22); // room for the drop shadow and the warning badge
  const cssW = size + pad * 2;
  const cssH = size + pad * 2;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(cssW * res);
  canvas.height = Math.ceil(cssH * res);
  const ctx = canvas.getContext('2d')!;
  const k = (size / 24) * res;
  const fill = state === 'missing' || state === 'unlinked' ? MISSING_COLOUR : colour;
  ctx.setTransform(k, 0, 0, k, pad * res, pad * res);

  // Body: soft drop shadow, a vertical sheen, a darker rim.
  const tear = path2d(PIN_TEARDROP_PATH);
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 2.4 * res;
  ctx.shadowOffsetY = 1.2 * res;
  ctx.fillStyle = fill;
  ctx.fill(tear);
  ctx.restore();
  const g = ctx.createLinearGradient(0, 1, 0, 23);
  g.addColorStop(0, 'rgba(255,255,255,0.28)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.04)');
  g.addColorStop(1, 'rgba(0,0,0,0.18)');
  ctx.fillStyle = g;
  ctx.fill(tear);
  ctx.lineWidth = 1.1;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = shadeHex(fill, 0.42);
  ctx.stroke(tear);
  // Inner ring around the head: reads as a medallion.
  ctx.beginPath();
  ctx.arc(PIN_HEAD.cx, PIN_HEAD.cy, PIN_HEAD.r - 1.6, 0, Math.PI * 2);
  ctx.lineWidth = 0.7;
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.stroke();

  // Glyph.
  const gp = PIN_GLYPH_PATHS[glyph] ?? PIN_GLYPH_PATHS.pin;
  const [a, b, c, d, e, f] = pinGlyphTransform();
  ctx.save();
  ctx.transform(a, b, c, d, e, f);
  ctx.fillStyle = state === 'loading' ? 'rgba(255,255,255,0.75)' : '#ffffff';
  ctx.fill(path2d(gp.d), gp.fillRule);
  ctx.restore();

  // Missing / unlinked: an amber "!" badge on the head's shoulder.
  if (state === 'missing' || state === 'unlinked') {
    const bx = 19.2;
    const by = 3.6;
    ctx.beginPath();
    ctx.arc(bx, by, 3.6, 0, Math.PI * 2);
    ctx.fillStyle = WARN;
    ctx.fill();
    ctx.lineWidth = 0.8;
    ctx.strokeStyle = '#5a3a08';
    ctx.stroke();
    ctx.fillStyle = '#2a1a00';
    ctx.fillRect(bx - 0.55, by - 2.2, 1.1, 2.6);
    ctx.fillRect(bx - 0.55, by + 1.0, 1.1, 1.1);
  }
  return { canvas, cssW, cssH, anchorX: (pad + (PIN_TIP.x / 24) * size) / cssW, anchorY: (pad + (PIN_TIP.y / 24) * size) / cssH };
}

/** Texture cache, per Application (cleared on teardown - the GPU side dies with the app). */
export class MarkerTextures {
  private bitmaps = new Map<string, MarkerBitmap>();
  private textures = new Map<string, Texture>();

  get(colour: string, glyph: PinGlyph, state: PinVisualState, size: number, res: number): { texture: Texture; bitmap: MarkerBitmap } {
    const key = `${colour}|${glyph}|${state}|${size}|${res}`;
    let bmp = this.bitmaps.get(key);
    if (!bmp) {
      bmp = drawMarker(colour, glyph, state, size, res);
      this.bitmaps.set(key, bmp);
    }
    let tex = this.textures.get(key);
    if (!tex) {
      tex = new Texture({ source: new CanvasSource({ resource: bmp.canvas, resolution: res, scaleMode: 'linear' }) });
      this.textures.set(key, tex);
    }
    return { texture: tex, bitmap: bmp };
  }

  /** Forget the GPU textures (the Application destroys them); the canvases stay for the rebuild. */
  forgetGpu(): void {
    this.textures.clear();
  }
}
