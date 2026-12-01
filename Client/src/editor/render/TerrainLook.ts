/** The map's look on the GPU (Phase 2): the ONE `lookUniforms` group every terrain tile shares,
 * the theme textures, and the `grade` filter. EditorScene owns one, rebuilds it with the scene
 * after a context loss (`build`), and calls `sync` once per frame - which costs an identity
 * compare unless the document's theme / overrides or the Look panel's live preview changed.
 *
 * Nothing in here is the truth: the look is resolved from the document every time (pure,
 * editor/core/theme), and the textures from page-lifetime ImageBitmaps (themeTextures.ts). */
import { BufferImageSource, Filter, GlProgram, GpuProgram, ImageSource, UniformGroup, type Application, type Shader, type TextureSource } from 'pixi.js';
import { GRADE_GL_FRAGMENT, GRADE_GL_VERTEX, GRADE_WGSL } from '../../engine/shaders/grade';
import { LOOK_UNIFORM_NAMES, type LookUniformName } from '../../engine/shaders/terrain';
import type { MapProjectDoc } from '../core/document/types';
import { FX_WORLD_PER_UNIT, gradeActive, lookUniforms, resolveLook, type LookOverrides, type LookSettings } from '../core/theme';
import { loadThemeTexture, loadThemeTextureSmall, type ThemeTextureKind } from './themeTextures';

type Slot = 'uWater' | 'uGround' | 'uPattern';

const PATTERN_FOR: Partial<Record<LookSettings['coastStyle'], string>> = { hatch: 'water_hatch', dashes: 'water_dashes' };

interface SlotState {
  kind: ThemeTextureKind;
  /** The texture name the look wants ('' = none). */
  want: string;
  /** What is bound now ('' = the white placeholder). */
  bound: string;
  source: TextureSource | null;
  width: number;
  height: number;
  /** ED2L 2: the bound texture is the 1/8 preview, sampled as if it were `width` x `height`;
   * the original replaces it when it lands. */
  small?: boolean;
}

export class TerrainLook {
  look: LookSettings;
  /** Bytes of theme textures on the GPU (mip chains included). */
  gpuBytes = 0;
  /** Bumped whenever the look or a texture changes (tests / perf harness). */
  version = 0;

  private app: Application | null = null;
  private white: BufferImageSource | null = null;
  private group: UniformGroup | null = null;
  private gradeGroup: UniformGroup | null = null;
  filter: Filter | null = null;
  private shaders = new Set<Shader>();
  private slots: Record<Slot, SlotState> = {
    uWater: { kind: 'water', want: '', bound: '', source: null, width: 1024, height: 1024 },
    uGround: { kind: 'ground', want: '', bound: '', source: null, width: 1024, height: 1024 },
    uPattern: { kind: 'patterns', want: '', bound: '', source: null, width: 256, height: 256 },
  };
  private lastDoc: MapProjectDoc | null = null;
  private lastPreview: LookOverrides | null = null;
  private view = new Float32Array([0, 0, 1, 0]);
  private loading = new Set<Promise<void>>();
  /** Plan/10 GLB-S3: the vignette is left out of this pass (a globe map's export / publish). */
  private vignetteOff = false;

  constructor(doc: MapProjectDoc) {
    this.look = resolveLook(doc.themeId, doc.themeOverrides, doc.mode);
  }

  // ---------------------------------------------------------------------------- lifetime

  build(app: Application): void {
    this.app = app;
    this.shaders.clear();
    this.gpuBytes = 0;
    this.white = new BufferImageSource({ resource: new Uint8Array([255, 255, 255, 255]), width: 1, height: 1, format: 'rgba8unorm', addressMode: 'repeat', scaleMode: 'linear' });
    const u: Record<string, { value: Float32Array; type: 'vec4<f32>' }> = {};
    for (const n of LOOK_UNIFORM_NAMES) u[n] = { value: new Float32Array(4), type: 'vec4<f32>' };
    this.group = new UniformGroup(u);
    this.gradeGroup = new UniformGroup({
      uView: { value: this.view, type: 'vec4<f32>' },
      uCanvas: { value: new Float32Array(4), type: 'vec4<f32>' },
      uStop0: { value: new Float32Array(4), type: 'vec4<f32>' },
      uStop1: { value: new Float32Array(4), type: 'vec4<f32>' },
      uStop2: { value: new Float32Array(4), type: 'vec4<f32>' },
      uStop3: { value: new Float32Array(4), type: 'vec4<f32>' },
      uParams: { value: new Float32Array(4), type: 'vec4<f32>' },
    });
    this.filter = new Filter({
      glProgram: GlProgram.from({ vertex: GRADE_GL_VERTEX, fragment: GRADE_GL_FRAGMENT, name: 'ww-grade' }),
      gpuProgram: GpuProgram.from({ vertex: { source: GRADE_WGSL, entryPoint: 'mainVertex' }, fragment: { source: GRADE_WGSL, entryPoint: 'mainFragment' } }),
      resources: { gradeUniforms: this.gradeGroup },
    });
    // Every GPU texture went with the old context: rebind from the cached bitmaps.
    for (const s of Object.values(this.slots)) {
      s.bound = '';
      s.source = null;
    }
    this.lastDoc = null;
    this.lastPreview = null;
  }

