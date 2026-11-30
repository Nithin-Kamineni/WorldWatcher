/** Jump-flooding distance field on the GPU (Plan/04 §3.5 `jfa`). The algorithm, its constants
 * and its pass schedule are `engine/jfa.ts`, which is this code's reference and test oracle: the
 * seed estimate, the 3x3 visiting order, the strict `<`, `floor(x + 0.5)` rounding and the seed
 * packing must stay identical in all three (TS, WGSL, GLSL).
 *
 * WebGPU: compute, seeds ping-pong between two r32uint textures (read sampled, written as storage
 * textures - with storage BUFFERS a full 8K pass took 2.3 ms on the RTX (now 1.4) and 1.5x /
 * 2.3x WebGL2's time on the Iris Xe (full / one tile): no 2D cache locality), the resolve writes two half floats per u32 into a buffer that is then
 * copied into the r16float field texture (r16float is not a core storage-texture format).
 *
 * WebGL2: fragment passes over a full-screen triangle, seeds ping-pong between two R32UI
 * textures, the resolve draws straight into the R16F field texture. An incremental run limits
 * each pass with the scissor (WebGPU: Params.org/ext), so the shaders don't know about rects.
 *
 * The GLSL MUST start with `#version 300 es` (see coast.ts). */

export const JFA_WORKGROUP = 8;

