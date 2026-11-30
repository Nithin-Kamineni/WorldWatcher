/** The `splat` shader (Plan/04 §3.5): texture-paint layers, render order 4. One quad per painted
 * 512² weight tile; up to 16 materials per layer.
 *
 * INPUTS
 *   uW0..uW3   RGBA8 weight sets: set s packs slots 4s..4s+3 (one R8 store each on the CPU,
 *              interleaved at upload - TexturePaintRenderer). Unused sets bind a 1x1 zero texture.
 *   uAtlasTex  every material the scene uses, one padded cell each (cell = content + 2*pad, the pad
 *              holding the texture's own wrap-around so bilinear and the first mips never bleed into
 *              a neighbour). Mipmapped. Sampled with explicit gradients (textureGrad) on the
 *              UNWRAPPED coordinate, so the fract() wrap never shows a seam; the LOD is capped where
 *              the pad runs out (uAtlasSize.w).
 *   splatUniforms (one group per LAYER, shared by its tiles): slot -> atlas cell, world px per
 *              repeat (the material's repeatPx x the layer's params.materialScale), opacity, edge
 *              noise, quality (uSplatParams); slot count and target (uSplatInfo).
 *   tileUniforms  (per tile): the tile's world origin.
 *   uLand      the land tile under this quad (R8, 1:2 - the weight tiles share the document
 *              raster's tiling, so tile key = land tile key); the empty source where there is none.
 *   lookUniforms  the shared theme group (uOutline, uParams2.x = outline width).
 *
 * WHAT IT DOES - the TS reference is editor/core/paint/splat.ts (unit-tested):
 *   1. A = min(1, sum of weights)                                   coverage = layer alpha
 *   2. noise-broken edges: h_k = w_k + edge*(n_k - 0.5); v_k = max(0, h_k - (max h - band))
 *   3. per material: anti-repetition tiling - the plane is cut into cells one repeat wide; each
 *      cell has a hashed rotation, scale and offset (cellTransform), and pixels near a cell seam
 *      cross-fade between the neighbouring cells (cellBlend, CELL_BLEND wide), so most pixels take
 *      ONE atlas sample per material.
 *   4. premultiplied out: (sum v_k c_k / sum v_k) * A * opacity * clip, alpha A * opacity * clip.
 *      clip = coastClip (coastEdge.ts, shared with the colour-paint shader): target 0 all /
 *      1 land / 2 water against the exact coastline terrain.ts draws, faded under the land
 *      outline. Never baked into the weights (TS mirror: paint/splat.ts targetClip).
 * Quality 0 (Memory Governor step 2/3 while interacting) drops the per-cell cross-fade to a
 * single unrotated sample.
 *
 * GLSL must start with `#version 300 es` (see coast.ts). Integer hashes use uint arithmetic so the
 * GLSL, WGSL and TS (`cellHash`) agree bit for bit; cell coordinates get CELL_OFFSET added so the
 * int -> uint conversion never sees a negative number. */
import { CELL_BLEND, CELL_OFFSET, CELL_SCALE_MAX, CELL_SCALE_MIN } from '../../editor/core/paint/splat';
import { COAST_EDGE_GLSL, COAST_EDGE_WGSL, LOOK_UNIFORMS_WGSL } from './coastEdge';

const f = (n: number) => (Number.isInteger(n) ? `${n}.0` : String(n));

/** World px per edge-noise feature. */
export const SPLAT_EDGE_PX = 36;

export const SPLAT_GL_VERTEX = /* glsl */ `#version 300 es
in vec2 aPosition;
in vec2 aUV;
out vec2 vUV;
out vec2 vWorld;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
uniform vec4 uTileOrigin;
void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vUV = aUV;
  vWorld = uTileOrigin.xy + aPosition;
}
`;

