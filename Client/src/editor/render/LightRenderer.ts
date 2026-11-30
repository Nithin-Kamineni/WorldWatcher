/** Lights in the editor (Phase 7, Plan/03 §10): the live lighting preview and the light tool's
 * chrome. EDITOR-ONLY - lights are never baked into an export (the play map draws them live from
 * `map_floors.lighting`): the region-render hook hides the chrome, and FilterRenderer binds no
 * light map while exporting.
 *
 *   - Light map (engine/lightMap.ts): each light on the shown floor's visible lights layers is a
 *     triangle fan over its occluded polygon, drawn additively into a 1:2..1:4 render texture. The
 *     polygon is the play map's own line-of-sight sweep (utils/visibility.ts, through lightMath's
 *     LightPolygonCache, memoised per light by its position / reach and the walls IN ITS RANGE),
 *     with the floor's walls and CLOSED doors as segments unless the light ignores walls. The
 *     target is redrawn only when a light, a wall or the preview changed - or every frame while a
 *     flickering light is shown (torch / pulse, lightMath `flickerValue`).
 *   - FilterRenderer composites it: a night filter's darkness is cut by it; with no night filter a
 *     gentle glow shows it. "Preview lighting" (lightActions `setLightPreview`, the toolbar) off =
 *     neither.
 *   - Chrome (world space, `overlay`, above the walls): with the light tool active, every light's
 *     handle (its colour on a dark casing), and the bright (solid) / dim (dashed) rings of the
 *     selected, hovered and ghost light. Line widths are constant in screen px.
 *
 * Reads the editor; never writes to it. `settled()` for pixel tests. */
import { Container, Graphics, type Application } from 'pixi.js';
import { LightMap, type LightDraw } from '../../engine/lightMap';
import { allLayers } from '../core/document/createDocument';
import { layerFloor, pxPerFoot, type LightItem } from '../core/document/battle';
import type { Editor } from '../core/Editor';
import { LIGHT_HANDLE_PX, LIGHT_TOOL_ID, floorLights, lightUi } from '../core/battle/lightActions';
import { LightPolygonCache, anyFlicker, flickerValue, lightMapScale, lightRgb, lightSeed } from '../core/battle/lightMath';
import type { VisibilitySegment } from '../../utils/visibility';
import type { LightSourceProvider } from './FilterRenderer';

const CASING = 0x101319;
const ACCENT = 0x4fc3f7;
const GM_RING = 0xc084fc;

export class LightRenderer implements LightSourceProvider {
  readonly editor: Editor;
  readonly lightMap = new LightMap();
  readonly polygons = new LightPolygonCache();
  overlay = new Container({ label: 'lights-ui' });
  private g: Graphics | null = null;
  private built = false;
  // input caches (identity)
  private lightsKey: { lights: unknown; groups: unknown; floor: string } = { lights: null, groups: null, floor: '' };
  private shown: LightItem[] = [];
  private segKey: { walls: unknown; doors: unknown; groups: unknown; floor: string } = { walls: null, doors: null, groups: null, floor: '' };
  private segments: VisibilitySegment[] = [];
  private lastDraw = { shown: null as unknown, segments: null as unknown, ppf: 0, preview: true, canvas: '' };
  private drawKey = '';
  private chromeShown: unknown = null;
  private readonly seeds = new Map<string, number>();
  /** Light-map renders (tests / perf). */
  get renders(): number {
    return this.lightMap.renders;
  }

  /** The light map's GPU memory (ED7a 10; EditorScene.gpuBytes feeds it to the Governor). */
  get gpuBytes(): number {
    return this.built ? this.lightMap.gpuBytes : 0;
  }

  constructor(editor: Editor) {
    this.editor = editor;
  }

  build(app: Application, overlayParent: Container): void {
    this.lightMap.build(app.renderer);
    this.overlay = new Container({ label: 'lights-ui' });
    this.g = new Graphics();
    this.overlay.addChild(this.g);
    overlayParent.addChild(this.overlay);
    this.built = true;
    this.lastDraw = { shown: null, segments: null, ppf: 0, preview: true, canvas: '' };
    this.drawKey = '';
  }

  teardown(): void {
    this.lightMap.teardown();
    this.overlay.destroy({ children: true });
    this.overlay = new Container({ label: 'lights-ui' });
    this.g = null;
    this.built = false;
  }

  dispose(): void {
    this.polygons.clear();
  }

