/** The light map (Phase 7): every light's lit polygon drawn additively into one render texture,
 * which a composite quad multiplies over the map (engine/shaders/light.ts). Shared by the map
 * editor's lighting preview and the play map; knows nothing about either - callers hand it lights
 * already in its world space (image px in the editor, stage px on the play map) with their
 * occluded polygons (editor/core/battle/lightMath.ts).
 *
 * The render texture is the world at `scale` (lightMapScale: half size, <= 2048 px long edge), so
 * an 8K map costs one 2048² RGBA8 target. It is redrawn only when `render()` is called - callers
 * do that when a light, wall or flicker value changed, never on a pan or zoom. A mesh's geometry is
 * rebuilt only when its polygon array changes identity (the polygon cache keeps it while nothing
 * in range moved). Everything is CPU state; after a context loss `build()` remakes it all. */
import { BufferImageSource, Container, Matrix, Mesh, MeshGeometry, RenderTexture, Shader, type Renderer, type TextureSource } from 'pixi.js';
import { COMPOSITE_GL_FRAGMENT, COMPOSITE_GL_VERTEX, COMPOSITE_WGSL, LIGHT_GL_FRAGMENT, LIGHT_GL_VERTEX, LIGHT_WGSL } from './shaders/light';
import { fanGeometry } from '../editor/core/battle/lightMath';

/** One light, ready to draw (world px). */
export interface LightDraw {
  id: string;
  x: number;
  y: number;
  brightPx: number;
  dimPx: number;
  rgb: readonly [number, number, number];
  /** intensity x flicker */
  gain: number;
  /** Flat lit ring (world px), from LightPolygonCache - kept by identity while unchanged. */
  polygon: readonly number[];
}

interface LightMesh {
  mesh: Mesh<MeshGeometry, Shader>;
  shader: Shader;
  polygon: readonly number[] | null;
}

type UniformGroupLike = { uniforms: Record<string, Float32Array>; update(): void };

export class LightMap {
  private renderer: Renderer | null = null;
  private root = new Container();
  private meshes = new Map<string, LightMesh>();
  private rt: RenderTexture | null = null;
  private black: BufferImageSource | null = null;
  private width = 1;
  private height = 1;
  scale = 0.25;
  /** Lights drawn by the last render (tests / stats). */
  drawn = 0;
  renders = 0;

  build(renderer: Renderer): void {
    this.renderer = renderer;
    this.black = new BufferImageSource({ resource: new Uint8Array([0, 0, 0, 255]), width: 1, height: 1, format: 'rgba8unorm', scaleMode: 'linear' });
    this.root = new Container();
    this.meshes.clear();
    this.rt = null;
  }

  teardown(): void {
    for (const m of this.meshes.values()) m.mesh.destroy();
    this.meshes.clear();
    this.root.destroy({ children: true });
    this.root = new Container();
    this.rt?.destroy(true);
    this.rt = null;
    this.black?.destroy();
    this.black = null;
    this.renderer = null;
  }

  /** The world size the map covers and its scale; remakes the target when either changed. */
  setSize(width: number, height: number, scale: number): void {
    if (this.rt && width === this.width && height === this.height && scale === this.scale) return;
    this.width = width;
    this.height = height;
    this.scale = scale;
    this.rt?.destroy(true);
    this.rt = RenderTexture.create({ width: Math.max(1, Math.ceil(width * scale)), height: Math.max(1, Math.ceil(height * scale)), resolution: 1, scaleMode: 'linear', antialias: false });
  }

  /** GPU memory held: the RGBA8 target plus each light's polygon mesh (ED7a 10 - counted in
   * EditorScene.gpuBytes, so the Memory Governor sees it). */
  get gpuBytes(): number {
    let bytes = this.rt ? this.rt.source.pixelWidth * this.rt.source.pixelHeight * 4 : 0;
    for (const m of this.meshes.values()) bytes += meshBytes(m.mesh);
    return bytes;
  }

  /** The light map (black 1x1 until the first render). */
  get source(): TextureSource {
    return this.rt?.source ?? this.black!;
  }