export const SPLAT_GL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
in vec2 vUV;
in vec2 vWorld;
out vec4 finalColor;
uniform sampler2D uW0;
uniform sampler2D uW1;
uniform sampler2D uW2;
uniform sampler2D uW3;
uniform sampler2D uAtlasTex;
uniform vec4 uSlots0;
uniform vec4 uSlots1;
uniform vec4 uSlots2;
uniform vec4 uSlots3;
uniform vec4 uRepeat0;
uniform vec4 uRepeat1;
uniform vec4 uRepeat2;
uniform vec4 uRepeat3;
uniform vec4 uAtlas;      // cols, rows, cell px (with pad), pad px
uniform vec4 uAtlasSize;  // width px, height px, content px, max lod
uniform vec4 uSplatParams; // opacity, edge, band, quality
uniform vec4 uSplatInfo;   // slot count, target (0 all / 1 land / 2 water)
uniform sampler2D uLand;
uniform vec4 uOutline;     // lookUniforms
uniform vec4 uParams2;     // lookUniforms: outline width world px

const float CELL_BLEND = ${f(CELL_BLEND)};
const float SCALE_MIN = ${f(CELL_SCALE_MIN)};
const float SCALE_MAX = ${f(CELL_SCALE_MAX)};
const int CELL_OFFSET = ${CELL_OFFSET};
const float EDGE_PX = ${f(SPLAT_EDGE_PX)};

uint cellHash(ivec2 c, uint seed) {
  uvec2 u = uvec2(c + ivec2(CELL_OFFSET));
  uint h = (u.x * 0x8da6b343u) ^ (u.y * 0xd8163841u) ^ (seed * 0xcb1ab31fu);
  h = (h ^ (h >> 16u)) * 0x7feb352du;
  h = (h ^ (h >> 15u)) * 0x846ca68bu;
  return h ^ (h >> 16u);
}

float vnoise(vec2 p, uint seed) {
  vec2 i = floor(p);
  vec2 fr = p - i;
  vec2 s = fr * fr * (3.0 - 2.0 * fr);
  ivec2 c = ivec2(i);
  float a = float(cellHash(c, seed)) * (1.0 / 4294967296.0);
  float b = float(cellHash(c + ivec2(1, 0), seed)) * (1.0 / 4294967296.0);
  float d = float(cellHash(c + ivec2(0, 1), seed)) * (1.0 / 4294967296.0);
  float e = float(cellHash(c + ivec2(1, 1), seed)) * (1.0 / 4294967296.0);
  return mix(mix(a, b, s.x), mix(d, e, s.x), s.y);
}
${COAST_EDGE_GLSL}
// Plan/10 GLB7: a globe map (uParams2.w = its width) wraps cell / lattice x modulo n at the seam.
int wrapCellX(int x, float n) { return x - int(n) * int(floor(float(x) / n)); }
float vnoiseW(vec2 world, float cell, uint seed, float wrapW) {
  float n = max(1.0, floor(wrapW / cell + 0.5));
  vec2 p = world * (n / wrapW);
  vec2 i = floor(p);
  vec2 fr = p - i;
  vec2 s = fr * fr * (3.0 - 2.0 * fr);
  ivec2 c = ivec2(i);
  int x0 = wrapCellX(c.x, n);
  int x1 = x0 + 1 >= int(n) ? 0 : x0 + 1;
  float a = float(cellHash(ivec2(x0, c.y), seed)) * (1.0 / 4294967296.0);
  float b = float(cellHash(ivec2(x1, c.y), seed)) * (1.0 / 4294967296.0);
  float d = float(cellHash(ivec2(x0, c.y + 1), seed)) * (1.0 / 4294967296.0);
  float e = float(cellHash(ivec2(x1, c.y + 1), seed)) * (1.0 / 4294967296.0);
  return mix(mix(a, b, s.x), mix(d, e, s.x), s.y);
}
vec4 slotVec(int i) { return i < 4 ? uSlots0 : (i < 8 ? uSlots1 : (i < 12 ? uSlots2 : uSlots3)); }
vec4 repeatVec(int i) { return i < 4 ? uRepeat0 : (i < 8 ? uRepeat1 : (i < 12 ? uRepeat2 : uRepeat3)); }

