/// <reference types="@webgpu/types" />
/** The GPU jump-flooding distance field (Plan/04 §3.5 `jfa`, §4.1): WebGPU compute or WebGL2
 * ping-pong fragment passes, on the renderer's own device / context, writing the r16float
 * field texture the coast shader samples. The algorithm is `jfa.ts`; the shaders `shaders/jfa.ts`.
 *
 * INPUT is a coverage grid (0..255, land >= 128) the scene keeps on the CPU and uploads by dirty
 * rect, so the field is always re-derivable from CPU state (charter S4): after a context loss the
 * scene builds a new one of these and recomputes. Nothing here survives an Application.
 *
 * OUTPUT, the field encoding: one r16float per texel = signed distance to the coast in WORLD PX,
 * + = sea, clamped to ±FIELD_RANGE_WORLD (coast.ts decodes it with uFieldDecode = (1, 0)).
 *
 * `run(changed)` recomputes only what a change to the `changed` coverage rect can affect
 * (`jfaRegions`; a full 8K pass is ~1.5 ms on the RTX but 14-18 ms on an Iris Xe, a one-tile
 * stroke region 0.4 / 1.3-2.2 ms), `run(null)` everything. At most one is in flight: `busy` stays
 * true until the GPU has finished it, and the scene skips frames rather than queueing work
 * (backpressure, S1/S2) - the dirty rects it keeps accumulating are unioned into the next run. */
import { TextureSource, type Renderer } from 'pixi.js';
import { FIELD_RANGE_WORLD } from './distanceField';
import { fixedPointScale, fromHalf, jfaField, jfaRegions, jfaSteps, type Rect } from './jfa';
import { JFA_GL_JUMP, JFA_GL_RESOLVE, JFA_GL_SEED, JFA_GL_VERTEX, JFA_WGSL, JFA_WORKGROUP } from './shaders/jfa';

export type FieldBackend = 'webgpu' | 'webgl2';

export type DirtyRect = Rect;

export interface GpuDistanceField {
  readonly backend: FieldBackend;
  readonly width: number;
  readonly height: number;
  /** Upload the given rect of the full-size coverage grid. */
  uploadCover(cover: Uint8Array, rect: DirtyRect): void;
  /** Encode and submit one recompute: of what `changed` (coverage texels) can affect, or of
   * everything when null. The coverage must already be uploaded. */
  run(changed: DirtyRect | null): void;
  /** True while the last run is still executing on the GPU. */
  readonly busy: boolean;
  /** Plan/10 GLB7: the grid wraps left-right with this period in texels (globe maps); 0 = flat.
   * A change makes the next run a full one. */
  setWrap(wrapX: number): void;
  readonly wrapX: number;
  /** Resolves once the last run has finished on the GPU, with submit -> done in ms. */
  done(): Promise<number>;
  /** Read the target back as signed world px (tests and the startup self-test only). */
  readback(): Promise<Float32Array>;
  destroy(): void;
}

interface WebGpuRendererLike {
  name: string;
  gpu: { device: GPUDevice };
  texture: { getGpuSource(source: TextureSource): GPUTexture };
}
interface WebGlRendererLike {
  name: string;
  gl: WebGL2RenderingContext;
  texture: { getGlSource(source: TextureSource): { texture: WebGLTexture } };
  resetState(): void;
}

/** A GPU field for this renderer writing into `target` (an r16float TextureSource of
 * `width`x`height`), or null when the backend cannot do it (no float render target etc.). */
export function createGpuDistanceField(renderer: Renderer, target: TextureSource, worldPerTexel: number): GpuDistanceField | null {
  try {
    if ((renderer as unknown as { name: string }).name === 'webgpu') return new WebGpuField(renderer as unknown as WebGpuRendererLike, target, worldPerTexel);
    if ((renderer as unknown as { name: string }).name === 'webgl') return new WebGl2Field(renderer as unknown as WebGlRendererLike, target, worldPerTexel);
  } catch (e) {
    console.warn('[field] GPU distance field unavailable, using the CPU worker:', e);
  }
  return null;
}

/** Max |GPU - reference| (world px) the self-test accepts: half-float rounding of a value <= 256
 * is <= 0.125, and f32-vs-f64 ties can pick an equally near seed. */