  /** A 1x1 black texture: what a composite binds when lights must not show (export, preview off). */
  get blackSource(): TextureSource {
    return this.black!;
  }

  /** UV scale of the target's last row / column (the target is ceil(world x scale) texels). */
  get uvScale(): [number, number] {
    if (!this.rt) return [1, 1];
    return [(this.width * this.scale) / this.rt.width, (this.height * this.scale) / this.rt.height];
  }

  /** Sync meshes to `lights` (create, update uniforms, rebuild geometry on a new polygon, drop gone). */
  sync(lights: readonly LightDraw[]): void {
    const seen = new Set<string>();
    for (const l of lights) {
      seen.add(l.id);
      let m = this.meshes.get(l.id);
      if (!m) {
        const shader = Shader.from({
          gl: { vertex: LIGHT_GL_VERTEX, fragment: LIGHT_GL_FRAGMENT, name: 'ww-light' },
          gpu: { vertex: { entryPoint: 'mainVert', source: LIGHT_WGSL }, fragment: { entryPoint: 'mainFrag', source: LIGHT_WGSL }, name: 'ww-light' },
          resources: {
            lightUniforms: {
              uCentre: { value: new Float32Array(4), type: 'vec4<f32>' },
              uColour: { value: new Float32Array(4), type: 'vec4<f32>' },
            },
          },
        });
        const mesh = new Mesh({ geometry: emptyGeometry(), shader });
        mesh.blendMode = 'add';
        this.root.addChild(mesh);
        m = { mesh, shader, polygon: null };
        this.meshes.set(l.id, m);
      }
      if (m.polygon !== l.polygon) {
        m.polygon = l.polygon;
        const old = m.mesh.geometry;
        m.mesh.geometry = l.polygon.length >= 6 ? polygonGeometry(l.x, l.y, l.polygon) : emptyGeometry();
        old.destroy();
      }
      m.mesh.visible = l.polygon.length >= 6 && l.gain > 0;
      const g = m.shader.resources.lightUniforms as UniformGroupLike;
      const c = g.uniforms.uCentre;
      const col = g.uniforms.uColour;
      if (c[0] !== l.x || c[1] !== l.y || c[2] !== l.brightPx || c[3] !== l.dimPx || col[0] !== l.rgb[0] || col[1] !== l.rgb[1] || col[2] !== l.rgb[2] || col[3] !== l.gain) {
        c[0] = l.x;
        c[1] = l.y;
        c[2] = l.brightPx;
        c[3] = l.dimPx;
        col[0] = l.rgb[0];
        col[1] = l.rgb[1];
        col[2] = l.rgb[2];
        col[3] = l.gain;
        g.update();
      }
    }
    for (const [id, m] of this.meshes) {
      if (seen.has(id)) continue;
      m.mesh.destroy();
      this.meshes.delete(id);
    }
    this.drawn = lights.length;
  }

  /** Draw every light into the target (clears it first). */
  render(): void {
    const r = this.renderer;
    if (!r || !this.rt) return;
    this.renders++;
    r.render({ container: this.root, target: this.rt, clear: true, clearColor: [0, 0, 0, 0], transform: new Matrix(this.scale, 0, 0, this.scale, 0, 0) });
  }
}

function polygonGeometry(cx: number, cy: number, ring: readonly number[]): MeshGeometry {
  const { positions, indices } = fanGeometry(cx, cy, ring);
  return new MeshGeometry({ positions, uvs: new Float32Array(positions.length), indices });
}

function emptyGeometry(): MeshGeometry {
  return new MeshGeometry({ positions: new Float32Array(6), uvs: new Float32Array(6), indices: new Uint32Array([0, 1, 2]) });
}

// ------------------------------------------------------------------------------ composite quad

export interface CompositeQuad {
  mesh: Mesh<MeshGeometry, Shader>;
  /** Bind the light map (or a black texture) and the "removed here" mask (or a black one). */
  bind(light: TextureSource, mask: TextureSource, maskUv?: readonly [number, number]): void;
  /** `ambient` = multiply rgb of full darkness (lightMath `ambientMultiply`); mode 0 night, 1 glow. */
  set(mode: 0 | 1, ambient: readonly [number, number, number], glowGain?: number): void;
  /** The quad's size and the light map's UV scale (LightMap.uvScale), carried by the geometry. */
  resize(width: number, height: number, lightUv: readonly [number, number]): void;
  destroy(): void;
}