vec3 atlasSample(float cell, vec2 uv, vec2 dx, vec2 dy) {
  float cols = uAtlas.x;
  float cy = floor(cell / cols);
  float cx = cell - cy * cols;
  float content = uAtlasSize.z;
  vec2 texel = vec2(cx, cy) * uAtlas.z + uAtlas.w + fract(uv) * content;
  vec2 gx = dx * content;
  vec2 gy = dy * content;
  float rho = max(length(gx), length(gy));
  float cap = exp2(uAtlasSize.w);
  if (rho > cap) {
    float k = cap / rho;
    gx *= k;
    gy *= k;
  }
  vec2 inv = 1.0 / uAtlasSize.xy;
  return textureGrad(uAtlasTex, texel * inv, gx * inv, gy * inv).rgb;
}

vec3 material(int k, float cell, vec2 dwx, vec2 dwy) {
  float wrapW = uParams2.w;
  float rep = coastWrapSize(repeatVec(k)[k & 3], wrapW);
  float nCells = wrapW > 0.0 ? floor(wrapW / rep + 0.5) : 0.0;
  vec2 p = vWorld / rep;
  vec2 dpx = dwx / rep;
  vec2 dpy = dwy / rep;
  if (uSplatParams.w < 0.5) return atlasSample(cell, p, dpx, dpy);
  vec2 q = p - 0.5;
  vec2 i = floor(q);
  vec2 b = smoothstep(vec2(0.5 - CELL_BLEND), vec2(0.5 + CELL_BLEND), q - i);
  vec3 col = vec3(0.0);
  for (int j = 0; j < 4; j++) {
    ivec2 o = ivec2(j & 1, j >> 1);
    float w = (o.x == 1 ? b.x : 1.0 - b.x) * (o.y == 1 ? b.y : 1.0 - b.y);
    if (w <= 0.0) continue;
    ivec2 c = ivec2(i) + o;
    uint h = cellHash(nCells > 0.0 ? ivec2(wrapCellX(c.x, nCells), c.y) : c, uint(k));
    float ang = float(h & 255u) * (6.28318530718 / 256.0);
    float sc = SCALE_MIN + (SCALE_MAX - SCALE_MIN) * float((h >> 8u) & 255u) / 255.0;
    vec2 off = vec2(float((h >> 16u) & 255u), float(h >> 24u)) / 256.0;
    float cs = cos(ang);
    float sn = sin(ang);
    mat2 R = mat2(cs, sn, -sn, cs) * sc;
    vec2 uv = R * (p - (vec2(c) + 0.5)) + off;
    col += w * atlasSample(cell, uv, R * dpx, R * dpy);
  }
  return col;
}

