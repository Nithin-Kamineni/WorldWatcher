/** GPU scatter selection (Plan/04 §3.5 `scatter` = compute): the parallel form of the greedy
 * selection in placement.ts, as WebGL2 fragment ping-pong on an OffscreenCanvas (so it runs in
 * `workers/scatter.worker.ts`, off the main thread, like the distance field's worker fallback).
 *
 * Split of work - and why the output is byte-identical to the CPU:
 *   - Candidates (positions, priorities) and eligibility are computed on the CPU (cheap, linear)
 *     and uploaded as integers: an RGBA32I texture (x, y, priority, 0) and an R8UI state texture
 *     (0 dead, 1 undecided, 2 accepted).
 *   - The GPU runs Luby rounds with FIXED priorities - pass A accepts every undecided cell that
 *     no closer-than-D undecided neighbour beats, pass B kills undecided cells next to an
 *     accepted one - using only integer compares and squared distances < 2^31 (highp int is
 *     mandatory in ES 3.00 fragment shaders). Fixed-priority Luby converges to exactly the greedy
 *     result, so whatever is still undecided after `rounds` rounds is finished by the CPU's
 *     `greedyFinish`, which yields the same set (placement.test.ts proves the hand-off).
 *   - No float, no hash and no texture filtering decides anything on the GPU.
 *
 * `scatterGpuSelfTest` compares it with the CPU once per context (like the JFA self-test) and the
 * worker falls back to the CPU on any mismatch or error. GLSL starts with `#version 300 es`
 * (CLAUDE.md: without it Pixi/WebGL compiles ES 1.0 and draws nothing). */
import { candidatesFor, greedyFinish, normalizeScatterParams, REACH, scatterGrid, scatterHash, UNITS, WRAP_REACH, wrapColumns, type Candidates, type ScatterGrid } from './placement';

