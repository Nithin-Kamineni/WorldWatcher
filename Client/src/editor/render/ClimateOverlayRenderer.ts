/** Plan 12 S4: the climate data maps and the seasons look (core/view/mapView.ts) in the editor -
 * ONE sprite per look over the whole canvas, in `EditorScene.overlaySlots.climate` (world space,
 * above the graded map, under the grid, boxes and labels so names stay readable).
 *
 *   - Pixels come from `core/view/climateOverlay.ts` at the climate fields' own size (<= 1024
 *     wide, linear-filtered up to the canvas), built ONCE per (fields, mode / season) - never per
 *     frame. Winds & currents are one Graphics of arrows, also built once.
 *   - Costs nothing while off: no fields requested, no textures, the slot hidden. `update()` per
 *     frame is a couple of compares.
 *   - Editor-only: `beginRegionRender` hides it, so an export, the minimap and the published
 *     render never contain it. The Globe view's texture DOES draw it (EditorScene invalidates the
 *     globe on `version`), so the data maps read on the sphere too.
 *   - Context loss: `build()` re-makes the GPU side from the CPU pixels kept here.
 * Reads the editor; never writes to it. */
import { BufferImageSource, Container, Graphics, Sprite, Texture } from 'pixi.js';
import type { Editor } from '../core/Editor';
import { ARROW_COLOURS, dataArrows, paintDataMap, paintSeason } from '../core/view/climateOverlay';
import { dataModeOf, mapViewState, type DataMode, type Season, type TempMonth } from '../core/view/mapView';
import type { ClimateFields } from '../core/worldgen/climateRecord';
import { climateFieldsFor, climateFieldsKey } from '../core/worldgen/climateFieldsCache';
import type { MapProjectDoc } from '../core/document/types';

interface Layer {
  key: string;
  pixels: Uint8Array | null;
  w: number;
  h: number;
  sprite: Sprite | null;
  source: BufferImageSource | null;
}

export type ClimateOverlayStatus = 'off' | 'loading' | 'ready' | 'none';

export class ClimateOverlayRenderer {
  readonly editor: Editor;
  container: Container = new Container({ label: 'climate-overlay' });
  /** Bumps whenever what it draws changes (the globe texture redraws on it). */
  version = 0;
  status: ClimateOverlayStatus = 'off';
  private built = false;
  private fields: ClimateFields | null = null;
  private fieldsKey: string | null = null;
  private loadingKey: string | null = null;
  private keyDoc: MapProjectDoc | null = null;
  private keyCache: string | null = null;
  private data: Layer = { key: '', pixels: null, w: 0, h: 0, sprite: null, source: null };
  private season: Layer = { key: '', pixels: null, w: 0, h: 0, sprite: null, source: null };
  private arrows: Graphics | null = null;
  private arrowsKey = '';

  constructor(editor: Editor) {
    this.editor = editor;
  }

  build(slot: Container): void {
    this.container = new Container({ label: 'climate-overlay' });
    slot.addChild(this.container);
    this.built = true;
    // GPU side again from the CPU pixels (context loss): force the next update to re-make it.
    this.data.sprite = this.season.sprite = null;
    this.data.source = this.season.source = null;
    this.arrows = null;
    this.arrowsKey = '';
    this.data.key = this.season.key = '';
    this.version++;
  }

  teardown(): void {
    this.dropLayer(this.data, false);
    this.dropLayer(this.season, false);
    this.arrows?.destroy();
    this.arrows = null;
    this.arrowsKey = '';
    if (!this.container.destroyed) this.container.destroy({ children: true });
    this.built = false;
  }

  /** The fields key, recomputed only when the document object changes. */
  private currentKey(): string | null {
    const doc = this.editor.doc;
    if (doc !== this.keyDoc) {
      this.keyDoc = doc;
      this.keyCache = climateFieldsKey(this.editor);
    }
    return this.keyCache;
  }

  update(): void {
    if (!this.built) return;
    const s = mapViewState(this.editor);
    const mode = dataModeOf(s);
    const season = s.season;
    if (!mode && season === 'off') {
      if (this.status !== 'off') this.off();
      return;
    }
    const key = this.currentKey();
    if (!key) {
      if (this.status !== 'none') {
        this.off();
        this.status = 'none';
      }
      return;
    }
    if (this.fieldsKey !== key) {
      this.status = 'loading';
      if (this.loadingKey !== key) {
        this.loadingKey = key;
        void climateFieldsFor(this.editor).then((f) => {
          if (this.loadingKey !== key) return;
          this.loadingKey = null;
          this.fields = f;
          this.fieldsKey = key;
        });
      }
      return;
    }
    const f = this.fields;
    if (!f) {
      if (this.status !== 'none') {
        this.off();
        this.status = 'none';
      }
      return;
    }
    this.status = 'ready';
    this.container.visible = true;
    let changed = false;
    changed = this.syncData(f, key, mode, s.month) || changed;
    changed = this.syncSeason(f, key, season) || changed;
    changed = this.syncArrows(f, key, mode === 'winds') || changed;
    if (changed) this.version++;
  }

