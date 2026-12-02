/** Plan 12 S9 (F18, "living atlas"): drifting cloud shadows and a faint shimmer on open water over
 * the Atlas map in Present mode. Off by default; meant to read like a printed map that breathes,
 * never a screensaver - every strand is a few percent of alpha and moves a few px a second.
 *
 *   root          (SCREEN space: put it in a container with an identity transform, above the map
 *   │              background and below pins / labels - everything is placed from `place()`)
 *   ├─ waterMask   the water mask as alpha (a sprite mask: in the display list, never drawn)
 *   ├─ water       masked by waterMask - two glint strands
 *   └─ clouds      two cloud strands (big slow shadows + stretched faster wisps)
 *
 * Every strand is a PAIR of TilingSprites one octave apart (world period P and 2P), crossfaded by
 * the zoom, so the pattern's SCREEN size stays within one octave of its target at any zoom: deep
 * zoom never shows gigantic blurry blobs, zoomed out never shimmers. Each sprite's tiles are
 * anchored to the WORLD (they pan and zoom with the map) and its rect is the map rect clipped to
 * the viewport, which is also what clips the clouds to the map. The drift is a phase in tile
 * units (constant screen speed whatever the zoom), wrapped every frame so the tile offset never
 * grows large enough to cost float precision in the shader.
 *
 * Textures come from module-level CPU canvases built once (livingNoise.ts); after a context loss
 * the scene makes a new layer and the textures are re-uploaded from those canvases. `place` and
 * `tick` allocate nothing. */
import { CanvasSource, Container, Sprite, Texture, TilingSprite } from 'pixi.js';
import { cloudShadowTile, waterGlintTile } from './livingNoise';

/** screen = world * (sx, sy) + (x, y). */
export interface LivingPlacement { sx: number; sy: number; x: number; y: number }

type TileName = 'cloudBig' | 'cloudWisp' | 'glint';

interface StrandSpec {
  tile: TileName;
  /** Target screen period of the tile (px): the pair spans [target / 2, target * 2). */
  screenPeriod: number;
  /** Tile stretch along its own x axis (1 = round). */
  stretch: number;
  /** Tile rotation (radians, Pixi's clockwise-on-screen). */
  rotation: number;
  /** Drift in tile periods per second, along the tile's own axes. */
  du: number;
  dv: number;
  alpha: number;
  /** Optional slow breathing of the alpha: depth (0..1) and period (ms). */
  pulseDepth: number;
  pulseMs: number;
  water: boolean;
}

/** Fixed wind (screen-ish direction, the map's +x is east): from the west-south-west. */
const WIND = Math.atan2(-0.42, 0.91);

/** Tuning. Totals: clouds peak ~0.18 where both strands overlap, ~0.13 typically; water ~0.06-0.12
 * on the brightest crossing ridges, ~0 between them. */
const STRANDS: readonly StrandSpec[] = [
  // Big, slow cloud shadows: ~5 px/s at the target size.
  { tile: 'cloudBig', screenPeriod: 1400, stretch: 1.15, rotation: WIND, du: 0.0036, dv: 0, alpha: 0.13, pulseDepth: 0, pulseMs: 1, water: false },
  // Thinner wisps, stretched along the wind, a little faster and a little off its line.
  { tile: 'cloudWisp', screenPeriod: 620, stretch: 1.9, rotation: WIND + 0.12, du: 0.012, dv: 0.0015, alpha: 0.055, pulseDepth: 0, pulseMs: 1, water: false },
  // Glints: two nets drifting against each other so their crossings shimmer. Screen periods kept
  // >= the 256 px tile so the thin ridges are never minified (no mipmaps, no sparkle-aliasing).
  { tile: 'glint', screenPeriod: 560, stretch: 1, rotation: 0.35, du: 0.009, dv: 0.004, alpha: 0.075, pulseDepth: 0.3, pulseMs: 7300, water: true },
  { tile: 'glint', screenPeriod: 760, stretch: 1.3, rotation: 2.2, du: -0.006, dv: 0.0045, alpha: 0.055, pulseDepth: 0.35, pulseMs: 11900, water: true },
];

const TILE_SIZE = 256;
const TILE_SEEDS: Record<TileName, number> = { cloudBig: 11, cloudWisp: 23, glint: 5 };

// ------------------------------------------------------------------------------ CPU tiles

const canvases = new Map<TileName, HTMLCanvasElement>();