const VS = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const ROUND_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp isampler2D;
precision highp usampler2D;
uniform isampler2D uCand;
uniform usampler2D uState;
uniform int uD2;
uniform int uPass;
uniform ivec2 uSize;
// Plan/10 GLB-S3, globe maps (placement.ts CandidateWrap): uReach is ${REACH} flat, ${WRAP_REACH} on a
// globe; uCyclic 1 = the rect is one whole period, so columns wrap modulo uSize.x and x
// differences wrap into (-W/2, W/2] (uWidthUnits = W). A virtual window needs only the reach.
uniform int uReach;
uniform int uCyclic;
uniform int uWidthUnits;
out uvec4 outState;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  uint s = texelFetch(uState, p, 0).r;
  if (s != 1u) { outState = uvec4(s, 0u, 0u, 0u); return; }
  ivec4 c = texelFetch(uCand, p, 0);
  bool hit = false;
  for (int dy = -${WRAP_REACH}; dy <= ${WRAP_REACH}; dy++) {
    for (int dx = -${WRAP_REACH}; dx <= ${WRAP_REACH}; dx++) {
      if (hit || (dx == 0 && dy == 0) || abs(dx) > uReach || abs(dy) > uReach) continue;
      ivec2 q = p + ivec2(dx, dy);
      if (uCyclic == 1) {
        // Modulo with only non-negative operands (ES 3.00 leaves % of a negative undefined).
        if (q.x < 0) q.x += uSize.x * ((uSize.x - 1 - q.x) / uSize.x);
        q.x = q.x % uSize.x;
      }
      if (q.x < 0 || q.y < 0 || q.x >= uSize.x || q.y >= uSize.y || q == p) continue;
      uint ns = texelFetch(uState, q, 0).r;
      ivec4 n = texelFetch(uCand, q, 0);
      if (uPass == 0) {
        if (ns != 1u) continue;
        bool beats = n.z > c.z || (n.z == c.z && (q.y < p.y || (q.y == p.y && q.x < p.x)));
        if (!beats) continue;
      } else if (ns != 2u) continue;
      int ex = n.x - c.x;
      if (uCyclic == 1) {
        if (2 * ex > uWidthUnits) ex -= uWidthUnits;
        else if (2 * ex <= -uWidthUnits) ex += uWidthUnits;
      }
      int ey = n.y - c.y;
      if (ex * ex + ey * ey < uD2) hit = true;
    }
  }
  uint r = uPass == 0 ? (hit ? 1u : 2u) : (hit ? 0u : 1u);
  outState = uvec4(r, 0u, 0u, 0u);
}`;

const READ_FS = `#version 300 es
precision highp float;
precision highp usampler2D;
uniform usampler2D uState;
out vec4 outColour;
void main() {
  uint s = texelFetch(uState, ivec2(gl_FragCoord.xy), 0).r;
  outColour = vec4(float(s) / 255.0, 0.0, 0.0, 1.0);
}`;

export interface GpuSelectResult {
  /** Final state per cell (0 / 2), finished by the CPU after the GPU rounds. */
  state: Uint8Array;
  rounds: number;
  /** Cells still undecided after the GPU rounds (finished on the CPU). */
  cpuFinished: number;
  gpuMs: number;
}

type GL = WebGL2RenderingContext;

export class GpuScatterSelector {
  private readonly gl: GL;
  private readonly round: WebGLProgram;
  private readonly read: WebGLProgram;
  readonly maxSize: number;

  private constructor(gl: GL, round: WebGLProgram, read: WebGLProgram, maxSize: number) {
    this.gl = gl;
    this.round = round;
    this.read = read;
    this.maxSize = maxSize;
  }

  /** A selector on its own OffscreenCanvas, or null where WebGL2 / integer targets are missing. */
  static create(): GpuScatterSelector | null {
    try {
      if (typeof OffscreenCanvas === 'undefined') return null;
      const gl = new OffscreenCanvas(1, 1).getContext('webgl2', { antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' }) as GL | null;
      if (!gl) return null;
      const round = link(gl, ROUND_FS);
      const read = link(gl, READ_FS);
      return new GpuScatterSelector(gl, round, read, Math.min(8192, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number));
    } catch {
      return null;
    }
  }

  fits(w: number, h: number): boolean {
    return w <= this.maxSize && h <= this.maxSize;
  }

  /** Run `rounds` Luby rounds on the GPU, then finish on the CPU. `elig` is not modified. */
  select(g: ScatterGrid, c: Candidates, elig: Uint8Array, rounds = 16): GpuSelectResult {
    const { gl } = this;
    const { w, h } = c.rect;
    const t0 = performance.now();
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    // Candidates: (x, y, prio, 0) as RGBA32I.
    const candData = new Int32Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      candData[i * 4] = c.x[i];
      candData[i * 4 + 1] = c.y[i];
      candData[i * 4 + 2] = c.prio[i] | 0; // 31 bits: stays positive
    }
    const cand = tex(gl, gl.RGBA32I, w, h, gl.RGBA_INTEGER, gl.INT, candData);
    const states = [tex(gl, gl.R8UI, w, h, gl.RED_INTEGER, gl.UNSIGNED_BYTE, elig), tex(gl, gl.R8UI, w, h, gl.RED_INTEGER, gl.UNSIGNED_BYTE, null)];
    const fbs = states.map((t) => fbo(gl, t));
    const out = tex(gl, gl.RGBA8, w, h, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const outFb = fbo(gl, out);
    try {
      gl.viewport(0, 0, w, h);
      gl.disable(gl.BLEND);
      gl.useProgram(this.round);
      gl.uniform1i(gl.getUniformLocation(this.round, 'uCand'), 0);
      gl.uniform1i(gl.getUniformLocation(this.round, 'uState'), 1);
      gl.uniform1i(gl.getUniformLocation(this.round, 'uD2'), g.D2);
      gl.uniform2i(gl.getUniformLocation(this.round, 'uSize'), w, h);
      // Globe candidates (GLB-S3): the same wrap rules as placement.ts wrapHit.
      gl.uniform1i(gl.getUniformLocation(this.round, 'uReach'), c.wrap ? WRAP_REACH : REACH);
      gl.uniform1i(gl.getUniformLocation(this.round, 'uCyclic'), c.wrap?.cyclic ? 1 : 0);
      gl.uniform1i(gl.getUniformLocation(this.round, 'uWidthUnits'), c.wrap?.widthUnits ?? 0);
      const uPass = gl.getUniformLocation(this.round, 'uPass');
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, cand);
      let src = 0;
      for (let r = 0; r < rounds; r++) {
        for (let pass = 0; pass < 2; pass++) {
          gl.uniform1i(uPass, pass);
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, states[src]);
          gl.bindFramebuffer(gl.FRAMEBUFFER, fbs[1 - src]);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          gl.bindTexture(gl.TEXTURE_2D, null);
          src = 1 - src;
        }
      }
      gl.useProgram(this.read);
      gl.uniform1i(gl.getUniformLocation(this.read, 'uState'), 1);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, states[src]);
      gl.bindFramebuffer(gl.FRAMEBUFFER, outFb);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      const px = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const err = gl.getError();
      if (err !== gl.NO_ERROR) throw new Error(`scatter GPU: GL error ${err}`);
      const gpuMs = performance.now() - t0;
      const state = new Uint8Array(w * h);
      let undecided = 0;
      for (let i = 0; i < w * h; i++) {
        const s = px[i * 4];
        if (s > 2) throw new Error('scatter GPU: bad state');
        state[i] = s;
        if (s === 1) undecided++;
      }
      if (undecided) greedyFinish(g, c, state);
      return { state, rounds, cpuFinished: undecided, gpuMs };
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      for (const f of [...fbs, outFb]) gl.deleteFramebuffer(f);
      for (const t of [cand, ...states, out]) gl.deleteTexture(t);
    }
  }

  dispose(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

function link(gl: GL, fs: string): WebGLProgram {
  const prog = gl.createProgram()!;
  for (const [type, src] of [
    [gl.VERTEX_SHADER, VS],
    [gl.FRAGMENT_SHADER, fs],
  ] as const) {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(`scatter shader: ${gl.getShaderInfoLog(sh)}`);
    gl.attachShader(prog, sh);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(`scatter program: ${gl.getProgramInfoLog(prog)}`);
  return prog;
}

function tex(gl: GL, internal: number, w: number, h: number, format: number, type: number, data: ArrayBufferView | null): WebGLTexture {
  const t = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return t;
}

function fbo(gl: GL, t: WebGLTexture): WebGLFramebuffer {
  const f = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('scatter GPU: framebuffer incomplete');
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return f;
}

/** One-time GPU-vs-CPU comparison on a fixed problem (a dense patch with holes, partial rounds
 * plus a full run). True only when every case matches byte for byte. */
export function scatterGpuSelfTest(sel: GpuScatterSelector): { ok: boolean; detail: string } {
  try {
    const g = scatterGrid(normalizeScatterParams({ seed: 0xc0ffee, spacing: 10, density: 1 }));
    const c = candidatesFor(g, { gx0: 101, gy0: 57, w: 257, h: 129 });
    const elig = new Uint8Array(c.x.length);
    for (let i = 0; i < elig.length; i++) elig[i] = scatterHash(i, 11, 3) % 7 === 0 ? 0 : 1;
    const ref = elig.slice();
    greedyFinish(g, c, ref);
    for (const rounds of [2, 40]) {
      const got = sel.select(g, c, elig, rounds).state;
      for (let i = 0; i < ref.length; i++) if (got[i] !== ref[i]) return { ok: false, detail: `mismatch at cell ${i} after ${rounds} rounds` };
    }
    // Globe candidates (GLB-S3): a cyclic period with a partial last column, and a virtual window
    // across the seam - the wrapped neighbourhood must match placement.ts wrapHit exactly.
    for (const wc of wrapSelfTestCases()) {
      const wref = wc.elig.slice();
      greedyFinish(wc.g, wc.c, wref);
      for (const rounds of [2, 40]) {
        const got = sel.select(wc.g, wc.c, wc.elig, rounds).state;
        for (let i = 0; i < wref.length; i++) if (got[i] !== wref[i]) return { ok: false, detail: `${wc.name}: mismatch at cell ${i} after ${rounds} rounds` };
      }
    }
    return { ok: true, detail: 'match' };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) };
  }
}

/** The globe cases the self-test runs (exported so placement tests run the same problems through
 * the CPU rounds): a cyclic whole period whose last column is partial, and a virtual window of
 * unwrapped columns across the seam. */
export function wrapSelfTestCases(): Array<{ name: string; g: ScatterGrid; c: Candidates; elig: Uint8Array }> {
  const g = scatterGrid(normalizeScatterParams({ seed: 0x9105e, spacing: 7.3, density: 1 }));
  const widthPx = 613; // 9808 units: not a whole number of C = 59 cells
  const cols = wrapColumns(g, widthPx);
  const widthUnits = Math.round(widthPx * UNITS);
  const out: Array<{ name: string; g: ScatterGrid; c: Candidates; elig: Uint8Array }> = [];
  const cyc = candidatesFor(g, { gx0: 0, gy0: 31, w: cols, h: 61 }, { cols, widthUnits, cyclic: true });
  const virt = candidatesFor(g, { gx0: -23, gy0: 5, w: 57, h: 47 }, { cols, widthUnits, cyclic: false });
  for (const [name, c] of [['cyclic', cyc], ['virtual', virt]] as const) {
    const elig = new Uint8Array(c.x.length);
    for (let i = 0; i < elig.length; i++) elig[i] = scatterHash(i, 17, 5) % 5 === 0 ? 0 : 1;
    out.push({ name, g, c, elig });
  }
  return out;
}