  private off(): void {
    const any = !!(this.data.sprite || this.season.sprite || this.arrows);
    this.dropLayer(this.data, true);
    this.dropLayer(this.season, true);
    this.arrows?.destroy();
    this.arrows = null;
    this.arrowsKey = '';
    this.container.visible = false;
    this.status = 'off';
    if (any) this.version++;
  }

  private dropLayer(l: Layer, cpu: boolean): void {
    l.sprite?.destroy();
    l.source?.destroy();
    l.sprite = null;
    l.source = null;
    l.key = '';
    if (cpu) l.pixels = null;
  }

  private syncData(f: ClimateFields, key: string, mode: DataMode | null, month: TempMonth): boolean {
    const want = mode && mode !== 'winds' ? `${key}|${mode}|${mode === 'temperature' ? month : ''}` : '';
    if (want === this.data.key && (!want || this.data.sprite)) return false;
    if (want !== this.data.key) this.data.pixels = want ? paintDataMap(f, mode!, month) : null;
    this.upload(this.data, f, want);
    return true;
  }

  private syncSeason(f: ClimateFields, key: string, season: Season): boolean {
    const want = season !== 'off' ? `${key}|${season}` : '';
    if (want === this.season.key && (!want || this.season.sprite)) return false;
    if (want !== this.season.key) this.season.pixels = want ? paintSeason(f, season) : null;
    // The season sits UNDER a data map (the data map is what the DM asked to read).
    this.upload(this.season, f, want, true);
    return true;
  }

  private upload(l: Layer, f: ClimateFields, key: string, under = false): void {
    l.sprite?.destroy();
    l.source?.destroy();
    l.sprite = null;
    l.source = null;
    l.key = key;
    if (!key || !l.pixels) return;
    l.w = f.w;
    l.h = f.h;
    l.source = new BufferImageSource({ resource: l.pixels, width: f.w, height: f.h, format: 'rgba8unorm', scaleMode: 'linear', addressMode: 'clamp-to-edge', alphaMode: 'premultiplied-alpha' });
    const sprite = new Sprite(new Texture({ source: l.source }));
    sprite.width = this.editor.doc.canvas.width;
    sprite.height = this.editor.doc.canvas.height;
    l.sprite = sprite;
    if (under) this.container.addChildAt(sprite, 0);
    else this.container.addChild(sprite);
  }

  private syncArrows(f: ClimateFields, key: string, on: boolean): boolean {
    const want = on ? key : '';
    if (want === this.arrowsKey && (!want || this.arrows)) return false;
    this.arrows?.destroy();
    this.arrows = null;
    this.arrowsKey = want;
    if (!want) return true;
    const g = new Graphics();
    const list = dataArrows(f);
    const width = Math.max(1.5, f.canvas.width / 1400);
    for (const kind of ['wind', 'warm', 'cold'] as const) {
      const colour = ARROW_COLOURS[kind];
      let n = 0;
      for (const a of list) {
        if (a.kind !== kind) continue;
        g.moveTo(a.x, a.y).lineTo(a.x + a.dx, a.y + a.dy);
        n++;
      }
      if (!n) continue;
      g.stroke({ width: kind === 'wind' ? width * 1.4 : width, color: colour, alpha: kind === 'wind' ? 0.85 : 0.95, cap: 'round' });
      for (const a of list) {
        if (a.kind !== kind) continue;
        const len = Math.hypot(a.dx, a.dy) || 1;
        const ux = a.dx / len;
        const uy = a.dy / len;
        const head = Math.min(len * 0.45, width * (kind === 'wind' ? 7 : 5));
        const tx = a.x + a.dx;
        const ty = a.y + a.dy;
        g.poly([tx, ty, tx - ux * head - uy * head * 0.55, ty - uy * head + ux * head * 0.55, tx - ux * head + uy * head * 0.55, ty - uy * head - ux * head * 0.55]);
      }
      g.fill({ color: colour, alpha: kind === 'wind' ? 0.85 : 0.95 });
    }
    // A thin dark shadow under the wind arrows would double the geometry; a dark tint on the
    // container is not needed - the light arrows read over every data colour but snow.
    this.arrows = g;
    this.container.addChild(g);
    return true;
  }

  /** Exports, the minimap and the published render never draw it. Returns the restore. */
  beginRegionRender(): () => void {
    const v = this.container.visible;
    this.container.visible = false;
    return () => {
      if (!this.container.destroyed) this.container.visible = v;
    };
  }

  get gpuBytes(): number {
    return (this.data.source ? this.data.w * this.data.h * 4 : 0) + (this.season.source ? this.season.w * this.season.h * 4 : 0);
  }

  /** e2e: resolves once the overlay for the current view is drawn (or there is none to draw). */
  async settled(timeoutMs = 20000): Promise<ClimateOverlayStatus> {
    const t0 = performance.now();
    await new Promise((r) => setTimeout(r, 50)); // let a frame see a view change first
    while (this.status === 'loading' && performance.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 50));
    return this.status;
  }
}