export const SELF_TEST_TOLERANCE = 0.5;

/** The synthetic mask the startup self-test (and e2e) checks: a soft disc, a hard blob, a
 * one-texel line and a lone point, so every seed case and both signs are exercised. `rollX`
 * (Plan/10 GLB-S3) rolls it left by that many texels, wrapping round: rolled by 100 the blob and
 * the line straddle x = 0 / x = w, which is what the wrapped self-test needs. */
export function selfTestCover(w = 128, h = 128, rollX = 0): Uint8Array {
  const cover = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x0 = 0; x0 < w; x0++) {
      const x = rollX ? (x0 + rollX) % w : x0;
      const px = x + 0.5;
      const py = y + 0.5;
      const disc = Math.max(0, Math.min(1, 22.3 - Math.hypot(px - 40.2, py - 44.7) + 0.5));
      const blob = Math.hypot(px - 92, py - 30) < 14 || (px > 80 && px < 112 && py > 70 && py < 84) ? 1 : 0;
      const line = Math.abs(py - 0.4 * px - 60) < 0.5 ? 1 : 0;
      const point = x === 100 && y === 110 ? 1 : 0;
      cover[y * w + x0] = Math.round(Math.max(disc, blob, line, point) * 255);
    }
  }
  return cover;
}

/** Run the GPU field on `selfTestCover` and compare it with the TS reference. Used once per
 * backend at startup: a driver that compiles the shaders but computes garbage falls back to
 * the CPU worker instead of drawing wrong coasts. Plan/10 GLB-S3: the same field is then run
 * again WRAPPED (a globe map's field: period = the width) on the cover rolled across the seam and
 * compared with the wrapped reference; either failing fails the test. */
export async function selfTestGpuField(renderer: Renderer, worldPerTexel: number): Promise<{ ok: boolean; maxError: number; backend: FieldBackend | null; reason?: string }> {
  const w = 128;
  const h = 128;
  const target = new TextureSource({ width: w, height: h, format: 'r16float', scaleMode: 'nearest' });
  const field = createGpuDistanceField(renderer, target, worldPerTexel);
  if (!field) {
    target.destroy();
    return { ok: false, maxError: Infinity, backend: null, reason: 'unavailable' };
  }
  try {
    const check = async (cover: Uint8Array, wrapX: number): Promise<number> => {
      field.setWrap(wrapX);
      field.uploadCover(cover, { x0: 0, y0: 0, x1: w, y1: h });
      field.run(null);
      const got = await field.readback();
      return selfTestError(got, jfaField({ cover, width: w, height: h }, worldPerTexel, wrapX).field);
    };
    const flat = await check(selfTestCover(w, h), 0);
    if (!(flat <= SELF_TEST_TOLERANCE)) return { ok: false, maxError: flat, backend: field.backend };
    const wrapped = await check(selfTestCover(w, h, SELF_TEST_ROLL), w);
    const maxError = Math.max(flat, wrapped);
    return { ok: wrapped <= SELF_TEST_TOLERANCE, maxError, backend: field.backend, ...(wrapped <= SELF_TEST_TOLERANCE ? {} : { reason: 'wrapped (globe) field' }) };
  } catch (e) {
    return { ok: false, maxError: Infinity, backend: field.backend, reason: String(e) };
  } finally {
    field.destroy();
    target.destroy();
  }
}

/** How far the wrapped self-test rolls its cover (texels): puts the blob and the line on the seam. */
export const SELF_TEST_ROLL = 100;

/** Max |got - want| (world px); NaN anywhere = Infinity. */
export function selfTestError(got: Float32Array, want: Float32Array): number {
  let maxError = 0;
  for (let i = 0; i < want.length; i++) maxError = Math.max(maxError, Math.abs(got[i] - want[i]) || (Number.isNaN(got[i]) ? Infinity : 0));
  return maxError;
}

/** Yield one task without setTimeout's 4 ms nesting clamp (polling a WebGL fence). */
const tick = new MessageChannel();
const waiting: Array<() => void> = [];
tick.port1.onmessage = () => waiting.shift()?.();
const nextTick = () =>
  new Promise<void>((r) => {
    waiting.push(r);
    tick.port2.postMessage(0);
  });

