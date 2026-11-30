/** Draws the map-wide freshwater mask (Phase 3, Plan/04 §3.4 render order 7: over the land and
 * every paint layer, under the grid) with the `freshwater` shader, plus the lake tool's live
 * preview. EditorScene owns one per build (a context loss makes a new one; the CPU tiles are the
 * truth) and calls `update()` from `uploadDirty`, so export chunks see the same state as the screen.
 *
 * Per frame it only: compares the document and the look by identity / version, drains the
 * freshwater store's 'render' channel (dirty tiles upload, nothing else does), re-points each
 * tile at the land tile under it when that changed (a cheap identity check over the few tiles
 * that exist), and redraws the preview when the pointer, the lake options or the camera moved.
 * Only tiles that exist get a mesh: an empty map costs nothing. */
import { BufferImageSource, Container, Graphics, Mesh, Shader, UniformGroup, type MeshGeometry, type TextureSource } from 'pixi.js';
import { tileCoords, type SparseMaskTiles } from '../../engine/maskTiles';
import { FRESH_EDGE_NOISE, FRESH_GL_FRAGMENT, FRESH_GL_VERTEX, FRESH_WGSL } from '../../engine/shaders/freshwater';
import type { Editor } from '../core/Editor';
import { FRESHWATER_LAYER_ID, findFreshwaterLayer } from '../core/document/freshwater';
import type { Layer, MapProjectDoc } from '../core/document/types';
import { lakeOutline } from '../core/procgen/lake';
import { parseColour, type LookSettings } from '../core/theme';
import { getLakePreview, lakeParamsAt } from '../core/tools/freshwaterTools';
import type { TerrainLook } from './TerrainLook';

interface FreshTile {
  mesh: Mesh<MeshGeometry, Shader>;
  shader: Shader;
  source: BufferImageSource | null;
  land: TextureSource | null;
}

export interface FreshwaterRendererDeps {
  editor: Editor;
  look: TerrainLook;
  geometry: MeshGeometry;
  /** A 2x2 zero R8 texture: what a tile with no land under it samples. */
  empty: BufferImageSource;
  /** The land tile's texture at a key (null: no land there yet). */
  landSource: (key: number) => TextureSource | null;
}

const TILE_BYTES = 512 * 512;

export class FreshwaterRenderer {
  /** Above the paint layers (inside the look root, so the grade filter covers it). */
  readonly container = new Container({ label: 'ww-freshwater' });
  /** Screen-space lake preview (on the stage). */
  readonly preview = new Graphics();
  gpuBytes = 0;

  private readonly deps: FreshwaterRendererDeps;
  private readonly tiles = new Map<number, FreshTile>();
  private readonly freshLook: UniformGroup;
  private lastDoc: MapProjectDoc | null = null;
  private layer: Layer | undefined;
  private lastLookVersion = -1;
  private previewKey = '';
  private previewOutline: Array<{ x: number; y: number }> | null = null;
  private destroyed = false;
  private quality = 1;

  constructor(deps: FreshwaterRendererDeps) {
    this.deps = deps;
    this.freshLook = new UniformGroup({
      uFreshFill: { value: new Float32Array(4), type: 'vec4<f32>' },
      uFreshOutline: { value: new Float32Array(4), type: 'vec4<f32>' },
      uFreshParams: { value: new Float32Array([2, 0.5, 1, FRESH_EDGE_NOISE]), type: 'vec4<f32>' },
    });
    // A rebuilt scene has nothing on the GPU: every existing tile goes up again.
    this.store.markAllDirty();
  }

  private get store(): SparseMaskTiles {
    return this.deps.editor.rasterFor(FRESHWATER_LAYER_ID);
  }

  /** Phase 8 player render: this layer's containers, for EditorScene.renderRegion to hide. */
  containersFor(layerId: string): Container[] {
    return layerId === FRESHWATER_LAYER_ID ? [this.container] : [];
  }

  /** Once per frame and before every export chunk. */
  update(): void {
    if (this.destroyed) return;
    const doc = this.deps.editor.doc;
    if (doc !== this.lastDoc) {
      this.lastDoc = doc;
      const layer = findFreshwaterLayer(doc);
      if (layer !== this.layer) {
        this.layer = layer;
        this.container.visible = !!layer && layer.visible;
        this.writeParams();
      }
    }
    const look = this.deps.look;
    if (look.version !== this.lastLookVersion) {
      this.lastLookVersion = look.version;
      this.writeLook(look.look);
    }
    const store = this.store;
    if (store.hasDirty('render')) for (const key of store.drain('render')) this.uploadTile(store, key);
    // Land appearing / disappearing under a lake, or the store swapping a land tile's array.
    for (const [key, t] of this.tiles) {
      const land = this.deps.landSource(key);
      if (land !== t.land) {
        t.land = land;
        const src = land ?? this.deps.empty;
        t.shader.resources.uLand = src;
        t.shader.resources.uLandSampler = src.style;
      }
    }
    this.updatePreview();
  }

  teardown(): void {
    this.destroyed = true;
    for (const t of this.tiles.values()) {
      this.deps.look.untrack(t.shader);
      t.source?.destroy();
    }
    this.tiles.clear();
    this.gpuBytes = 0;
    this.container.destroy({ children: true });
    this.preview.destroy();
  }

  // ---------------------------------------------------------------------------- look