void main() {
  vec2 dwx = dFdx(vWorld);
  vec2 dwy = dFdy(vWorld);
  float pxWorld = max(fwidth(vWorld.x), 0.0001);
  float tgt = uSplatInfo.y;
  float clip = tgt < 0.5 ? 1.0 : coastClip(coastDistance(uLand, vUV, vWorld, uParams2.w), pxWorld, tgt, uParams2.x, uOutline.a);
  vec4 ws[4];
  ws[0] = texture(uW0, vUV);
  ws[1] = texture(uW1, vUV);
  ws[2] = texture(uW2, vUV);
  ws[3] = texture(uW3, vUV);
  if (clip < 0.002) discard; // after every implicit-derivative fetch
  int n = int(uSplatInfo.x + 0.5);
  float total = 0.0;
  float h[16];
  float maxH = -1e9;
  float edge = uSplatParams.y;
  for (int k = 0; k < 16; k++) {
    if (k >= n) break;
    float w = ws[k >> 2][k & 3];
    total += w;
    h[k] = -1e9;
    if (w > 0.002) {
      vec2 np = vWorld / EDGE_PX;
      float nz = uParams2.w > 0.0
        ? 0.65 * vnoiseW(vWorld, EDGE_PX, uint(101 + k), uParams2.w) + 0.35 * vnoiseW(vWorld, EDGE_PX / 2.3, uint(211 + k), uParams2.w)
        : 0.65 * vnoise(np, uint(101 + k)) + 0.35 * vnoise(np * 2.3, uint(211 + k));
      h[k] = w + edge * (nz - 0.5);
      maxH = max(maxH, h[k]);
    }
  }
  float A = min(1.0, total);
  if (A < 0.002) discard;
  float floorH = maxH - uSplatParams.z;
  vec3 col = vec3(0.0);
  float sv = 0.0;
  for (int k = 0; k < 16; k++) {
    if (k >= n) break;
    float v = max(0.0, h[k] - floorH);
    if (v <= 0.0) continue;
    float cell = slotVec(k)[k & 3];
    vec3 c = cell < 0.0 ? vec3(0.5) : material(k, cell, dwx, dwy);
    col += v * c;
    sv += v;
  }
  col = sv > 0.0 ? col / sv : vec3(0.5);
  float a = A * uSplatParams.x * clip;
  finalColor = vec4(col * a, a);
}
`;

export const SPLAT_WGSL = /* wgsl */ `
struct GlobalUniforms {
  uProjectionMatrix: mat3x3<f32>,
  uWorldTransformMatrix: mat3x3<f32>,
  uWorldColorAlpha: vec4<f32>,
  uResolution: vec2<f32>,
}
struct LocalUniforms {
  uTransformMatrix: mat3x3<f32>,
  uColor: vec4<f32>,
  uRound: f32,
}
struct SplatUniforms {
  uSlots0: vec4<f32>,
  uSlots1: vec4<f32>,
  uSlots2: vec4<f32>,
  uSlots3: vec4<f32>,
  uRepeat0: vec4<f32>,
  uRepeat1: vec4<f32>,
  uRepeat2: vec4<f32>,
  uRepeat3: vec4<f32>,
  uAtlas: vec4<f32>,
  uAtlasSize: vec4<f32>,
  uSplatParams: vec4<f32>,
  uSplatInfo: vec4<f32>,
}
struct TileUniforms {
  uTileOrigin: vec4<f32>,
}
${LOOK_UNIFORMS_WGSL}@group(0) @binding(0) var<uniform> globalUniforms: GlobalUniforms;
@group(1) @binding(0) var<uniform> localUniforms: LocalUniforms;
@group(2) @binding(0) var uW0: texture_2d<f32>;
@group(2) @binding(1) var uW0Sampler: sampler;
@group(2) @binding(2) var uW1: texture_2d<f32>;
@group(2) @binding(3) var uW1Sampler: sampler;
@group(2) @binding(4) var uW2: texture_2d<f32>;
@group(2) @binding(5) var uW2Sampler: sampler;
@group(2) @binding(6) var uW3: texture_2d<f32>;
@group(2) @binding(7) var uW3Sampler: sampler;
@group(2) @binding(8) var uAtlasTex: texture_2d<f32>;
@group(2) @binding(9) var uAtlasTexSampler: sampler;
@group(2) @binding(10) var<uniform> splatUniforms: SplatUniforms;
@group(2) @binding(11) var<uniform> tileUniforms: TileUniforms;
@group(2) @binding(12) var uLand: texture_2d<f32>;
@group(2) @binding(13) var uLandSampler: sampler;
@group(2) @binding(14) var<uniform> lookUniforms: LookUniforms;

const CELL_BLEND: f32 = ${f(CELL_BLEND)};
const SCALE_MIN: f32 = ${f(CELL_SCALE_MIN)};
const SCALE_MAX: f32 = ${f(CELL_SCALE_MAX)};
const CELL_OFFSET: i32 = ${CELL_OFFSET};
const EDGE_PX: f32 = ${f(SPLAT_EDGE_PX)};

struct VOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vUV: vec2<f32>,
  @location(1) vWorld: vec2<f32>,
}

@vertex
fn mainVert(@location(0) aPosition: vec2<f32>, @location(1) aUV: vec2<f32>) -> VOut {
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  var out: VOut;
  out.position = vec4<f32>((mvp * vec3<f32>(aPosition, 1.0)).xy, 0.0, 1.0);
  out.vUV = aUV;
  out.vWorld = tileUniforms.uTileOrigin.xy + aPosition;
  return out;
}

fn cellHash(c: vec2<i32>, seed: u32) -> u32 {
  let u = bitcast<vec2<u32>>(c + vec2<i32>(CELL_OFFSET));
  var h = (u.x * 0x8da6b343u) ^ (u.y * 0xd8163841u) ^ (seed * 0xcb1ab31fu);
  h = (h ^ (h >> 16u)) * 0x7feb352du;
  h = (h ^ (h >> 15u)) * 0x846ca68bu;
  return h ^ (h >> 16u);
}