// ------------------------------------------------------------------------------------- WebGPU

const PARAM_STRIDE = 256; // minUniformBufferOffsetAlignment's maximum

class WebGpuField implements GpuDistanceField {
  readonly backend = 'webgpu' as const;
  readonly width: number;
  readonly height: number;
  private inFlight = 0;

  get busy(): boolean {
    return this.inFlight > 0;
  }

  private readonly device: GPUDevice;
  private readonly renderer: WebGpuRendererLike;
  private readonly target: TextureSource;
  private readonly steps: number[];
  private readonly rowWords: number;
  private readonly mask: GPUTexture;
  private readonly seeds: GPUTexture[];
  private readonly out: GPUBuffer;
  private readonly params: GPUBuffer;
  private readonly pipes: { seed: GPUComputePipeline; jump: GPUComputePipeline; resolve: GPUComputePipeline };
  private readonly groups: { seed: GPUBindGroup; ab: GPUBindGroup; ba: GPUBindGroup; resolveA: GPUBindGroup; resolveB: GPUBindGroup };
  private readonly paramData: ArrayBuffer;
  private readonly worldPerTexel: number;
  private lastDone: Promise<number> = Promise.resolve(0);
  /** Zeroed seed buffers read as seeds at (0,0): the first run must write everything. */
  private ran = false;
  wrapX = 0;