/** The CPU copy of a tile, built once per page (it survives context losses). */
function tileCanvas(name: TileName): HTMLCanvasElement | null {
  const hit = canvases.get(name);
  if (hit) return hit;
  if (typeof document === 'undefined') return null;
  const bytes = name === 'glint' ? waterGlintTile(TILE_SIZE, TILE_SEEDS[name]) : cloudShadowTile(TILE_SIZE, TILE_SEEDS[name]);
  const c = document.createElement('canvas');
  c.width = c.height = TILE_SIZE;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(bytes), TILE_SIZE, TILE_SIZE), 0, 0);
  canvases.set(name, c);
  return c;
}

// ------------------------------------------------------------------------------ the layer

interface Strand {
  spec: StrandSpec;
  cos: number;
  sin: number;
  /** [finer octave, coarser octave]. */
  sprites: [TilingSprite, TilingSprite];
  /** World period of each sprite this frame (px) and its crossfade weight. */
  period: [number, number];
  weight: [number, number];
}

export class LivingAtlasLayer {
  readonly root = new Container();
  private readonly water = new Container();
  private readonly clouds = new Container();
  private readonly textures: Texture[] = [];
  private readonly strands: Strand[] = [];
  private waterMask: Sprite | null = null;
  private world = { width: 0, height: 0 };
  private placement: LivingPlacement = { sx: 1, sy: 1, x: 0, y: 0 };
  private viewport = { width: 0, height: 0 };
  private nowMs = 0;
  private placed = false;
  private destroyed = false;

  constructor() {
    this.root.eventMode = 'none';
    this.root.interactiveChildren = false;
    this.water.visible = false;
    this.root.addChild(this.water, this.clouds);
    const byTile = new Map<TileName, Texture>();
    for (const spec of STRANDS) {
      let tex = byTile.get(spec.tile);
      if (!tex) {
        const c = tileCanvas(spec.tile);
        tex = c ? new Texture({ source: new CanvasSource({ resource: c, scaleMode: 'linear', addressMode: 'repeat' }) }) : Texture.EMPTY;
        if (c) this.textures.push(tex);
        byTile.set(spec.tile, tex);
      }
      const make = (): TilingSprite => {
        const s = new TilingSprite({ texture: tex, width: 1, height: 1 });
        s.tileRotation = spec.rotation;
        s.alpha = 0;
        s.visible = false;
        return s;
      };
      const strand: Strand = {
        spec,
        cos: Math.cos(spec.rotation),
        sin: Math.sin(spec.rotation),
        sprites: [make(), make()],
        period: [1, 2],
        weight: [1, 0],
      };
      (spec.water ? this.water : this.clouds).addChild(strand.sprites[0], strand.sprites[1]);
      this.strands.push(strand);
    }
    this.root.visible = false;
    this.root.alpha = 0;
  }

