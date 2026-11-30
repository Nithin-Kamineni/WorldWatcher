/** Draws RGBA colour-paint layers (Phase 3; editor/core/paint/colourLayer.ts) for EditorScene.
 *
 * One texture per painted colour tile (512² RGBA8 premultiplied = 2048² world px at 1:4), drawn
 * by up to four quads - one per LAND tile it covers - so each quad can clip the tint to the land
 * or the sea with that land tile's mask, exactly along the coastline the terrain shader draws
 * (engine/shaders/colourPaint.ts). The layer container carries the blend mode (EditorScene sets
 * it for every paint layer); opacity and target are uniforms (one pass, no alpha buffer).
 *
 * Per frame it only uploads dirty tiles (the store's 'render' channel, drained by EditorScene)
 * and re-points quads whose land tile source changed (an identity compare per quad). Everything
 * is rebuilt from the stores after a context loss (S4): `build` forgets all GPU objects and the
 * scene marks every tile dirty. */
import { BufferImageSource, Container, Mesh, MeshGeometry, Shader, UniformGroup, type TextureSource } from 'pixi.js';
import { tileCoords, tileKey, type SparseMaskTiles } from '../../engine/maskTiles';
import { COLOUR_PAINT_GL_FRAGMENT, COLOUR_PAINT_GL_VERTEX, COLOUR_PAINT_WGSL } from '../../engine/shaders/colourPaint';
import type { Editor } from '../core/Editor';
import type { Layer } from '../core/document/types';
import { colourTarget, isRgbaColourLayer } from '../core/paint/colourLayer';

interface Quad {
  mesh: Mesh<MeshGeometry, Shader>;
  shader: Shader;
  uniforms: UniformGroup;
  landKey: number;
  land: TextureSource | null;
}

interface PaintTile {
  source: BufferImageSource;
  quads: Quad[];
}

interface LayerState {
  layer: Layer;
  container: Container;
  tiles: Map<number, PaintTile>;
}

const TARGET_CODE = { all: 0, land: 1, water: 2 } as const;

export interface ColourPaintEnv {
  /** The shared theme uniform group (TerrainLook.tileResources().lookUniforms). */
  lookUniforms: unknown;
  /** Bound where a quad has no land tile (all sea) - EditorScene's empty R8 source. */
  empty: TextureSource;
  /** The uploaded land tile at a land tile key, or null (nothing painted there = sea). */
  landSource: (key: number) => TextureSource | null;
}

export class ColourPaintRenderer {
  private readonly editor: Editor;
  private env: ColourPaintEnv | null = null;
  private geometry: MeshGeometry | null = null;
  private layers = new Map<string, LayerState>();
  /** Land tile side in world px (the document raster's tile). */
  private landTws = 1024;
  gpuBytes = 0;

  constructor(editor: Editor) {
    this.editor = editor;
  }

  owns(layer: Layer): boolean {
    return isRgbaColourLayer(layer);
  }

  build(env: ColourPaintEnv): void {
    this.env = env;
    this.layers.clear();
    this.gpuBytes = 0;
    const raster = this.editor.doc.raster;
    this.landTws = raster.tileSize / raster.scale;
    const s = this.landTws;
    this.geometry = new MeshGeometry({
      positions: new Float32Array([0, 0, s, 0, s, s, 0, s]),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    });
  }

  teardown(): void {
    for (const st of this.layers.values()) for (const t of st.tiles.values()) t.source.destroy();
    this.layers.clear();
    this.env = null;
    this.gpuBytes = 0;
  }

  /** A layer view appeared (EditorScene.syncStructure): its tiles arrive through `upload`. */
  attach(layer: Layer, container: Container): void {
    this.layers.set(layer.id, { layer, container, tiles: new Map() });
  }

  detach(layerId: string): void {
    const st = this.layers.get(layerId);
    if (!st) return;
    for (const t of st.tiles.values()) this.dropTile(t);
    this.layers.delete(layerId);
  }

  /** Opacity / target changed (the layer object changed identity). */
  applyProps(layer: Layer): void {
    const st = this.layers.get(layer.id);
    if (!st) return;
    st.layer = layer;
    const target = TARGET_CODE[colourTarget(layer, this.editor.doc)];
    for (const t of st.tiles.values()) for (const q of t.quads) setParams(q.uniforms, layer.opacity, target);
  }

