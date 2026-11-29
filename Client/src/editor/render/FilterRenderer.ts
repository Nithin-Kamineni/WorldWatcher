/** Filter layers in the editor (Phase 7, Plan/03 §10): night, mist, underwater, vignette and colour
 * grade, each a layer in the 'effects' group with a paintable "removed here" mask.
 *
 * `container` sits in the scene's look root above the stamps (the effects group's place in the
 * draw order) and holds one container per filter layer, in document order, each with one or two
 * canvas-sized quads (engine/shaders/filterFx.ts) blended with plain GPU blend states - no Pixi
 * filters, so there is no filterArea / bounds walk and an export chunk draws exactly what the
 * screen shows. Night is the lighting composite (engine/shaders/light.ts): darkness where the mask
 * allows, the editor's live lights (LightRenderer) cutting through it. When the shown floor has no
 * night filter, the lights get a gentle "glow" quad on top instead, so placing one still shows.
 *
 * Masks: each layer's R8 store is drained on its 'render' channel and box-downsampled into a 1:8
 * texture (8K map -> 1024², 1 MB) - only the tiles that changed. An empty mask binds a shared
 * black texel (nothing allocated). Exports (regionRenderHook): mist / caustics freeze at t = 0,
 * night gets no lights (they are drawn live on the play map), and `skipNight` (set by the battlemap
 * send for the length of its passes - night becomes the floor's ambient there) hides night layers.
 *
 * Reads the editor; never writes to it. `settled()` for pixel tests. */
import { BufferImageSource, Container, Mesh, MeshGeometry, Shader, type TextureSource } from 'pixi.js';
import { tileCoords, type SparseMaskTiles } from '../../engine/maskTiles';
import { ANIMATED_FX, FX_GL_FRAGMENT, FX_GL_VERTEX, FX_PASSES, FX_WGSL } from '../../engine/shaders/filterFx';
import { createCompositeQuad, type CompositeQuad } from '../../engine/lightMap';
import { hexToRgb } from '../../engine/shaders/tint';
import { allLayers } from '../core/document/createDocument';
import { filterParams, layerFloor, type FilterParams } from '../core/document/battle';
import type { Layer } from '../core/document/types';
import type { Editor } from '../core/Editor';
import { ambientMultiply } from '../core/battle/lightMath';

/** World px per mask-composite texel. */
const MASK_WORLD_PER_TEXEL = 8;

type UniformGroupLike = { uniforms: Record<string, Float32Array>; update(): void };

/** What the night composites bind for light (LightRenderer). */
export interface LightSourceProvider {
  /** The light map, or null when lights must not show (preview off, export). */
  light(): { source: TextureSource; uv: readonly [number, number] } | null;
  /** Lights exist on the shown floor and the preview is on (the glow quad shows when no night does). */
  hasLights(): boolean;
}

/** A filter's mask at 1:8, kept in step with its store. */
class MaskComposite {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
  source: BufferImageSource | null = null;
  empty = true;

  constructor(canvasW: number, canvasH: number) {
    this.width = Math.max(1, Math.ceil(canvasW / MASK_WORLD_PER_TEXEL));
    this.height = Math.max(1, Math.ceil(canvasH / MASK_WORLD_PER_TEXEL));
    this.data = new Uint8Array(this.width * this.height);
  }