  /** The water mask: a 1:N grayscale image (255 = open water) covering `world` (the map's canvas
   * size; it is stretched over it). Null = clouds only. Converted to alpha once, here. */
  setWater(img: (CanvasImageSource & { width: number; height: number }) | null, world: { width: number; height: number }): void {
    if (this.destroyed) return;
    this.world = { width: world.width, height: world.height };
    if (this.waterMask) {
      this.water.mask = null;
      this.waterMask.destroy(true);
      this.waterMask = null;
    }
    this.water.visible = false;
    if (!img || !img.width || !img.height || typeof document === 'undefined') {
      this.update();
      return;
    }
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height);
    const px = d.data;
    for (let i = 0; i < px.length; i += 4) {
      const water = px[i];
      px[i] = px[i + 1] = px[i + 2] = 255;
      px[i + 3] = water;
    }
    ctx.putImageData(d, 0, 0);
    const sprite = new Sprite(new Texture({ source: new CanvasSource({ resource: c, scaleMode: 'linear' }) }));
    sprite.eventMode = 'none';
    // In the display list so its transform updates; as a mask it is not drawn itself.
    this.root.addChildAt(sprite, 0);
    this.water.mask = sprite;
    this.waterMask = sprite;
    this.water.visible = true;
    this.update();
  }

  /** Where the map is on screen this frame, and the viewport (screen px). */
  place(p: LivingPlacement, viewport: { width: number; height: number }): void {
    const q = this.placement;
    q.sx = p.sx;
    q.sy = p.sy;
    q.x = p.x;
    q.y = p.y;
    this.viewport.width = viewport.width;
    this.viewport.height = viewport.height;
    this.placed = true;
    this.update();
  }

  /** Advance to `nowMs` (performance.now()). Only tile offsets and alphas change. */
  tick(nowMs: number): void {
    this.nowMs = nowMs;
    this.update();
  }

  /** Fade the whole effect in / out (0..1). */
  set strength(v: number) {
    const a = v < 0 ? 0 : v > 1 ? 1 : v;
    this.root.alpha = a;
    this.root.visible = a > 0.001;
  }

  get strength(): number {
    return this.root.alpha;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.water.mask = null;
    this.waterMask?.destroy(true); // its canvas is ours alone
    this.waterMask = null;
    this.root.destroy({ children: true });
    // Destroys the GPU copies only; the CPU canvases stay cached for the next layer.
    for (const t of this.textures) t.destroy(true);
    this.textures.length = 0;
  }

  // ---------------------------------------------------------------------------- internals

  private update(): void {
    if (this.destroyed || !this.placed) return;
    const { sx, sy, x, y } = this.placement;
    const W = this.world.width;
    const H = this.world.height;
    // The map rect on screen, clipped to the viewport.
    const mx0 = x;
    const my0 = y;
    const mx1 = x + W * sx;
    const my1 = y + H * sy;
    const rx0 = Math.max(0, Math.min(mx0, mx1));
    const ry0 = Math.max(0, Math.min(my0, my1));
    const rx1 = Math.min(this.viewport.width, Math.max(mx0, mx1));
    const ry1 = Math.min(this.viewport.height, Math.max(my0, my1));
    const rw = rx1 - rx0;
    const rh = ry1 - ry0;
    const empty = !(rw > 0 && rh > 0 && W > 0 && H > 0 && sx > 0 && sy > 0);
    this.clouds.visible = !empty;
    this.water.visible = !empty && !!this.waterMask;
    if (empty) return;

    if (this.waterMask) {
      this.waterMask.position.set(mx0, my0);
      this.waterMask.width = W * sx;
      this.waterMask.height = H * sy;
    }

    const zoom = Math.sqrt(sx * sy);
    const t = this.nowMs / 1000;
    for (const strand of this.strands) {
      const spec = strand.spec;
      if (spec.water && !this.waterMask) continue;
      // Octave pair: world period 2^k and 2^(k+1) around the target, linear crossfade.
      const f = Math.log2(spec.screenPeriod / zoom);
      const k = Math.floor(f);
      const frac = f - k;
      strand.period[0] = Math.pow(2, k);
      strand.period[1] = strand.period[0] * 2;
      strand.weight[0] = 1 - frac;
      strand.weight[1] = frac;
      const pulse = spec.pulseDepth > 0 ? 1 - spec.pulseDepth * 0.5 * (1 + Math.sin((this.nowMs / spec.pulseMs) * Math.PI * 2)) : 1;
      for (let i = 0; i < 2; i++) {
        const sprite = strand.sprites[i];
        const a = spec.alpha * strand.weight[i] * pulse;
        if (a < 0.002) {
          sprite.visible = false;
          continue;
        }
        sprite.visible = true;
        sprite.alpha = a;
        sprite.position.set(rx0, ry0);
        sprite.width = rw;
        sprite.height = rh;
        // Tile period on screen along each tile axis (px).
        const pw = strand.period[i];
        const px = pw * sx * spec.stretch;
        const py = pw * sy;
        sprite.tileScale.set(px / TILE_SIZE, py / TILE_SIZE);
        // The tile's origin: the world origin on screen (sprite-local), plus the drift phase.
        // The phase is in tile units and depends on time ONLY - never on which slot of the pair
        // the sprite is in - so when the zoom crosses an octave and the coarse sprite becomes the
        // fine one (same world period, full weight) nothing moves. It also keeps the screen speed
        // zoom-independent (the coarse half drifts twice as fast on screen: a touch of parallax).
        const phaseU = t * spec.du;
        const phaseV = t * spec.dv;
        const ox = mx0 - rx0;
        const oy = my0 - ry0;
        // Decompose onto the (rotated, scaled) tile axes, add the phase, wrap to one tile.
        const c = strand.cos;
        const s = strand.sin;
        let u = (ox * c + oy * s) / px + phaseU;
        let v = (-ox * s + oy * c) / py + phaseV;
        u -= Math.floor(u);
        v -= Math.floor(v);
        const lu = u * px;
        const lv = v * py;
        sprite.tilePosition.set(lu * c - lv * s, lu * s + lv * c);
      }
    }
  }
}