fn vnoise(p: vec2<f32>, seed: u32) -> f32 {
  let i = floor(p);
  let fr = p - i;
  let s = fr * fr * (3.0 - 2.0 * fr);
  let c = vec2<i32>(i);
  let k = 1.0 / 4294967296.0;
  let a = f32(cellHash(c, seed)) * k;
  let b = f32(cellHash(c + vec2<i32>(1, 0), seed)) * k;
  let d = f32(cellHash(c + vec2<i32>(0, 1), seed)) * k;
  let e = f32(cellHash(c + vec2<i32>(1, 1), seed)) * k;
  return mix(mix(a, b, s.x), mix(d, e, s.x), s.y);
}
${COAST_EDGE_WGSL}
// Plan/10 GLB7 (see the GLSL).
fn wrapCellX(x: i32, n: f32) -> i32 { return x - i32(n) * i32(floor(f32(x) / n)); }
fn vnoiseW(world: vec2<f32>, cell: f32, seed: u32, wrapW: f32) -> f32 {
  let n = max(1.0, floor(wrapW / cell + 0.5));
  let p = world * (n / wrapW);
  let i = floor(p);
  let fr = p - i;
  let s = fr * fr * (3.0 - 2.0 * fr);
  let c = vec2<i32>(i);
  let x0 = wrapCellX(c.x, n);
  let x1 = select(x0 + 1, 0, x0 + 1 >= i32(n));
  let k = 1.0 / 4294967296.0;
  let a = f32(cellHash(vec2<i32>(x0, c.y), seed)) * k;
  let b = f32(cellHash(vec2<i32>(x1, c.y), seed)) * k;
  let d = f32(cellHash(vec2<i32>(x0, c.y + 1), seed)) * k;
  let e = f32(cellHash(vec2<i32>(x1, c.y + 1), seed)) * k;
  return mix(mix(a, b, s.x), mix(d, e, s.x), s.y);
}
fn slotVec(i: i32) -> vec4<f32> {
  if (i < 4) { return splatUniforms.uSlots0; }
  if (i < 8) { return splatUniforms.uSlots1; }
  if (i < 12) { return splatUniforms.uSlots2; }
  return splatUniforms.uSlots3;
}

fn repeatVec(i: i32) -> vec4<f32> {
  if (i < 4) { return splatUniforms.uRepeat0; }
  if (i < 8) { return splatUniforms.uRepeat1; }
  if (i < 12) { return splatUniforms.uRepeat2; }
  return splatUniforms.uRepeat3;
}

fn atlasSample(cell: f32, uv: vec2<f32>, dx: vec2<f32>, dy: vec2<f32>) -> vec3<f32> {
  let A = splatUniforms.uAtlas;
  let S = splatUniforms.uAtlasSize;
  let cy = floor(cell / A.x);
  let cx = cell - cy * A.x;
  let content = S.z;
  let texel = vec2<f32>(cx, cy) * A.z + A.w + fract(uv) * content;
  var gx = dx * content;
  var gy = dy * content;
  let rho = max(length(gx), length(gy));
  let cap = exp2(S.w);
  if (rho > cap) {
    let k = cap / rho;
    gx = gx * k;
    gy = gy * k;
  }
  let inv = 1.0 / S.xy;
  return textureSampleGrad(uAtlasTex, uAtlasTexSampler, texel * inv, gx * inv, gy * inv).rgb;
}