  teardown(): void {
    for (const s of Object.values(this.slots)) {
      s.source?.destroy();
      s.source = null;
      s.bound = '';
    }
    this.shaders.clear();
    this.app = null;
    this.gpuBytes = 0;
  }

  /** Resources a terrain tile shader binds (spread into Shader.from's `resources`). */
  tileResources(): Record<string, unknown> {
    const r: Record<string, unknown> = { lookUniforms: this.group! };
    for (const slot of Object.keys(this.slots) as Slot[]) {
      const src = this.slots[slot].source ?? this.white!;
      r[slot] = src;
      r[`${slot}Sampler`] = src.style;
    }
    return r;
  }

  /** Tile shaders to rebind when a texture arrives. */
  track(shader: Shader): void {
    this.shaders.add(shader);
  }

  untrack(shader: Shader): void {
    this.shaders.delete(shader);
  }

  /** Every texture the look wants is on the GPU (tests, and anything that must not capture the
   * flat-colour stand-in). */
  get texturesReady(): boolean {
    return Object.values(this.slots).every((s) => s.bound === s.want);
  }

  /** Resolves once every texture load started so far has landed or failed (export waits on it,
   * so a chunk never captures the flat-colour stand-in). */
  async settled(): Promise<void> {
    while (this.loading.size) await Promise.all([...this.loading]);
  }

  // ---------------------------------------------------------------------------- per frame

  /** Re-resolve when the document or the live preview changed. Returns whether the grade pass
   * has anything to draw. */
  sync(doc: MapProjectDoc, preview: LookOverrides | null): boolean {
    if (!this.group) return false;
    if (doc === this.lastDoc && preview === this.lastPreview) return this.gradeOn();
    const themeChanged = !this.lastDoc || doc.themeId !== this.lastDoc.themeId || doc.themeOverrides !== this.lastDoc.themeOverrides || doc.mode !== this.lastDoc.mode;
    const canvasChanged = !this.lastDoc || doc.canvas !== this.lastDoc.canvas;
    this.lastDoc = doc;
    if (!themeChanged && !canvasChanged && preview === this.lastPreview) return this.gradeOn();
    this.lastPreview = preview;
    this.look = resolveLook(doc.themeId, doc.themeOverrides, doc.mode, preview);
    this.slots.uWater.want = this.look.waterTexture === 'none' ? '' : this.look.waterTexture;
    this.slots.uGround.want = this.look.groundTexture === 'none' ? '' : this.look.groundTexture;
    this.slots.uPattern.want = PATTERN_FOR[this.look.coastStyle] ?? '';
    for (const slot of Object.keys(this.slots) as Slot[]) this.ensureTexture(slot);
    this.writeUniforms(doc);
    return this.gradeOn();
  }

  /** Plan/10 GLB-S3: leave the vignette out (true) or put it back. A globe map's exports - the
   * published render is what the Atlas page's globe wraps - must not darken the seam and the
   * poles; the per-pixel grade stays, and the paper grain is already periodic on a globe map
   * (grade.ts). EditorScene sets it only for the length of a region render, so the editor's own
   * flat view keeps its vignette. */
  setVignetteOff(off: boolean): void {
    if (this.vignetteOff === off) return;
    this.vignetteOff = off;
    const gg = this.gradeGroup;
    if (!gg) return;
    (gg.uniforms.uCanvas as Float32Array)[2] = off ? 0 : this.look.vignette;
    gg.update();
  }

  /** Whether the grade pass has anything to draw (the vignette counts unless it is left out). */
  private gradeOn(): boolean {
    const l = this.look;
    if (!this.vignetteOff) return gradeActive(l);
    return l.gradeAmount > 0.001 || l.paper > 0.001;
  }

  /** The world container's transform (screen px = canvas px * scale + xy). Cheap when unchanged. */
  setView(x: number, y: number, scale: number): void {
    const v = this.view;
    if (v[0] === x && v[1] === y && v[2] === scale) return;
    v[0] = x;
    v[1] = y;
    v[2] = scale;
    this.gradeGroup?.update();
  }

  // ---------------------------------------------------------------------------- internals

