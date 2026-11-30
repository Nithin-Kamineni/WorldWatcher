/** Draws the map-wide elevation layer (AU5): hill shading, height tint and contour lines, with the
 * `elevation` shader, one mesh per elevation tile that exists. Mirrors FreshwaterRenderer: EditorScene
 * owns one per build, calls `update()` once per frame and before every export chunk; the CPU tiles
 * are the truth (a context loss rebuilds from them).
 *
 * Per frame it only compares the document by identity, drains the store's 'render' channel (dirty
 * tiles upload), and re-points each tile at the land tile under it when that changed. */
import { BufferImageSource, Container, Mesh, Shader, UniformGroup, type MeshGeometry, type TextureSource } from 'pixi.js';
import { tileCoords, type SparseMaskTiles } from '../../engine/maskTiles';
import { ELEV_GL_FRAGMENT, ELEV_GL_VERTEX, ELEV_VERTICAL_PX, ELEV_WGSL } from '../../engine/shaders/elevation';
import type { Editor } from '../core/Editor';
import { ELEVATION_LAYER_ID, elevationParams, findElevationLayer } from '../core/document/elevation';
import type { Layer, MapProjectDoc } from '../core/document/types';
import { parseColour } from '../core/theme/resolve';
import type { TerrainLook } from './TerrainLook';

interface ElevTile {
  mesh: Mesh<MeshGeometry, Shader>;
  shader: Shader;
  source: BufferImageSource | null;
  land: TextureSource | null;
}

export interface ElevationRendererDeps {
  editor: Editor;
  look: TerrainLook;
  geometry: MeshGeometry;
  empty: BufferImageSource;
  landSource: (key: number) => TextureSource | null;
}

const TILE_BYTES = 512 * 512;

export class ElevationRenderer {
  /** Over the land and paint layers, under freshwater (inside the look root). */
  readonly container = new Container({ label: 'ww-elevation' });
  gpuBytes = 0;

  private readonly deps: ElevationRendererDeps;
  private readonly tiles = new Map<number, ElevTile>();
  private readonly elevLook: UniformGroup;
  private lastDoc: MapProjectDoc | null = null;
  private layer: Layer | undefined;
  private destroyed = false;

  constructor(deps: ElevationRendererDeps) {
    this.deps = deps;
    this.elevLook = new UniformGroup({
      uElevContour: { value: new Float32Array(4), type: 'vec4<f32>' },
      uElevParams: { value: new Float32Array(4), type: 'vec4<f32>' },
      uElevParams2: { value: new Float32Array(4), type: 'vec4<f32>' },
    });
    this.writeParams();
    this.store.markAllDirty();
  }

  private get store(): SparseMaskTiles {
    return this.deps.editor.rasterFor(ELEVATION_LAYER_ID);
  }

  containersFor(layerId: string): Container[] {
    return layerId === ELEVATION_LAYER_ID ? [this.container] : [];
  }

  update(): void {
    if (this.destroyed) return;
    const doc = this.deps.editor.doc;
    if (doc !== this.lastDoc) {
      this.lastDoc = doc;
      const layer = findElevationLayer(doc);
      if (layer !== this.layer) {
        this.layer = layer;
        this.container.visible = !!layer && layer.visible;
        this.writeParams();
      }
    }
    const store = this.store;
    if (store.hasDirty('render')) for (const key of store.drain('render')) this.uploadTile(store, key);
    for (const [key, t] of this.tiles) {
      const land = this.deps.landSource(key);
      if (land !== t.land) {
        t.land = land;
        const src = land ?? this.deps.empty;
        t.shader.resources.uLand = src;
        t.shader.resources.uLandSampler = src.style;
      }
    }
  }

  teardown(): void {
    this.destroyed = true;
    for (const t of this.tiles.values()) t.source?.destroy();
    this.tiles.clear();
    this.gpuBytes = 0;
    this.container.destroy({ children: true });
  }

  private writeParams(): void {
    const p = elevationParams(this.layer);
    const u = this.elevLook.uniforms as Record<string, Float32Array>;
    const c = parseColour(p.contourColour) ?? [0.35, 0.27, 0.2, 1];
    u.uElevContour.set([c[0], c[1], c[2], p.contours ? p.contourOpacity : 0]);
    u.uElevParams.set([p.interval, p.indexEvery, p.hillshade, p.tint]);
    u.uElevParams2.set([this.layer?.opacity ?? 1, 1 / this.store.scale, ELEV_VERTICAL_PX, 0]);
    this.elevLook.update();
  }

  private makeTile(key: number): ElevTile {
    const [tx, ty] = tileCoords(key);
    const tws = this.store.tileWorldSize;
    const look = this.deps.look.tileResources() as Record<string, unknown>;
    const land = this.deps.landSource(key);
    const landSrc = land ?? this.deps.empty;
    const shader = Shader.from({
      gl: { vertex: ELEV_GL_VERTEX, fragment: ELEV_GL_FRAGMENT, name: 'ww-elevation' },
      gpu: { vertex: { entryPoint: 'mainVert', source: ELEV_WGSL }, fragment: { entryPoint: 'mainFrag', source: ELEV_WGSL }, name: 'ww-elevation' },
      resources: {
        uElev: this.deps.empty,
        uElevSampler: this.deps.empty.style,
        uLand: landSrc,
        uLandSampler: landSrc.style,
        tileUniforms: { uTileOrigin: { value: new Float32Array([tx * tws, ty * tws]), type: 'vec2<f32>' } },
        lookUniforms: look.lookUniforms,
        elevLook: this.elevLook,
      },
    });
    const mesh = new Mesh({ geometry: this.deps.geometry, shader });
    mesh.position.set(tx * tws, ty * tws);
    this.container.addChild(mesh);
    const t: ElevTile = { mesh, shader, source: null, land };
    this.tiles.set(key, t);
    return t;
  }

  private uploadTile(store: SparseMaskTiles, key: number): void {
    const data = store.getTileByKey(key);
    let t = this.tiles.get(key);
    if (!data) {
      if (t) {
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
      t.shader.resources.uElev = t.source;
      t.shader.resources.uElevSampler = t.source.style;
      if (stale) stale.destroy();
      else this.gpuBytes += TILE_BYTES;
    } else t.source.update();
  }
}