export const JFA_WGSL = /* wgsl */ `
const NO_SEED: u32 = 0xffffffffu;

// org/ext: the rect this pass covers (jfa.ts jfaRegions) - the whole grid on a full run.
struct Params {
  size: vec2<i32>,
  org: vec2<i32>,
  ext: vec2<i32>,
  step: i32,
  rowWords: u32,
  scale: f32,
  worldPerTexel: f32,
  range: f32,
  // Plan/10 GLB7: > 0 = the grid wraps left-right with this period in texels (jfa.ts WRAP).
  wrap: f32,
}

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var mask: texture_2d<f32>;
@group(0) @binding(2) var src: texture_2d<u32>;
@group(0) @binding(3) var dst: texture_storage_2d<r32uint, write>;
@group(0) @binding(4) var<storage, read_write> outHalf: array<u32>;

fn storeSeed(p: vec2<i32>, s: u32) { textureStore(dst, p, vec4<u32>(s, 0u, 0u, 0u)); }
fn loadSeed(p: vec2<i32>) -> u32 { return textureLoad(src, p, 0).r; }

fn cov(p: vec2<i32>) -> f32 { return textureLoad(mask, p, 0).r; }
fn isLand(c: f32) -> bool { return c >= 0.5; }

fn crossing(c: f32, land: bool, lo: f32, hi: f32) -> f32 {
  var best = 0.0;
  if (lo >= 0.0 && isLand(lo) != land) { best = -(0.5 - c) / (lo - c); }
  if (hi >= 0.0 && isLand(hi) != land) {
    let t = (0.5 - c) / (hi - c);
    if (best == 0.0 || t < -best) { best = t; }
  }
  return best;
}

fn seedPos(s: u32) -> vec2<f32> {
  return vec2<f32>(f32(s & 0xffffu), f32(s >> 16u)) / P.scale;
}
// jfa.ts wrapDx: the x difference the shorter way round (wrapped grids only).
fn wrapDelta(v: vec2<f32>) -> vec2<f32> {
  if (P.wrap > 0.0) { return vec2<f32>(v.x - P.wrap * floor(v.x / P.wrap + 0.5), v.y); }
  return v;
}
fn wrapColumn(x: i32) -> i32 {
  let w = i32(P.wrap);
  return x - w * i32(floor(f32(x) / P.wrap));
}

@compute @workgroup_size(${JFA_WORKGROUP}, ${JFA_WORKGROUP})
fn seed(@builtin(global_invocation_id) id: vec3<u32>) {
  if (i32(id.x) >= P.ext.x || i32(id.y) >= P.ext.y) { return; }
  let p = P.org + vec2<i32>(id.xy);
  let c = cov(p);
  let land = isLand(c);
  var l = -1.0; var r = -1.0; var u = -1.0; var d = -1.0;
  if (p.x > 0) { l = cov(p - vec2<i32>(1, 0)); }
  if (p.x < P.size.x - 1) { r = cov(p + vec2<i32>(1, 0)); }
  if (P.wrap > 0.0) {
    let wl = i32(P.wrap) - 1;
    if (p.x == 0) { l = cov(vec2<i32>(wl, p.y)); }
    if (p.x == wl) { r = cov(vec2<i32>(0, p.y)); }
  }
  if (p.y > 0) { u = cov(p - vec2<i32>(0, 1)); }
  if (p.y < P.size.y - 1) { d = cov(p + vec2<i32>(0, 1)); }
  let ax = crossing(c, land, l, r);
  let ay = crossing(c, land, u, d);
  if (ax == 0.0 && ay == 0.0) { storeSeed(p, NO_SEED); return; }
  var o = vec2<f32>(ax, ay);
  if (ax != 0.0 && ay != 0.0) {
    let k = ax * ax + ay * ay;
    o = vec2<f32>(ax * ay * ay, ay * ax * ax) / k;
  }
  var sp = vec2<f32>(p) + 0.5 + o;
  if (P.wrap > 0.0) { sp.x = sp.x - P.wrap * floor(sp.x / P.wrap); }
  let s = sp * P.scale;
  let hiQ = vec2<f32>(P.size) * P.scale - 1.0;
  let q = vec2<u32>(clamp(floor(s + 0.5), vec2<f32>(0.0), hiQ));
  storeSeed(p, q.x | (q.y << 16u));
}

@compute @workgroup_size(${JFA_WORKGROUP}, ${JFA_WORKGROUP})
fn jump(@builtin(global_invocation_id) id: vec3<u32>) {
  if (i32(id.x) >= P.ext.x || i32(id.y) >= P.ext.y) { return; }
  let p = P.org + vec2<i32>(id.xy);
  let pc = vec2<f32>(p) + 0.5;
  var best = NO_SEED;
  var bestD = 3.0e38;
  for (var dy = -1; dy <= 1; dy++) {
    let qy = p.y + dy * P.step;
    if (qy < 0 || qy >= P.size.y) { continue; }
    for (var dx = -1; dx <= 1; dx++) {
      var qx = p.x + dx * P.step;
      if (P.wrap > 0.0) { qx = wrapColumn(qx); } else if (qx < 0 || qx >= P.size.x) { continue; }
      let s = loadSeed(vec2<i32>(qx, qy));
      if (s == NO_SEED) { continue; }
      let v = wrapDelta(seedPos(s) - pc);
      let dd = dot(v, v);
      if (dd < bestD) { bestD = dd; best = s; }
    }
  }
  storeSeed(p, best);
}

fn signedDistance(p: vec2<i32>) -> f32 {
  let s = loadSeed(p);
  var d = P.range;
  if (s != NO_SEED) { d = min(P.range, length(wrapDelta(seedPos(s) - (vec2<f32>(p) + 0.5))) * P.worldPerTexel); }
  if (isLand(cov(p))) { return -d; }
  return d;
}

@compute @workgroup_size(${JFA_WORKGROUP}, ${JFA_WORKGROUP})
fn resolve(@builtin(global_invocation_id) id: vec3<u32>) {
  // Two texels per invocation (one u32 of the half-float buffer); org.x is even.
  if (i32(id.x) * 2 >= P.ext.x || i32(id.y) >= P.ext.y) { return; }
  let x0 = P.org.x + i32(id.x) * 2;
  let y = P.org.y + i32(id.y);
  let a = signedDistance(vec2<i32>(x0, y));
  var b = 0.0;
  if (x0 + 1 < P.size.x) { b = signedDistance(vec2<i32>(x0 + 1, y)); }
  outHalf[u32(y) * P.rowWords + u32(x0 / 2)] = pack2x16float(vec2<f32>(a, b));
}
`;