  /** Re-sample the tiles `keys` (all when null). Returns whether anything changed. */
  update(store: SparseMaskTiles, keys: readonly number[] | null): boolean {
    const list = keys ?? [...store.keys()];
    if (!list.length) return false;
    const ts = store.tileSize;
    const f = Math.max(1, Math.round(MASK_WORLD_PER_TEXEL * store.scale)); // mask px per texel
    const per = Math.max(1, Math.floor(ts / f)); // texels per tile edge
    for (const key of list) {
      const [tx, ty] = tileCoords(key);
      const tile = store.getTileByKey(key);
      const ox = tx * per;
      const oy = ty * per;
      for (let y = 0; y < per; y++) {
        const cy = oy + y;
        if (cy >= this.height) break;
        for (let x = 0; x < per; x++) {
          const cx = ox + x;
          if (cx >= this.width) break;
          let v = 0;
          if (tile) {
            let sum = 0;
            for (let j = 0; j < f; j++) {
              const row = (y * f + j) * ts + x * f;
              for (let i = 0; i < f; i++) sum += tile[row + i];
            }
            v = Math.round(sum / (f * f));
          }
          this.data[cy * this.width + cx] = v;
        }
      }
    }
    this.empty = store.tileCount === 0;
    if (this.source) this.source.update();
    return true;
  }

  /** The GPU texture (made on first use of a non-empty mask). */
  texture(): BufferImageSource {
    this.source ??= new BufferImageSource({ resource: this.data, width: this.width, height: this.height, format: 'r8unorm', scaleMode: 'linear', addressMode: 'clamp-to-edge' });
    return this.source;
  }

  destroyGpu(): void {
    this.source?.destroy();
    this.source = null;
  }
}

interface FxPass {
  mesh: Mesh<MeshGeometry, Shader>;
  shader: Shader;
}

interface FilterView {
  layer: Layer;
  params: FilterParams;
  container: Container;
  mask: MaskComposite;
  passes: FxPass[];
  night: CompositeQuad | null;
}

export class FilterRenderer {
  readonly editor: Editor;
  container = new Container({ label: 'filters' });
  private views = new Map<string, FilterView>();
  private glow: CompositeQuad | null = null;
  private black: BufferImageSource | null = null;
  private geometry: MeshGeometry | null = null;
  private canvasKey = '';
  private lastDoc: unknown = null;
  private lastFloor = '';
  private lights: LightSourceProvider | null = null;
  private exporting = false;
  /** Set by the battlemap send around its passes: night filters are left out (they become the
   * floor's ambient darkness on the play map). EditorScene.exportSkipNight forwards here. */
  skipNight = false;
  private animated = false;
  private readonly t0 = performance.now();

  constructor(editor: Editor) {
    this.editor = editor;
  }

  build(lights: LightSourceProvider): void {
    this.lights = lights;
    this.container = new Container({ label: 'filters' });
    this.black = new BufferImageSource({ resource: new Uint8Array([0, 0, 0, 255]), width: 1, height: 1, format: 'rgba8unorm', scaleMode: 'linear' });
    this.views.clear();
    this.glow = null;
    this.geometry = null;
    this.canvasKey = '';
    this.lastDoc = null;
    // After a context loss every mask texture is gone: re-sample from the stores.
    for (const l of allLayers(this.editor.doc)) if (l.kind === 'filter') this.editor.rasterFor(l.id).markAllDirty();
  }

  teardown(): void {
    for (const v of this.views.values()) v.mask.destroyGpu();
    this.views.clear();
    this.container.destroy({ children: true });
    this.container = new Container({ label: 'filters' });
    this.glow = null;
    this.black?.destroy();
    this.black = null;
    this.geometry = null;
    this.lights = null;
  }

  /** Containers drawing layer `id` (floor hiding, publish's hidden layers). */
  containersFor(id: string): Container[] {
    const v = this.views.get(id);
    return v ? [v.container] : [];
  }

  /** Any shown filter animates (mist, underwater). */
  get isAnimated(): boolean {
    return this.animated;
  }