  upload(layerId: string, store: SparseMaskTiles, keys: number[]): void {
    const st = this.layers.get(layerId);
    if (!st || !this.env) return;
    for (const key of keys) {
      const data = store.getTileByKey(key);
      let t = st.tiles.get(key);
      if (!data) {
        if (t) {
          this.dropTile(t);
          st.tiles.delete(key);
        }
        continue;
      }
      if (t && t.source.resource !== data) {
        // The store replaced the array (undo / load / fill): a new source on the same quads.
        const fresh = this.makeSource(data, store.tileSize);
        this.gpuBytes -= t.source.width * t.source.height * 4;
        // Rebind BEFORE destroying: a source destroyed while still bound makes Pixi warn, and on
        // WebGPU a stale binding broke every frame once (CLAUDE.md, Phase 9 soak).
        const old = t.source;
        t.source = fresh;
        for (const q of t.quads) {
          q.shader.resources.uPaint = fresh;
          q.shader.resources.uPaintSampler = fresh.style;
        }
        old.destroy();
        continue;
      }
      if (!t) {
        t = this.makeTile(st, store, key, data);
        st.tiles.set(key, t);
      } else t.source.update();
    }
  }

  /** Re-point quads whose land tile was (re)uploaded or removed. Cheap: one compare per quad. */
  syncLand(): void {
    const env = this.env;
    if (!env) return;
    for (const st of this.layers.values())
      for (const t of st.tiles.values())
        for (const q of t.quads) {
          const src = env.landSource(q.landKey);
          if (src === q.land) continue;
          q.land = src;
          const use = src ?? env.empty;
          q.shader.resources.uLand = use;
          q.shader.resources.uLandSampler = use.style;
        }
  }

  private makeSource(data: Uint8Array, size: number): BufferImageSource {
    const source = new BufferImageSource({ resource: data, width: size, height: size, format: 'rgba8unorm', alphaMode: 'premultiplied-alpha', scaleMode: 'linear', addressMode: 'clamp-to-edge' });
    this.gpuBytes += size * size * 4;
    return source;
  }

  private makeTile(st: LayerState, store: SparseMaskTiles, key: number, data: Uint8Array): PaintTile {
    const env = this.env!;
    const source = this.makeSource(data, store.tileSize);
    const [cx, cy] = tileCoords(key);
    const ratio = Math.max(1, Math.round(store.tileWorldSize / this.landTws));
    const target = TARGET_CODE[colourTarget(st.layer, this.editor.doc)];
    const quads: Quad[] = [];
    const { width, height } = this.editor.doc.canvas;
    for (let j = 0; j < ratio; j++) {
      for (let i = 0; i < ratio; i++) {
        const lx = cx * ratio + i;
        const ly = cy * ratio + j;
        if (lx * this.landTws >= width || ly * this.landTws >= height) continue; // past the canvas
        const landKey = tileKey(lx, ly);
        const land = env.landSource(landKey);
        const use = land ?? env.empty;
        const uniforms = new UniformGroup({
          uTileOrigin: { value: new Float32Array([lx * this.landTws, ly * this.landTws]), type: 'vec2<f32>' },
          uPaintUv: { value: new Float32Array([i / ratio, j / ratio, 1 / ratio, 1 / ratio]), type: 'vec4<f32>' },
          uPaintParams: { value: new Float32Array([st.layer.opacity, target, 0, 0]), type: 'vec4<f32>' },
        });
        const shader = Shader.from({
          gl: { vertex: COLOUR_PAINT_GL_VERTEX, fragment: COLOUR_PAINT_GL_FRAGMENT, name: 'ww-colour-paint' },
          gpu: { vertex: { entryPoint: 'mainVert', source: COLOUR_PAINT_WGSL }, fragment: { entryPoint: 'mainFrag', source: COLOUR_PAINT_WGSL }, name: 'ww-colour-paint' },
          resources: {
            uPaint: source,
            uPaintSampler: source.style,
            uLand: use,
            uLandSampler: use.style,
            paintUniforms: uniforms,
            lookUniforms: env.lookUniforms,
          },
        });
        const mesh = new Mesh({ geometry: this.geometry!, shader });
        mesh.position.set(lx * this.landTws, ly * this.landTws);
        st.container.addChild(mesh);
        quads.push({ mesh, shader, uniforms, landKey, land });
      }
    }
    return { source, quads };
  }

  private dropTile(t: PaintTile): void {
    for (const q of t.quads) q.mesh.destroy();
    this.gpuBytes -= t.source.width * t.source.height * 4;
    t.source.destroy();
  }
}

function setParams(u: UniformGroup, opacity: number, target: number): void {
  const p = u.uniforms.uPaintParams as Float32Array;
  if (p[0] === opacity && p[1] === target) return;
  p[0] = opacity;
  p[1] = target;
  u.update();
}