  private writeLook(look: LookSettings): void {
    const u = this.freshLook.uniforms as Record<string, Float32Array>;
    u.uFreshFill.set(parseColour(look.freshwaterColour) ?? [0.55, 0.75, 0.77, 0.4]);
    u.uFreshOutline.set(parseColour(look.freshwaterOutlineColour) ?? [0.2, 0.18, 0.13, 1]);
    u.uFreshParams[0] = look.freshwaterOutlineWidth;
    // Memory Governor steps 2-3 drop the shore glow, as the terrain shader drops its shallow glow.
    u.uFreshParams[1] = look.freshwaterGlow * this.quality;
    this.freshLook.update();
  }

  /** Memory Governor quality (EditorScene.onGovernorChange): 1 normal, 0 at steps 2-3 (ED3a 8). */
  setQuality(quality: number): void {
    if (quality === this.quality) return;
    this.quality = quality;
    this.writeLook(this.deps.look.look);
  }

  private writeParams(): void {
    const u = this.freshLook.uniforms as Record<string, Float32Array>;
    u.uFreshParams[2] = this.layer?.opacity ?? 1;
    this.freshLook.update();
  }

  // ---------------------------------------------------------------------------- tiles

  private makeTile(key: number): FreshTile {
    const [tx, ty] = tileCoords(key);
    const tws = this.store.tileWorldSize;
    const look = this.deps.look.tileResources() as Record<string, unknown>;
    const land = this.deps.landSource(key);
    const landSrc = land ?? this.deps.empty;
    const shader = Shader.from({
      gl: { vertex: FRESH_GL_VERTEX, fragment: FRESH_GL_FRAGMENT, name: 'ww-freshwater' },
      gpu: { vertex: { entryPoint: 'mainVert', source: FRESH_WGSL }, fragment: { entryPoint: 'mainFrag', source: FRESH_WGSL }, name: 'ww-freshwater' },
      resources: {
        uFresh: this.deps.empty,
        uFreshSampler: this.deps.empty.style,
        uLand: landSrc,
        uLandSampler: landSrc.style,
        uWater: look.uWater,
        uWaterSampler: look.uWaterSampler,
        tileUniforms: { uTileOrigin: { value: new Float32Array([tx * tws, ty * tws]), type: 'vec2<f32>' } },
        lookUniforms: look.lookUniforms,
        freshLook: this.freshLook,
      },
    });
    this.deps.look.track(shader); // the water texture arriving rebinds uWater
    const mesh = new Mesh({ geometry: this.deps.geometry, shader });
    mesh.position.set(tx * tws, ty * tws);
    this.container.addChild(mesh);
    const t: FreshTile = { mesh, shader, source: null, land };
    this.tiles.set(key, t);
    return t;
  }

  private uploadTile(store: SparseMaskTiles, key: number): void {
    const data = store.getTileByKey(key);
    let t = this.tiles.get(key);
    if (!data) {
      if (t) {
        this.deps.look.untrack(t.shader);
        if (t.source) {
          t.source.destroy();
          this.gpuBytes -= TILE_BYTES;
        }
        t.mesh.destroy();
        this.tiles.delete(key);
      }
      return;
    }
    t ??= this.makeTile(key);
    // The store replaced the array (undo / load / a worker's tile): bind a new source, THEN
    // destroy the old one - destroying a still-bound source is what Pixi warns about.
    const stale = t.source && t.source.resource !== data ? t.source : null;
    if (!t.source || stale) {
      t.source = new BufferImageSource({ resource: data, width: 512, height: 512, format: 'r8unorm', scaleMode: 'linear', addressMode: 'clamp-to-edge' });
      t.shader.resources.uFresh = t.source;
      t.shader.resources.uFreshSampler = t.source.style;
      if (stale) stale.destroy();
      else this.gpuBytes += TILE_BYTES;
    } else t.source.update();
  }

  // ---------------------------------------------------------------------------- lake preview

  private updatePreview(): void {
    const editor = this.deps.editor;
    const g = this.preview;
    const st = getLakePreview(editor);
    const point = editor.activeToolId === 'lake' ? st.point : null;
    if (!point) {
      if (this.previewKey) {
        this.previewKey = '';
        this.previewOutline = null;
        g.clear();
      }
      return;
    }
    const p = lakeParamsAt(editor, point.x, point.y);
    const shapeKey = `${p.x},${p.y},${p.size},${p.roughness},${p.detail},${p.seed},${p.stretchX ?? 1}`;
    const cam = editor.camera;
    const key = `${shapeKey}|${cam.version}`;
    if (key === this.previewKey) return;
    if (!this.previewOutline || !this.previewKey.startsWith(`${shapeKey}|`)) this.previewOutline = lakeOutline(p, 96);
    this.previewKey = key;
    const pts = this.previewOutline.map((q) => cam.worldToScreen(q));
    g.clear();
    if (pts.length < 3) return;
    g.poly(pts.flatMap((q) => [q.x, q.y]), true);
    g.fill({ color: 0x4aa3c8, alpha: 0.18 });
    g.poly(pts.flatMap((q) => [q.x, q.y]), true);
    g.stroke({ width: 2.5, color: 0x000000, alpha: 0.45 });
    g.poly(pts.flatMap((q) => [q.x, q.y]), true);
    g.stroke({ width: 1.25, color: 0xffffff, alpha: 0.95 });
  }
}