  /** Per frame: structure (only when the doc / floor changed), masks (dirty tiles only), uniforms. */
  update(now = performance.now()): void {
    if (!this.black || !this.lights) return;
    const doc = this.editor.doc;
    const floor = this.editor.activeFloorId;
    const key = `${doc.canvas.width}x${doc.canvas.height}`;
    if (key !== this.canvasKey) {
      this.canvasKey = key;
      this.geometry = new MeshGeometry({ positions: new Float32Array([0, 0, doc.canvas.width, 0, doc.canvas.width, doc.canvas.height, 0, doc.canvas.height]), uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) });
      for (const v of this.views.values()) {
        v.mask.destroyGpu();
        v.container.destroy({ children: true });
      }
      this.views.clear();
      this.glow?.destroy();
      this.glow = null;
      this.lastDoc = null;
    }
    if (doc !== this.lastDoc || floor !== this.lastFloor) {
      this.lastDoc = doc;
      this.lastFloor = floor;
      this.syncStructure(floor);
    }
    // Masks: only tiles that changed.
    for (const v of this.views.values()) {
      const store = this.editor.rasterFor(v.layer.id);
      const keys = store.drain('render');
      if (keys.length && v.mask.update(store, keys)) this.bindMask(v);
    }
    // Night composites + glow: the light map (or black while exporting / preview off).
    const light = this.exporting ? null : this.lights.light();
    let anyNight = false;
    let animated = false;
    const t = this.exporting ? 0 : (now - this.t0) / 1000;
    for (const v of this.views.values()) {
      // Bound even while hidden: a send of another floor shows that floor's layers after the hooks.
      const shown = v.layer.visible && layerFloor(this.editor.doc, v.layer) === this.lastFloor;
      if (v.night) {
        if (shown) anyNight = true;
        if (light) v.night.resize(this.editor.doc.canvas.width, this.editor.doc.canvas.height, light.uv);
        v.night.bind(light?.source ?? this.black, this.maskSource(v), this.maskUv(v));
        // The mesh, not the container: the floor hider owns container visibility.
        v.night.mesh.visible = !(this.exporting && this.skipNight);
      }
      if (ANIMATED_FX.has(v.params.filter)) {
        if (shown) animated = true;
        for (const p of v.passes) {
          const u = (p.shader.resources.fxUniforms as UniformGroupLike).uniforms.uParams;
          if (u[1] !== t) {
            u[1] = t;
            (p.shader.resources.fxUniforms as UniformGroupLike).update();
          }
        }
      }
    }
    this.animated = animated;
    const wantGlow = !anyNight && !!light && this.lights.hasLights();
    if (wantGlow && !this.glow && this.geometry) {
      this.glow = createCompositeQuad(doc.canvas.width, doc.canvas.height, this.black, this.black);
      this.glow.set(1, [1, 1, 1], 0.32);
      this.container.addChild(this.glow.mesh);
    }
    if (this.glow) {
      this.glow.mesh.visible = wantGlow;
      if (wantGlow && light) {
        this.glow.resize(doc.canvas.width, doc.canvas.height, light.uv);
        this.glow.bind(light.source, this.black);
      }
      this.container.setChildIndex(this.glow.mesh, this.container.children.length - 1);
    }
  }

  private maskSource(v: FilterView): TextureSource {
    return v.mask.empty ? this.black! : v.mask.texture();
  }

  private maskUv(v: FilterView): [number, number] {
    const { width, height } = this.editor.doc.canvas;
    return [width / MASK_WORLD_PER_TEXEL / v.mask.width, height / MASK_WORLD_PER_TEXEL / v.mask.height];
  }

  private bindMask(v: FilterView): void {
    const src = this.maskSource(v);
    const uv = this.maskUv(v);
    for (const p of v.passes) {
      if (p.shader.resources.uMask !== src) {
        p.shader.resources.uMask = src;
        p.shader.resources.uMaskSampler = src.style;
      }
      const g = p.shader.resources.fxUniforms as UniformGroupLike;
      const m = g.uniforms.uMaskUv;
      if (m[0] !== uv[0] || m[1] !== uv[1]) {
        m[0] = uv[0];
        m[1] = uv[1];
        g.update();
      }
    }
  }

  private syncStructure(floor: string): void {
    const doc = this.editor.doc;
    const layers = allLayers(doc).filter((l) => l.kind === 'filter');
    const wanted = new Set(layers.map((l) => l.id));
    for (const [id, v] of this.views) {
      if (wanted.has(id)) continue;
      v.mask.destroyGpu();
      v.container.destroy({ children: true });
      this.views.delete(id);
    }
    layers.forEach((layer, index) => {
      const params = filterParams(layer);
      let v = this.views.get(layer.id);
      if (v && v.params.filter !== params.filter) {
        // Kind changed: rebuild its passes (keep the mask).
        v.container.destroy({ children: true });
        const mask = v.mask;
        v = this.makeView(layer, params, mask);
      } else if (!v) {
        const mask = new MaskComposite(doc.canvas.width, doc.canvas.height);
        mask.update(this.editor.rasterFor(layer.id), null);
        this.editor.rasterFor(layer.id).drain('render');
        v = this.makeView(layer, params, mask);
      }
      v.layer = layer;
      v.params = params;
      this.applyParams(v);
      v.container.visible = layer.visible && layerFloor(doc, layer) === floor;
      this.container.setChildIndex(v.container, Math.min(index, this.container.children.length - 1));
    });
  }

  private makeView(layer: Layer, params: FilterParams, mask: MaskComposite): FilterView {
    const container = new Container({ label: `filter-${layer.id}` });
    this.container.addChild(container);
    const v: FilterView = { layer, params, container, mask, passes: [], night: null };
    this.views.set(layer.id, v);
    if (params.filter === 'night') {
      const doc = this.editor.doc;
      v.night = createCompositeQuad(doc.canvas.width, doc.canvas.height, this.black!, this.maskSource(v));
      container.addChild(v.night.mesh);
      return v;
    }
    for (const pass of FX_PASSES[params.filter]) {
      const src = this.maskSource(v);
      const shader = Shader.from({
        gl: { vertex: FX_GL_VERTEX, fragment: FX_GL_FRAGMENT, name: 'ww-filter-fx' },
        gpu: { vertex: { entryPoint: 'mainVert', source: FX_WGSL }, fragment: { entryPoint: 'mainFrag', source: FX_WGSL }, name: 'ww-filter-fx' },
        resources: {
          uMask: src,
          uMaskSampler: src.style,
          fxUniforms: {
            uColour: { value: new Float32Array(4), type: 'vec4<f32>' },
            uColour2: { value: new Float32Array(4), type: 'vec4<f32>' },
            uParams: { value: new Float32Array([pass.mode, 0, 0, 0]), type: 'vec4<f32>' },
            uMaskUv: { value: new Float32Array([1, 1, 0, 0]), type: 'vec4<f32>' },
          },
        },
      });
      const mesh = new Mesh({ geometry: this.geometry!, shader });
      mesh.blendMode = pass.blend;
      container.addChild(mesh);
      v.passes.push({ mesh, shader });
    }
    this.bindMask(v);
    return v;
  }

  private applyParams(v: FilterView): void {
    const amount = v.params.strength * v.layer.opacity;
    if (v.night) {
      v.night.set(0, ambientMultiply(v.params.colour, amount));
      return;
    }
    const [r, g, b] = hexToRgb(v.params.colour);
    const [r2, g2, b2] = hexToRgb(v.params.colour2 ?? '#ffffff');
    for (const p of v.passes) {
      const grp = p.shader.resources.fxUniforms as UniformGroupLike;
      const c = grp.uniforms.uColour;
      const c2 = grp.uniforms.uColour2;
      c[0] = r;
      c[1] = g;
      c[2] = b;
      c[3] = amount;
      c2[0] = r2;
      c2[1] = g2;
      c2[2] = b2;
      grp.update();
    }
  }

  /** Export: no lights in night, frozen animation, `skipNight` honoured. */
  beginRegionRender(): () => void {
    this.exporting = true;
    this.update();
    return () => {
      this.exporting = false;
      this.update();
    };
  }

  /** The scene reflects the document (pixel tests). */
  async settled(): Promise<void> {
    this.update();
    await new Promise((r) => requestAnimationFrame(() => r(null)));
  }
}