  constructor(renderer: WebGpuRendererLike, target: TextureSource, worldPerTexel: number) {
    this.renderer = renderer;
    this.device = renderer.gpu.device;
    this.target = target;
    const w = (this.width = target.pixelWidth);
    const h = (this.height = target.pixelHeight);
    const device = this.device;
    this.steps = jfaSteps(FIELD_RANGE_WORLD / worldPerTexel);
    // copyBufferToTexture wants 256-byte rows: 2 bytes per texel, so round up to 128 texels.
    this.rowWords = Math.ceil(Math.ceil(w / 2) / 64) * 64;
    if (this.rowWords * 4 * h > device.limits.maxStorageBufferBindingSize) throw new Error('field too large for a storage buffer');

    this.mask = device.createTexture({ label: 'ww-jfa-mask', size: [w, h], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    this.seeds = [0, 1].map((i) =>
      device.createTexture({ label: `ww-jfa-seeds-${i}`, size: [w, h], format: 'r32uint', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING }),
    );
    this.out = device.createBuffer({ label: 'ww-jfa-out', size: this.rowWords * 4 * h, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });

    // One 48-byte Params block per pass (seed, each jump, resolve) at a dynamic offset. Everything
    // but the rects is fixed; `run` rewrites the blocks (2.5 KB) with this run's rects.
    const passes = this.steps.length + 2;
    this.params = device.createBuffer({ label: 'ww-jfa-params', size: passes * PARAM_STRIDE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const scale = fixedPointScale(w, h);
    this.paramData = new ArrayBuffer(passes * PARAM_STRIDE);
    const stepsFor = [0, ...this.steps, 0];
    stepsFor.forEach((step, i) => {
      const o = i * PARAM_STRIDE;
      const iv = new Int32Array(this.paramData, o, 8);
      iv[0] = w;
      iv[1] = h;
      iv[6] = step;
      new Uint32Array(this.paramData, o + 28, 1)[0] = this.rowWords;
      const fv = new Float32Array(this.paramData, o + 32, 4);
      fv[0] = scale;
      fv[1] = worldPerTexel;
      fv[2] = FIELD_RANGE_WORLD;
    });
    this.worldPerTexel = worldPerTexel;

    const layout = device.createBindGroupLayout({
      label: 'ww-jfa',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 48 } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'uint' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: 'write-only', format: 'r32uint' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const module = device.createShaderModule({ label: 'ww-jfa', code: JFA_WGSL });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const pipe = (entryPoint: string) => device.createComputePipeline({ label: `ww-jfa-${entryPoint}`, layout: pipelineLayout, compute: { module, entryPoint } });
    this.pipes = { seed: pipe('seed'), jump: pipe('jump'), resolve: pipe('resolve') };
    const view = this.mask.createView();
    const group = (src: GPUTexture, dst: GPUTexture) =>
      device.createBindGroup({
        layout,
        entries: [
          { binding: 0, resource: { buffer: this.params, size: 48 } },
          { binding: 1, resource: view },
          { binding: 2, resource: src.createView() },
          { binding: 3, resource: dst.createView() },
          { binding: 4, resource: { buffer: this.out } },
        ],
      });
    const [a, b] = this.seeds;
    // The resolve reads src and leaves dst alone, so it binds the other texture there.
    this.groups = { seed: group(b, a), ab: group(a, b), ba: group(b, a), resolveA: group(a, b), resolveB: group(b, a) };
    // Make sure Pixi has created the target's GPUTexture.
    renderer.texture.getGpuSource(target);
  }

  uploadCover(cover: Uint8Array, r: DirtyRect): void {
    const w = this.width;
    this.device.queue.writeTexture(
      { texture: this.mask, origin: { x: r.x0, y: r.y0 } },
      cover as Uint8Array<ArrayBuffer>,
      { offset: r.y0 * w + r.x0, bytesPerRow: w, rowsPerImage: r.y1 - r.y0 },
      { width: r.x1 - r.x0, height: r.y1 - r.y0 },
    );
  }

  setWrap(wrapX: number): void {
    if (wrapX === this.wrapX) return;
    this.wrapX = wrapX;
    this.ran = false;
  }

  run(changed: DirtyRect | null): void {
    const { device, width: w, height: h } = this;
    const { process: p, output: o } = jfaRegions(this.ran ? changed : null, w, h, this.worldPerTexel, this.wrapX);
    this.ran = true;
    const passes = this.steps.length + 2;
    for (let i = 0; i < passes; i++) {
      const r = i === passes - 1 ? o : p;
      const iv = new Int32Array(this.paramData, i * PARAM_STRIDE + 8, 4);
      iv[0] = r.x0;
      iv[1] = r.y0;
      iv[2] = r.x1 - r.x0;
      iv[3] = r.y1 - r.y0;
      new Float32Array(this.paramData, i * PARAM_STRIDE + 44, 1)[0] = this.wrapX;
    }
    device.queue.writeBuffer(this.params, 0, this.paramData);
    const gx = Math.ceil((p.x1 - p.x0) / JFA_WORKGROUP);
    const gy = Math.ceil((p.y1 - p.y0) / JFA_WORKGROUP);
    const enc = device.createCommandEncoder({ label: 'ww-jfa' });
    const pass = enc.beginComputePass({ label: 'ww-jfa' });
    pass.setPipeline(this.pipes.seed);
    pass.setBindGroup(0, this.groups.seed, [0]);
    pass.dispatchWorkgroups(gx, gy);
    pass.setPipeline(this.pipes.jump);
    this.steps.forEach((_, i) => {
      pass.setBindGroup(0, i % 2 === 0 ? this.groups.ab : this.groups.ba, [(i + 1) * PARAM_STRIDE]);
      pass.dispatchWorkgroups(gx, gy);
    });
    pass.setPipeline(this.pipes.resolve);
    pass.setBindGroup(0, this.steps.length % 2 === 0 ? this.groups.resolveA : this.groups.resolveB, [(this.steps.length + 1) * PARAM_STRIDE]);
    pass.dispatchWorkgroups(Math.ceil(Math.ceil((o.x1 - o.x0) / 2) / JFA_WORKGROUP), Math.ceil((o.y1 - o.y0) / JFA_WORKGROUP));
    pass.end();
    const rowBytes = this.rowWords * 4;
    enc.copyBufferToTexture(
      { buffer: this.out, offset: o.y0 * rowBytes + o.x0 * 2, bytesPerRow: rowBytes, rowsPerImage: o.y1 - o.y0 },
      { texture: this.renderer.texture.getGpuSource(this.target), origin: { x: o.x0, y: o.y0 } },
      { width: o.x1 - o.x0, height: o.y1 - o.y0 },
    );
    const t0 = performance.now();
    device.queue.submit([enc.finish()]);
    this.inFlight++;
    this.lastDone = device.queue.onSubmittedWorkDone().then(
      () => {
        this.inFlight--;
        return performance.now() - t0;
      },
      () => {
        this.inFlight--;
        return 0;
      },
    );
  }

  done(): Promise<number> {
    return this.lastDone;
  }

  async readback(): Promise<Float32Array> {
    await this.lastDone;
    const { device, width: w, height: h } = this;
    const size = this.rowWords * 4 * h;
    const staging = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = device.createCommandEncoder();
    enc.copyBufferToBuffer(this.out, 0, staging, 0, size);
    device.queue.submit([enc.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    const halves = new Uint16Array(staging.getMappedRange());
    const field = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) field[y * w + x] = fromHalf(halves[y * this.rowWords * 2 + x]);
    staging.unmap();
    staging.destroy();
    return field;
  }

  destroy(): void {
    this.mask.destroy();
    for (const t of this.seeds) t.destroy();
    this.out.destroy();
    this.params.destroy();
  }
}

// ------------------------------------------------------------------------------------- WebGL2

interface GlProgram {
  program: WebGLProgram;
  loc: Record<string, WebGLUniformLocation | null>;
}

class WebGl2Field implements GpuDistanceField {
  readonly backend = 'webgl2' as const;
  readonly width: number;
  readonly height: number;

  private readonly renderer: WebGlRendererLike;
  private readonly gl: WebGL2RenderingContext;
  private readonly steps: number[];
  private readonly scale: number;
  private readonly worldPerTexel: number;
  private readonly mask: WebGLTexture;
  private readonly seeds: WebGLTexture[];
  private readonly fbos: WebGLFramebuffer[];
  private readonly outFbo: WebGLFramebuffer;
  private readonly vao: WebGLVertexArrayObject;
  private readonly progs: { seed: GlProgram; jump: GlProgram; resolve: GlProgram };
  private readonly shaders: WebGLShader[] = [];
  private sync: WebGLSync | null = null;
  private submittedAt = 0;
  private lastMs = 0;
  /** Zeroed seed storage reads as seeds at (0,0): the first run must write everything. */
  private ran = false;
  wrapX = 0;

  constructor(renderer: WebGlRendererLike, target: TextureSource, worldPerTexel: number) {
    this.renderer = renderer;
    const gl = (this.gl = renderer.gl);
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('no float render targets');
    const w = (this.width = target.pixelWidth);
    const h = (this.height = target.pixelHeight);
    this.steps = jfaSteps(FIELD_RANGE_WORLD / worldPerTexel);
    this.scale = fixedPointScale(w, h);
    this.worldPerTexel = worldPerTexel;
    try {
      const tex = (internal: number) => {
        const t = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return t;
      };
      this.mask = tex(gl.R8);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(w * h));
      this.seeds = [tex(gl.R32UI), tex(gl.R32UI)];
      const fbo = (texture: WebGLTexture) => {
        const f = gl.createFramebuffer()!;
        gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('JFA framebuffer incomplete');
        return f;
      };
      this.fbos = this.seeds.map(fbo);
      this.outFbo = fbo(renderer.texture.getGlSource(target).texture);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.vao = gl.createVertexArray()!;
      const vs = this.compile(gl.VERTEX_SHADER, JFA_GL_VERTEX);
      const prog = (fs: string, uniforms: string[]): GlProgram => {
        const p = gl.createProgram()!;
        gl.attachShader(p, vs);
        gl.attachShader(p, this.compile(gl.FRAGMENT_SHADER, fs));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`JFA link: ${gl.getProgramInfoLog(p)}`);
        const loc: GlProgram['loc'] = {};
        for (const u of ['uSize', 'uScale', 'uWrap', ...uniforms]) loc[u] = gl.getUniformLocation(p, u);
        return { program: p, loc };
      };
      this.progs = {
        seed: prog(JFA_GL_SEED, ['uMask']),
        jump: prog(JFA_GL_JUMP, ['uSrc', 'uStep']),
        resolve: prog(JFA_GL_RESOLVE, ['uSrc', 'uMask', 'uWorldPerTexel', 'uRange']),
      };
    } finally {
      renderer.resetState();
    }
  }

  private compile(type: number, source: string): WebGLShader {
    const gl = this.gl;
    const s = gl.createShader(type)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`JFA compile: ${gl.getShaderInfoLog(s)}`);
    this.shaders.push(s);
    return s;
  }

  get busy(): boolean {
    if (!this.sync) return false;
    const gl = this.gl;
    if (gl.getSyncParameter(this.sync, gl.SYNC_STATUS) !== gl.SIGNALED) return true;
    this.lastMs = performance.now() - this.submittedAt;
    gl.deleteSync(this.sync);
    this.sync = null;
    return false;
  }

  uploadCover(cover: Uint8Array, r: DirtyRect): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.mask);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, this.width);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0, gl.RED, gl.UNSIGNED_BYTE, cover, r.y0 * this.width + r.x0);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    this.renderer.resetState();
  }

  setWrap(wrapX: number): void {
    if (wrapX === this.wrapX) return;
    this.wrapX = wrapX;
    this.ran = false;
  }

  run(changed: DirtyRect | null): void {
    const gl = this.gl;
    const { width: w, height: h } = this;
    const { process: p, output: o } = jfaRegions(this.ran ? changed : null, w, h, this.worldPerTexel, this.wrapX);
    this.ran = true;
    gl.bindVertexArray(this.vao);
    for (const cap of [gl.BLEND, gl.DEPTH_TEST, gl.STENCIL_TEST, gl.CULL_FACE]) gl.disable(cap);
    gl.colorMask(true, true, true, true);
    gl.viewport(0, 0, w, h);
    // The passes cover the whole grid; the scissor limits them to this run's rects.
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(p.x0, p.y0, p.x1 - p.x0, p.y1 - p.y0);
    // Pixi binds sampler objects to units; they would override the NEAREST these need.
    gl.bindSampler(0, null);
    gl.bindSampler(1, null);
    const program = (p: GlProgram) => {
      gl.useProgram(p.program);
      gl.uniform2i(p.loc.uSize, w, h);
      gl.uniform1f(p.loc.uScale, this.scale);
      gl.uniform1f(p.loc.uWrap, this.wrapX);
    };
    const bind = (unit: number, tex: WebGLTexture) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
    };

    program(this.progs.seed);
    gl.uniform1i(this.progs.seed.loc.uMask, 0);
    bind(0, this.mask);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[0]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    program(this.progs.jump);
    gl.uniform1i(this.progs.jump.loc.uSrc, 0);
    let src = 0;
    for (const step of this.steps) {
      gl.uniform1i(this.progs.jump.loc.uStep, step);
      bind(0, this.seeds[src]);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[1 - src]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      src = 1 - src;
    }

    const r = this.progs.resolve;
    program(r);
    gl.uniform1i(r.loc.uSrc, 0);
    gl.uniform1i(r.loc.uMask, 1);
    gl.uniform1f(r.loc.uWorldPerTexel, this.worldPerTexel);
    gl.uniform1f(r.loc.uRange, FIELD_RANGE_WORLD);
    bind(0, this.seeds[src]);
    bind(1, this.mask);
    gl.scissor(o.x0, o.y0, o.x1 - o.x0, o.y1 - o.y0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.outFbo);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindVertexArray(null);
    if (this.sync) gl.deleteSync(this.sync);
    this.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    this.submittedAt = performance.now();
    this.renderer.resetState();
  }

  async done(): Promise<number> {
    while (this.busy) await nextTick();
    return this.lastMs;
  }

  async readback(): Promise<Float32Array> {
    await this.done();
    const gl = this.gl;
    const { width: w, height: h } = this;
    const rgba = new Float32Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.outFbo);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, rgba);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.renderer.resetState();
    const field = new Float32Array(w * h);
    for (let i = 0; i < field.length; i++) field[i] = rgba[i * 4];
    return field;
  }

  destroy(): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    if (this.sync) gl.deleteSync(this.sync);
    gl.deleteTexture(this.mask);
    for (const t of this.seeds) gl.deleteTexture(t);
    for (const f of [...this.fbos, this.outFbo]) gl.deleteFramebuffer(f);
    gl.deleteVertexArray(this.vao);
    for (const p of Object.values(this.progs)) gl.deleteProgram(p.program);
    for (const s of this.shaders) gl.deleteShader(s);
  }
}