export const JFA_GL_VERTEX = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const GL_HEADER = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;
const uint NO_SEED = 0xffffffffu;
uniform ivec2 uSize;
uniform float uScale;
// Plan/10 GLB7: > 0 = the grid wraps left-right with this period in texels (jfa.ts WRAP).
uniform float uWrap;
vec2 seedPos(uint s) { return vec2(float(s & 0xffffu), float(s >> 16u)) / uScale; }
vec2 wrapDelta(vec2 v) { return uWrap > 0.0 ? vec2(v.x - uWrap * floor(v.x / uWrap + 0.5), v.y) : v; }
int wrapColumn(int x) { return x - int(uWrap) * int(floor(float(x) / uWrap)); }
bool isLand(float c) { return c >= 0.5; }
`;

export const JFA_GL_SEED = /* glsl */ `${GL_HEADER}
uniform sampler2D uMask;
layout(location = 0) out uint outSeed;
float cov(ivec2 p) { return texelFetch(uMask, p, 0).r; }
float crossing(float c, bool land, float lo, float hi) {
  float best = 0.0;
  if (lo >= 0.0 && isLand(lo) != land) best = -(0.5 - c) / (lo - c);
  if (hi >= 0.0 && isLand(hi) != land) {
    float t = (0.5 - c) / (hi - c);
    if (best == 0.0 || t < -best) best = t;
  }
  return best;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float c = cov(p);
  bool land = isLand(c);
  float l = p.x > 0 ? cov(p - ivec2(1, 0)) : -1.0;
  float r = p.x < uSize.x - 1 ? cov(p + ivec2(1, 0)) : -1.0;
  if (uWrap > 0.0) {
    int wl = int(uWrap) - 1;
    if (p.x == 0) l = cov(ivec2(wl, p.y));
    if (p.x == wl) r = cov(ivec2(0, p.y));
  }
  float u = p.y > 0 ? cov(p - ivec2(0, 1)) : -1.0;
  float d = p.y < uSize.y - 1 ? cov(p + ivec2(0, 1)) : -1.0;
  float ax = crossing(c, land, l, r);
  float ay = crossing(c, land, u, d);
  if (ax == 0.0 && ay == 0.0) { outSeed = NO_SEED; return; }
  vec2 o = vec2(ax, ay);
  if (ax != 0.0 && ay != 0.0) o = vec2(ax * ay * ay, ay * ax * ax) / (ax * ax + ay * ay);
  vec2 sp = vec2(p) + 0.5 + o;
  if (uWrap > 0.0) sp.x -= uWrap * floor(sp.x / uWrap);
  vec2 s = sp * uScale;
  uvec2 q = uvec2(clamp(floor(s + 0.5), vec2(0.0), vec2(uSize) * uScale - 1.0));
  outSeed = q.x | (q.y << 16u);
}
`;

export const JFA_GL_JUMP = /* glsl */ `${GL_HEADER}
uniform usampler2D uSrc;
uniform int uStep;
layout(location = 0) out uint outSeed;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 pc = vec2(p) + 0.5;
  uint best = NO_SEED;
  float bestD = 3.0e38;
  for (int dy = -1; dy <= 1; dy++) {
    int qy = p.y + dy * uStep;
    if (qy < 0 || qy >= uSize.y) continue;
    for (int dx = -1; dx <= 1; dx++) {
      int qx = p.x + dx * uStep;
      if (uWrap > 0.0) qx = wrapColumn(qx);
      else if (qx < 0 || qx >= uSize.x) continue;
      uint s = texelFetch(uSrc, ivec2(qx, qy), 0).r;
      if (s == NO_SEED) continue;
      vec2 v = wrapDelta(seedPos(s) - pc);
      float dd = dot(v, v);
      if (dd < bestD) { bestD = dd; best = s; }
    }
  }
  outSeed = best;
}
`;

export const JFA_GL_RESOLVE = /* glsl */ `${GL_HEADER}
uniform usampler2D uSrc;
uniform sampler2D uMask;
uniform float uWorldPerTexel;
uniform float uRange;
layout(location = 0) out vec4 outField;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  uint s = texelFetch(uSrc, p, 0).r;
  float d = uRange;
  if (s != NO_SEED) d = min(uRange, length(wrapDelta(seedPos(s) - (vec2(p) + 0.5))) * uWorldPerTexel);
  outField = vec4(isLand(texelFetch(uMask, p, 0).r) ? -d : d, 0.0, 0.0, 1.0);
}
`;
