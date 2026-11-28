/** Fog of war for the Pixi play map (parity L3), composited into ONE render texture.
 *
 * Tiers, as the retired Konva fog layer drew them: a full sheet of fog, the explored mask
 * erased down to FOG_EXPLORED_OPACITY (a 90x120 grid, bilinear-softened), the live
 * line-of-sight polygons erased completely, then the brush preview. The texture is rebuilt
 * only when one of its inputs changes identity (a token's vision moving, a stroke); otherwise
 * the GPU just draws one sprite. The offscreen scene is kept between rebuilds (its Graphics are
 * cleared and refilled), so a token drop does not allocate and destroy GPU geometry.
 * `erase` = destination-out, on WebGL and WebGPU alike. */
import { CanvasSource, Container, Graphics, RenderTexture, Sprite, Texture, type Renderer } from 'pixi.js';
import type { FogState } from '../../types/fog';
import { FOG_COLOR, FOG_DM_OPACITY, FOG_EXPLORED_OPACITY, FOG_PLAYER_OPACITY } from '../../types/fog';
import { decodeFogGrid } from '../../utils/fogMask';
import { imagePointsToStage, type BackgroundFit } from '../../utils/mapFit';
import type { StagePoint } from '../../utils/tokenDrag';

export interface FogBrushPreview {
  points: StagePoint[];
  radius: number;
  reveal: boolean;
}

/** Texels per stage px, capped so an 8K floor stays one <= 4096² texture. */
function rtScale(w: number, h: number): number {
  return Math.min(2, 4096 / Math.max(1, w, h));
}

export class FogLayer {
  readonly root = new Container();
  private sprite: Sprite | null = null;
  private rt: RenderTexture | null = null;
  private maskTexture: Texture | null = null;
  private maskFor: FogState | null = null;
  private last: {
    fog: FogState;
    fit: BackgroundFit;
    vision: readonly number[][];
    brush: FogBrushPreview | null;
  } | null = null;
  private renderer: Renderer | null = null;
  /** The offscreen scene rendered into `rt`, reused across rebuilds (see the header). */
  private scene: { root: Container; sheet: Graphics; mask: Sprite; vision: Graphics; brush: Graphics; sheetSize: string } | null = null;

  constructor() {
    this.root.eventMode = 'none';
  }

  attach(renderer: Renderer): void {
    this.renderer = renderer;
    this.last = null;
    // A new renderer (first attach, or after a lost context): GPU-side state starts over.
    this.scene?.root.destroy({ children: true });
    this.scene = null;
  }

  private getScene() {
    if (this.scene) return this.scene;
    const root = new Container();
    const sheet = new Graphics();
    const mask = new Sprite(Texture.EMPTY);
    mask.blendMode = 'erase';
    const vision = new Graphics();
    vision.blendMode = 'erase';
    const brush = new Graphics();
    root.addChild(sheet, mask, vision, brush);
    this.scene = { root, sheet, mask, vision, brush, sheetSize: '' };
    return this.scene;
  }

  set(fog: FogState, fit: BackgroundFit | null, vision: readonly number[][], brush: FogBrushPreview | null, playerPreview: boolean): void {
    this.root.alpha = playerPreview ? FOG_PLAYER_OPACITY : FOG_DM_OPACITY;
    const on = !!fit && fog.enabled && fog.cols > 0;
    this.root.visible = on;
    if (!on || !fit || !this.renderer) return;
    const l = this.last;
    if (l && l.fog === fog && l.fit === fit && l.vision === vision && l.brush === brush) return;
    this.last = { fog, fit, vision, brush };
    this.redraw(fog, fit, vision, brush);
  }

  private explored(fog: FogState): Texture | null {
    if (this.maskFor === fog) return this.maskTexture;
    this.maskTexture?.destroy(true);
    this.maskTexture = null;
    this.maskFor = fog;
    const grid = decodeFogGrid(fog);
    if (!grid) return null;
    const canvas = document.createElement('canvas');
    canvas.width = grid.cols;
    canvas.height = grid.rows;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const img = ctx.createImageData(grid.cols, grid.rows);
    const alpha = Math.round((1 - FOG_EXPLORED_OPACITY) * 255);
    let any = false;
    for (let i = 0; i < grid.cells.length; i++) {
      if (grid.cells[i]) {
        img.data[i * 4 + 3] = alpha;
        any = true;
      }
    }
    if (!any) return null;
    ctx.putImageData(img, 0, 0);
    this.maskTexture = new Texture({ source: new CanvasSource({ resource: canvas, scaleMode: 'linear' }) });
    return this.maskTexture;
  }

  private redraw(fog: FogState, fit: BackgroundFit, vision: readonly number[][], brush: FogBrushPreview | null): void {
    const renderer = this.renderer!;
    const w = fit.imageWidth * fit.scale;
    const h = fit.imageHeight * fit.scale;
    const k = rtScale(w, h);
    const rw = Math.max(1, Math.ceil(w * k));
    const rh = Math.max(1, Math.ceil(h * k));
    if (!this.rt || this.rt.width !== rw || this.rt.height !== rh) {
      this.rt?.destroy(true);
      this.rt = RenderTexture.create({ width: rw, height: rh, resolution: 1, scaleMode: 'linear' });
      this.sprite?.destroy();
      this.sprite = new Sprite(this.rt);
      this.root.addChild(this.sprite);
    }
    this.sprite!.position.set(fit.x, fit.y);
    this.sprite!.width = w;
    this.sprite!.height = h;

    // stage px -> texture px
    const tx = (x: number) => (x - fit.x) * k;
    const ty = (y: number) => (y - fit.y) * k;
    const scene = this.getScene();
    const size = `${rw}x${rh}`;
    if (scene.sheetSize !== size) {
      scene.sheet.clear().rect(0, 0, rw, rh).fill(FOG_COLOR);
      scene.sheetSize = size;
    }
    const mask = this.explored(fog);
    scene.mask.visible = !!mask;
    // Never leave it pointing at a texture explored() has just destroyed.
    scene.mask.texture = mask ?? Texture.EMPTY;
    if (mask) {
      scene.mask.width = rw;
      scene.mask.height = rh;
    }
    const g = scene.vision.clear();
    for (const poly of vision) {
      if (poly.length < 6) continue;
      const p = imagePointsToStage(poly, fit);
      const out: number[] = new Array(p.length);
      for (let i = 0; i < p.length; i += 2) {
        out[i] = tx(p[i]);
        out[i + 1] = ty(p[i + 1]);
      }
      g.poly(out, true).fill(0x000000);
    }
    const bg = scene.brush.clear();
    if (brush && brush.points.length) {
      for (const pt of brush.points) bg.circle((fit.x + pt.x * fit.scale - fit.x) * k, (fit.y + pt.y * fit.scale - fit.y) * k, brush.radius * fit.scale * k);
      bg.fill(brush.reveal ? 0x000000 : FOG_COLOR);
      bg.blendMode = brush.reveal ? 'erase' : 'normal';
    }
    renderer.render({ container: scene.root, target: this.rt!, clear: true, clearColor: [0, 0, 0, 0] });
  }

  destroy(): void {
    this.scene?.root.destroy({ children: true });
    this.scene = null;
    this.rt?.destroy(true);
    this.maskTexture?.destroy(true);
    this.root.destroy({ children: true });
  }
}