  // ---------------------------------------------------------------------------- provider

  light(): { source: import('pixi.js').TextureSource; uv: readonly [number, number] } | null {
    if (!this.built || !lightUi(this.editor).preview || this.shown.length === 0) return null;
    return { source: this.lightMap.source, uv: this.lightMap.uvScale };
  }

  hasLights(): boolean {
    return this.built && lightUi(this.editor).preview && this.shown.length > 0;
  }

  /** Lights shown right now (stats / tests). */
  get shownCount(): number {
    return this.shown.length;
  }

  /** Some shown light flickers (the scene keeps the light map live). */
  get isAnimated(): boolean {
    return lightUi(this.editor).preview && anyFlicker(this.shown);
  }

  // ---------------------------------------------------------------------------- per frame

  update(now = performance.now()): void {
    if (!this.built) return;
    const doc = this.editor.doc;
    const floor = this.editor.activeFloorId;
    const lk = this.lightsKey;
    if (lk.lights !== doc.lights || lk.groups !== doc.groups || lk.floor !== floor) {
      this.lightsKey = { lights: doc.lights, groups: doc.groups, floor };
      this.shown = floorLights(this.editor);
      const ids = new Set(this.shown.map((l) => l.id));
      this.polygons.retain(ids);
    }
    const sk = this.segKey;
    if (sk.walls !== doc.walls || sk.doors !== doc.doors || sk.groups !== doc.groups || sk.floor !== floor) {
      this.segKey = { walls: doc.walls, doors: doc.doors, groups: doc.groups, floor };
      this.segments = this.floorSegments(floor);
    }
    const preview = lightUi(this.editor).preview;
    const ppf = pxPerFoot(doc);
    const canvas = `${doc.canvas.width}x${doc.canvas.height}`;
    const flicker = preview && anyFlicker(this.shown);
    const d = this.lastDraw;
    const changed = d.shown !== this.shown || d.segments !== this.segments || d.ppf !== ppf || d.preview !== preview || d.canvas !== canvas;
    if (preview && this.shown.length && (changed || flicker)) this.renderLights(now, ppf);
    this.lastDraw = { shown: this.shown, segments: this.segments, ppf, preview, canvas };
    this.drawChrome(ppf);
  }

  /** Walls and closed doors on `floor`'s walls layers (shown or hidden - hiding a walls layer is
   * decluttering, not "no walls"; the same rule as battle/toMapFloor.ts). */
  private floorSegments(floor: string): VisibilitySegment[] {
    const doc = this.editor.doc;
    const wallLayers = new Set(allLayers(doc).filter((l) => l.kind === 'walls' && layerFloor(doc, l) === floor).map((l) => l.id));
    const out: VisibilitySegment[] = [];
    const push = (pts: readonly number[]) => {
      for (let i = 0; i + 3 < pts.length; i += 2) if (pts[i] !== pts[i + 2] || pts[i + 1] !== pts[i + 3]) out.push({ x1: pts[i], y1: pts[i + 1], x2: pts[i + 2], y2: pts[i + 3] });
    };
    for (const w of doc.walls) if (wallLayers.has(w.layer)) push(w.points);
    for (const dr of doc.doors) if (wallLayers.has(dr.layer) && !dr.open) push(dr.points);
    return out;
  }

  private renderLights(now: number, ppf: number): void {
    const doc = this.editor.doc;
    this.lightMap.setSize(doc.canvas.width, doc.canvas.height, lightMapScale(doc.canvas.width, doc.canvas.height));
    const draws: LightDraw[] = [];
    for (const l of this.shown) {
      let seed = this.seeds.get(l.id);
      if (seed === undefined) this.seeds.set(l.id, (seed = lightSeed(l.id)));
      draws.push({
        id: l.id,
        x: l.x,
        y: l.y,
        brightPx: l.bright * ppf,
        dimPx: Math.max(l.dim, l.bright) * ppf,
        rgb: lightRgb(l.colour),
        gain: (l.intensity ?? 1) * flickerValue(l.flicker, now, seed),
        polygon: this.polygons.get(l, ppf, this.segments),
      });
    }
    this.lightMap.sync(draws);
    this.lightMap.render();
  }

  // ---------------------------------------------------------------------------- chrome