/** A quad over (0, 0)-(width, height) in its parent's space drawing the lighting composite. Night
 * = 'multiply' blend; glow = 'screen'. */
export function createCompositeQuad(width: number, height: number, light: TextureSource, mask: TextureSource): CompositeQuad {
  const shader = Shader.from({
    gl: { vertex: COMPOSITE_GL_VERTEX, fragment: COMPOSITE_GL_FRAGMENT, name: 'ww-light-composite' },
    gpu: { vertex: { entryPoint: 'mainVert', source: COMPOSITE_WGSL }, fragment: { entryPoint: 'mainFrag', source: COMPOSITE_WGSL }, name: 'ww-light-composite' },
    resources: {
      uLight: light,
      uLightSampler: light.style,
      uMask: mask,
      uMaskSampler: mask.style,
      compUniforms: {
        uAmbient: { value: new Float32Array([1, 1, 1, 1]), type: 'vec4<f32>' },
        uParams: { value: new Float32Array([0, 0.3, 1, 1]), type: 'vec4<f32>' },
      },
    },
  });
  const quadGeometry = (w: number, h: number, u: number, v: number) =>
    new MeshGeometry({ positions: new Float32Array([0, 0, w, 0, w, h, 0, h]), uvs: new Float32Array([0, 0, u, 0, u, v, 0, v]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) });
  const mesh = new Mesh({ geometry: quadGeometry(width, height, 1, 1), shader });
  mesh.blendMode = 'multiply';
  const group = () => shader.resources.compUniforms as UniformGroupLike;
  // The geometry's UVs carry the light map's scale; the mask's UV is canvas 0..1, so divide it out.
  let luv: readonly [number, number] = [1, 1];
  let mu: readonly [number, number] = [1, 1];
  let sizeKey = `${width},${height},1,1`;
  const writeMaskUv = () => {
    const p = group().uniforms.uParams;
    const x = mu[0] / luv[0];
    const y = mu[1] / luv[1];
    if (p[2] === x && p[3] === y) return;
    p[2] = x;
    p[3] = y;
    group().update();
  };
  return {
    mesh,
    bind(l, m, maskUv) {
      if (shader.resources.uLight !== l) {
        shader.resources.uLight = l;
        shader.resources.uLightSampler = l.style;
      }
      if (shader.resources.uMask !== m) {
        shader.resources.uMask = m;
        shader.resources.uMaskSampler = m.style;
      }
      mu = maskUv ?? [1, 1];
      writeMaskUv();
    },
    set(mode, ambient, glowGain = 0.3) {
      const g = group();
      const a = g.uniforms.uAmbient;
      const p = g.uniforms.uParams;
      if (a[0] === ambient[0] && a[1] === ambient[1] && a[2] === ambient[2] && p[0] === mode && p[1] === glowGain) return;
      a[0] = ambient[0];
      a[1] = ambient[1];
      a[2] = ambient[2];
      p[0] = mode;
      p[1] = glowGain;
      g.update();
      mesh.blendMode = mode === 0 ? 'multiply' : 'screen';
    },
    resize(w, h, lightUv) {
      // Cheap when nothing changed (callers may call it every frame).
      const key = `${w},${h},${lightUv[0]},${lightUv[1]}`;
      if (key === sizeKey) return;
      sizeKey = key;
      const old = mesh.geometry;
      mesh.geometry = quadGeometry(w, h, lightUv[0], lightUv[1]);
      old.destroy();
      luv = lightUv;
      writeMaskUv();
    },
    destroy() {
      mesh.destroy();
    },
  };
}

/** Vertex + index bytes of a light's mesh (positions, uvs, indices). */
function meshBytes(mesh: Mesh<MeshGeometry, Shader>): number {
  const g = mesh.geometry;
  return (g.positions?.byteLength ?? 0) + (g.uvs?.byteLength ?? 0) + (g.indices?.byteLength ?? 0);
}