fn material(k: i32, cell: f32, world: vec2<f32>, dwx: vec2<f32>, dwy: vec2<f32>) -> vec3<f32> {
  let wrapW = lookUniforms.uParams2.w;
  let rep = coastWrapSize(repeatVec(k)[k & 3], wrapW);
  let nCells = select(0.0, floor(wrapW / rep + 0.5), wrapW > 0.0);
  let p = world / rep;
  let dpx = dwx / rep;
  let dpy = dwy / rep;
  if (splatUniforms.uSplatParams.w < 0.5) { return atlasSample(cell, p, dpx, dpy); }
  let q = p - 0.5;
  let i = floor(q);
  let b = smoothstep(vec2<f32>(0.5 - CELL_BLEND), vec2<f32>(0.5 + CELL_BLEND), q - i);
  var col = vec3<f32>(0.0);
  for (var j: i32 = 0; j < 4; j++) {
    let o = vec2<i32>(j & 1, j >> 1u);
    let w = select(1.0 - b.x, b.x, o.x == 1) * select(1.0 - b.y, b.y, o.y == 1);
    if (w <= 0.0) { continue; }
    let c = vec2<i32>(i) + o;
    let h = cellHash(select(c, vec2<i32>(wrapCellX(c.x, nCells), c.y), nCells > 0.0), u32(k));
    let ang = f32(h & 255u) * (6.28318530718 / 256.0);
    let sc = SCALE_MIN + (SCALE_MAX - SCALE_MIN) * f32((h >> 8u) & 255u) / 255.0;
    let off = vec2<f32>(f32((h >> 16u) & 255u), f32(h >> 24u)) / 256.0;
    let cs = cos(ang);
    let sn = sin(ang);
    let R = mat2x2<f32>(cs, sn, -sn, cs) * sc;
    let uv = R * (p - (vec2<f32>(c) + 0.5)) + off;
    col = col + w * atlasSample(cell, uv, R * dpx, R * dpy);
  }
  return col;
}

@fragment
fn mainFrag(@location(0) vUV: vec2<f32>, @location(1) vWorld: vec2<f32>) -> @location(0) vec4<f32> {
  let dwx = dpdx(vWorld);
  let dwy = dpdy(vWorld);
  let pxWorld = max(fwidth(vWorld.x), 0.0001);
  let tgt = splatUniforms.uSplatInfo.y;
  var clip = 1.0;
  if (tgt > 0.5) {
    clip = coastClip(coastDistance(uLand, uLandSampler, vUV, vWorld, lookUniforms.uParams2.w), pxWorld, tgt, lookUniforms.uParams2.x, lookUniforms.uOutline.a);
  }
  if (clip < 0.002) { discard; }
  var ws: array<vec4<f32>, 4>;
  ws[0] = textureSampleLevel(uW0, uW0Sampler, vUV, 0.0);
  ws[1] = textureSampleLevel(uW1, uW1Sampler, vUV, 0.0);
  ws[2] = textureSampleLevel(uW2, uW2Sampler, vUV, 0.0);
  ws[3] = textureSampleLevel(uW3, uW3Sampler, vUV, 0.0);
  let P = splatUniforms.uSplatParams;
  let n = i32(splatUniforms.uSplatInfo.x + 0.5);
  var total = 0.0;
  var h: array<f32, 16>;
  var maxH = -1e9;
  for (var k: i32 = 0; k < 16; k++) {
    if (k >= n) { break; }
    let w = ws[k >> 2u][k & 3];
    total = total + w;
    h[k] = -1e9;
    if (w > 0.002) {
      let np = vWorld / EDGE_PX;
      var nz = 0.65 * vnoise(np, u32(101 + k)) + 0.35 * vnoise(np * 2.3, u32(211 + k));
      let wrapW = lookUniforms.uParams2.w;
      if (wrapW > 0.0) { nz = 0.65 * vnoiseW(vWorld, EDGE_PX, u32(101 + k), wrapW) + 0.35 * vnoiseW(vWorld, EDGE_PX / 2.3, u32(211 + k), wrapW); }
      h[k] = w + P.y * (nz - 0.5);
      maxH = max(maxH, h[k]);
    }
  }
  let A = min(1.0, total);
  if (A < 0.002) { discard; }
  let floorH = maxH - P.z;
  var col = vec3<f32>(0.0);
  var sv = 0.0;
  for (var k: i32 = 0; k < 16; k++) {
    if (k >= n) { break; }
    let v = max(0.0, h[k] - floorH);
    if (v <= 0.0) { continue; }
    let cell = slotVec(k)[k & 3];
    var c = vec3<f32>(0.5);
    if (cell >= 0.0) { c = material(k, cell, vWorld, dwx, dwy); }
    col = col + v * c;
    sv = sv + v;
  }
  if (sv > 0.0) { col = col / sv; } else { col = vec3<f32>(0.5); }
  let a = A * P.x * clip;
  return vec4<f32>(col * a, a);
}
`;