  private writeUniforms(doc: MapProjectDoc): void {
    const g = this.group!;
    const u = lookUniforms(this.look);
    const set = (name: LookUniformName, a: number, b: number, c: number, d: number) => {
      const arr = g.uniforms[name] as Float32Array;
      arr[0] = a;
      arr[1] = b;
      arr[2] = c;
      arr[3] = d;
    };
    const W = this.slots.uWater;
    const G = this.slots.uGround;
    const P = this.slots.uPattern;
    set('uCoast', ...u.coast);
    set('uGlowColour', ...u.glowColour);
    set('uOutline', ...u.outline);
    set('uWaterHsv', ...u.waterHsv);
    set('uWaterFlat', ...u.waterFlat, W.source && W.bound === W.want ? 1 : 0);
    set('uGroundTint', ...u.groundTint, 0);
    set('uGroundFlat', ...u.groundFlat, G.source && G.bound === G.want ? 1 : 0);
    set('uTexInfo', W.width, W.height, G.width, G.height);
    set('uPatternInfo', P.width, P.height, P.source && P.bound === P.want && P.want ? 1 : 0, FX_WORLD_PER_UNIT);
    set('uParams', u.style, u.fxWorld, u.glow, u.seed);
    // .w (Plan/10 GLB7): a globe map's width in world px - every shader on this group wraps its
    // noise lattices and texture repeats at the seam (coastEdge.ts coastNoiseW); 0 = flat.
    set('uParams2', u.outlineWidth, u.outlineBlend, u.textureScale, doc.canvas.projection === 'equirect' ? doc.canvas.width : 0);
    // AU5 sea depth bands: strength, count, spacing (world px), style index. Reference maths and
    // the reason there is no new raster: editor/core/theme/depthBands.ts.
    set('uDepth', ...u.depth);
    set('uDepthShallow', ...u.depthShallow, 0);
    set('uDepthDeep', ...u.depthDeep, 0);
    g.update();

    const gg = this.gradeGroup!;
    const canvas = gg.uniforms.uCanvas as Float32Array;
    canvas.set([doc.canvas.width, doc.canvas.height, this.vignetteOff ? 0 : u.vignette, u.gradeAmount]);
    for (let i = 0; i < 4; i++) (gg.uniforms[`uStop${i}`] as Float32Array).set(u.gradeStops.subarray(i * 4, i * 4 + 4));
    // .z (Plan/10 GLB-S3): a globe map's width - the paper grain's lattices wrap at the seam.
    (gg.uniforms.uParams as Float32Array).set([u.gradeCount, u.paper, doc.canvas.projection === 'equirect' ? doc.canvas.width : 0, 0]);
    gg.update();
    this.version++;
  }

  private ensureTexture(slot: Slot): void {
    const s = this.slots[slot];
    if (s.bound === s.want) return;
    if (!s.want) {
      this.bind(slot, null, '');
      return;
    }
    const want = s.want;
    const app = this.app;
    let fullLanded = false;
    // ED2L 2 (low-res first): a 1/8 copy (~50 kB) draws until the 2048² original lands. Not in
    // `loading`, so settled() / an export still waits for the original.
    if (s.kind === 'water' || s.kind === 'ground' || s.kind === 'patterns') {
      void loadThemeTextureSmall(s.kind, want).then((small) => {
        if (!small || fullLanded || this.app !== app || !this.app || s.want !== want || s.bound === want) return;
        const source = new ImageSource({ resource: small.bitmap, addressMode: 'repeat', scaleMode: 'linear', alphaMode: 'no-premultiply-alpha' });
        this.bind(slot, source, want, { width: small.fullWidth, height: small.fullHeight });
        if (this.lastDoc) this.writeUniforms(this.lastDoc);
      });
    }
    const job = loadThemeTexture(s.kind, want).then((bitmap) => {
      fullLanded = true;
      // Still wanted, still the same context?
      if (!bitmap || this.app !== app || !this.app || s.want !== want) return;
      const source = new ImageSource({
        resource: bitmap,
        addressMode: 'repeat',
        scaleMode: 'linear',
        mipmapFilter: 'linear',
        autoGenerateMipmaps: true,
        maxAnisotropy: 4,
        alphaMode: 'no-premultiply-alpha',
      });
      this.bind(slot, source, want);
      if (this.lastDoc) this.writeUniforms(this.lastDoc);
    });
    this.loading.add(job);
    void job.finally(() => this.loading.delete(job));
  }

  private bind(slot: Slot, source: TextureSource | null, name: string, logical?: { width: number; height: number }): void {
    const s = this.slots[slot];
    if (s.source) {
      this.gpuBytes -= texBytes(s.source.width, s.source.height);
      s.source.destroy();
    }
    s.source = source;
    s.bound = name;
    s.small = !!logical;
    if (source) {
      // The shaders tile by uTexInfo (texels): a small preview reports the original's size.
      s.width = logical?.width ?? source.width;
      s.height = logical?.height ?? source.height;
      this.gpuBytes += texBytes(source.width, source.height);
    }
    const src = source ?? this.white!;
    for (const sh of this.shaders) {
      sh.resources[slot] = src;
      sh.resources[`${slot}Sampler`] = src.style;
    }
  }
}

/** RGBA8 with a full mip chain. */
function texBytes(w: number, h: number): number {
  return Math.round(w * h * 4 * 1.34);
}
