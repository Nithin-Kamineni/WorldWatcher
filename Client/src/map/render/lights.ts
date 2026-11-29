/** Floor lighting for the Pixi play map (Phase 7): ambient darkness over the floor with every
 * light cutting through it, walls and closed doors casting shadows. VISUAL only - fog / line of
 * sight stays the only sight rule (decided 2026-11-29).
 *
 * Everything is drawn in IMAGE px inside `root`, which carries the background fit (position +
 * scale), so lights, walls and the shadow polygons share the space they are stored in and the
 * light map is a pure function of stored data - it never changes on pan / zoom / window resize.
 *
 * The maths is shared with the map editor's preview: `editor/core/battle/lightMath.ts` (falloff,
 * flicker, the per-light polygon memo over `utils/visibility.ts`'s sweep) and `engine/lightMap.ts`
 * (light map render texture + the composite quad). Renders on demand: the light map is redrawn
 * only when an input changes identity, or every frame while a FLICKERING light is shown
 * (`animating`) - PlayMapView keeps its frame loop alive only then. */
import { Container, type Renderer } from 'pixi.js';
import type { DoorSegment, WallSegment } from '../../types/fog';
import type { FloorLighting } from '../../types/lighting';
import type { BackgroundFit } from '../../utils/mapFit';
import { sightBlockingSegments, type VisibilitySegment } from '../../utils/visibility';
import { LightMap, createCompositeQuad, type CompositeQuad, type LightDraw } from '../../engine/lightMap';
import { PLAY_GLOW_GAIN, imagePxPerFoot, lightingMode } from '../../utils/playLighting';
import { LightPolygonCache, PLAY_NIGHT_COLOUR, ambientMultiply, anyFlicker, flickerValue, lightMapScale, lightRgb, lightSeed } from '../../editor/core/battle/lightMath';

export { PLAY_FEET_PER_SQUARE, PLAY_GLOW_GAIN, imagePxPerFoot, lightingMode } from '../../utils/playLighting';

export interface LightingInput {
  lighting: FloorLighting;
  walls: readonly WallSegment[];
  doors: readonly DoorSegment[];
  fit: BackgroundFit | null;
  /** Stage px per grid square. */
  gridSize: number;
  enabled: boolean;
}

export class LightingLayer {
  readonly root = new Container();
  private map = new LightMap();
  private quad: CompositeQuad | null = null;
  private quadSize = '';
  private cache = new LightPolygonCache();
  private renderer: Renderer | null = null;
  private input: LightingInput | null = null;
  private segments: VisibilitySegment[] = [];
  private segFor: { walls: readonly WallSegment[]; doors: readonly DoorSegment[] } | null = null;
  private dirty = true;
  private seeds = new Map<string, number>();
  /** Light-map redraws (e2e / perf). */
  renders = 0;

  constructor() {
    this.root.eventMode = 'none';
    this.root.visible = false;
  }

  /** A (new) renderer: GPU state starts over from the CPU inputs. */
  attach(renderer: Renderer): void {
    this.quad?.destroy();
    this.quad = null;
    this.quadSize = '';
    this.root.removeChildren();
    this.map.teardown();
    this.renderer = renderer;
    this.map.build(renderer);
    this.dirty = true;
  }

  set(input: LightingInput): void {
    const p = this.input;
    this.input = input;
    if (p && p.lighting === input.lighting && p.walls === input.walls && p.doors === input.doors && p.fit === input.fit && p.gridSize === input.gridSize && p.enabled === input.enabled) return;
    this.dirty = true;
  }

  /** A flickering light is on screen: the caller must keep drawing frames. */
  get animating(): boolean {
    const i = this.input;
    return !!i && i.enabled && !!i.fit && this.root.visible && anyFlicker(i.lighting.lights);
  }

  /** Before a frame: bring the light map up to date (only when something changed or flickers). */
  prepare(now: number): void {
    const i = this.input;
    if (!this.renderer || !i) return;
    const animate = this.animating;
    if (!this.dirty && !animate) return;
    this.dirty = false;
    const mode = lightingMode(i.lighting);
    if (!i.enabled || !i.fit || mode === 'none') {
      this.root.visible = false;
      return;
    }
    const fit = i.fit;
    const W = fit.imageWidth;
    const H = fit.imageHeight;
    this.root.position.set(fit.x, fit.y);
    this.root.scale.set(fit.scale);
    this.map.setSize(W, H, lightMapScale(W, H));
    if (!this.quad) {
      this.quad = createCompositeQuad(W, H, this.map.source, this.map.blackSource);
      this.root.addChild(this.quad.mesh);
    }
    const size = `${W}x${H}x${this.map.uvScale.join(',')}`;
    if (size !== this.quadSize) {
      this.quadSize = size;
      this.quad.resize(W, H, this.map.uvScale);
    }
    this.quad.bind(this.map.source, this.map.blackSource);
    this.quad.set(mode === 'night' ? 0 : 1, ambientMultiply(PLAY_NIGHT_COLOUR, i.lighting.ambient), PLAY_GLOW_GAIN);

    if (!this.segFor || this.segFor.walls !== i.walls || this.segFor.doors !== i.doors) {
      this.segFor = { walls: i.walls, doors: i.doors };
      this.segments = sightBlockingSegments(i.walls as WallSegment[], i.doors as DoorSegment[]);
    }
    const ppf = imagePxPerFoot(i.gridSize, fit.scale);
    const draws: LightDraw[] = [];
    const ids = new Set<string>();
    for (const l of i.lighting.lights) {
      ids.add(l.id);
      let seed = this.seeds.get(l.id);
      if (seed === undefined) this.seeds.set(l.id, (seed = lightSeed(l.id)));
      draws.push({
        id: l.id,
        x: l.x,
        y: l.y,
        brightPx: l.bright * ppf,
        dimPx: l.dim * ppf,
        rgb: lightRgb(l.colour),
        gain: (l.intensity ?? 1) * flickerValue(l.flicker, now, seed),
        polygon: this.cache.get(l, ppf, this.segments),
      });
    }
    this.cache.retain(ids);
    this.map.sync(draws);
    this.map.render();
    this.renders++;
    this.root.visible = true;
  }

  /** e2e: what is drawn. */
  stats(): { visible: boolean; lights: number; renders: number; sweeps: number; mode: string } {
    return { visible: this.root.visible, lights: this.map.drawn, renders: this.renders, sweeps: this.cache.sweeps, mode: this.input ? lightingMode(this.input.lighting) : 'none' };
  }

  destroy(): void {
    this.quad?.destroy();
    this.quad = null;
    this.map.teardown();
    this.root.destroy({ children: true });
  }
}