  private drawChrome(ppf: number): void {
    const g = this.g;
    if (!g) return;
    const ui = lightUi(this.editor);
    const active = this.editor.activeToolId === LIGHT_TOOL_ID;
    const zoom = this.editor.camera.zoom;
    const key = `${active}|${ui.drawVersion}|${zoom}|${ppf}`;
    if (key === this.drawKey && this.chromeShown === this.shown) return;
    this.drawKey = key;
    this.chromeShown = this.shown;
    g.clear();
    const showSelected = ui.selected ? this.shown.find((l) => l.id === ui.selected) : undefined;
    if (!active && !showSelected) return;
    const k = 1 / Math.max(1e-6, zoom);
    const rings = (l: Pick<LightItem, 'x' | 'y' | 'bright' | 'dim' | 'colour'>, alpha: number) => {
      const c = parseInt(l.colour.slice(1), 16);
      const b = l.bright * ppf;
      const dm = Math.max(l.dim, l.bright) * ppf;
      if (b > 0) {
        g.circle(l.x, l.y, b).stroke({ width: 3.5 * k, color: CASING, alpha: 0.45 * alpha });
        g.circle(l.x, l.y, b).stroke({ width: 1.75 * k, color: c, alpha: 0.95 * alpha });
      }
      if (dm > b) {
        // Dashed dim ring: ~12 screen px dashes.
        const circ = 2 * Math.PI * dm * zoom;
        const n = Math.max(12, Math.min(180, Math.round(circ / 18)));
        for (let i = 0; i < n; i++) {
          const a0 = (i / n) * Math.PI * 2;
          const a1 = a0 + (Math.PI * 2 * 0.6) / n;
          g.moveTo(l.x + Math.cos(a0) * dm, l.y + Math.sin(a0) * dm).arc(l.x, l.y, dm, a0, a1);
        }
        g.stroke({ width: 1.5 * k, color: c, alpha: 0.8 * alpha });
      }
    };
    const handle = (l: LightItem | { x: number; y: number; colour: string; gmOnly?: boolean }, state: 'normal' | 'hover' | 'selected' | 'ghost') => {
      const r = LIGHT_HANDLE_PX * k;
      const c = parseInt(l.colour.slice(1), 16);
      const alpha = state === 'ghost' ? 0.6 : 1;
      if (state === 'selected') g.circle(l.x, l.y, r + 5 * k).fill({ color: ACCENT, alpha: 0.35 });
      g.circle(l.x, l.y, r + 1.5 * k).fill({ color: CASING, alpha: 0.85 * alpha });
      g.circle(l.x, l.y, r - 1 * k).fill({ color: c, alpha });
      // A warm core so even a dark-coloured light reads as a light.
      g.circle(l.x, l.y, r * 0.38).fill({ color: 0xffffff, alpha: 0.85 * alpha });
      g.circle(l.x, l.y, r + 1.5 * k).stroke({ width: (state === 'normal' ? 1.25 : 2) * k, color: state === 'normal' ? 0xffffff : ACCENT, alpha: 0.9 * alpha });
      if ('gmOnly' in l && l.gmOnly) g.circle(l.x, l.y, r + 4 * k).stroke({ width: 1.5 * k, color: GM_RING, alpha: 0.95 * alpha });
    };
    if (active) for (const l of this.shown) handle(l, l.id === ui.selected ? 'selected' : l.id === ui.hover ? 'hover' : 'normal');
    else if (showSelected) handle(showSelected, 'selected');
    if (showSelected) rings(showSelected, 1);
    const hover = active && ui.hover && ui.hover !== ui.selected ? this.shown.find((l) => l.id === ui.hover) : undefined;
    if (hover) rings(hover, 0.6);
    if (active && ui.ghost) {
      const d = ui.draft;
      const ghost = { x: ui.ghost.x, y: ui.ghost.y, bright: d.bright, dim: d.dim, colour: d.colour, gmOnly: d.gmOnly };
      rings(ghost, 0.55);
      handle(ghost, 'ghost');
    }
  }

  /** Export: no chrome (FilterRenderer drops the light map itself). */
  beginRegionRender(): () => void {
    const v = this.overlay.visible;
    this.overlay.visible = false;
    return () => {
      if (!this.overlay.destroyed) this.overlay.visible = v;
    };
  }

  /** The light map reflects the document (pixel tests): re-render now, then wait one frame. */
  async settled(): Promise<void> {
    this.lastDraw = { shown: null, segments: null, ppf: 0, preview: true, canvas: '' };
    this.update();
    await new Promise((r) => requestAnimationFrame(() => r(null)));
  }
}
