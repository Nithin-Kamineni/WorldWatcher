/** The `freshwater` shader (Phase 3, Plan/04 §3.4 render order 7; Wonderdraft's freshwater
 * colours in its landmass.shader): lakes and rivers drawn OVER the land and the paint layers, one
 * quad per freshwater mask tile that exists. WebGPU (WGSL) and WebGL2 (GLSL ES 3) from the same
 * inputs - change one, change the other.
 *
 *   uFresh   - this tile's 1:2 freshwater mask (R8). Threshold + value noise -> a crisp, organic
 *              edge as a distance in world px (+ = water), exactly like the land edge.
 *   uLand    - the SAME tile of the land mask. Its edge is rebuilt here with the terrain shader's
 *              own formula and noise, and multiplies the output: freshwater over the sea draws
 *              nothing, and a river meets the coast exactly where the coast is drawn.
 *   uWater   - the theme's water texture (TerrainLook's), sampled like the terrain shader's sea:
 *              what shows through a lake, under the theme's freshwater colour.
 *   lookUniforms  - TerrainLook's shared group (same struct as terrain.ts; only the water, coast
 *              and seed members are read here).
 *   freshLook (shared, FreshwaterRenderer):
 *     uFreshFill    RGBA  - theme `freshwaterColour` (alpha = how much of it covers the water)
 *     uFreshOutline RGBA  - theme `freshwaterOutlineColour`
 *     uFreshParams  (outline width world px, shore glow 0..1, layer opacity, edge noise world px)
 *   tileUniforms (per tile): uTileOrigin.
 *
 * Output is premultiplied alpha (Pixi's normal blend).
 *
 * The GLSL MUST start with `#version 300 es` (CLAUDE.md). WGSL: every textureSample / dpdx is at
 * the top level (uniform control flow); no branches. */

import { COAST_EDGE_GLSL, COAST_EDGE_WGSL } from './coastEdge';

export const FRESH_GL_VERTEX = /* glsl */ `#version 300 es
in vec2 aPosition;
in vec2 aUV;
out vec2 vUV;
out vec2 vWorld;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
uniform vec2 uTileOrigin;
void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vUV = aUV;
  vWorld = uTileOrigin + aPosition;
}
`;

export const FRESH_GL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUV;
in vec2 vWorld;
out vec4 finalColor;
uniform sampler2D uFresh;
uniform sampler2D uLand;
uniform sampler2D uWater;
uniform vec4 uCoast;
uniform vec4 uWaterHsv;
uniform vec4 uWaterFlat;
uniform vec4 uTexInfo;
uniform vec4 uParams;
uniform vec4 uParams2;
uniform vec4 uFreshFill;
uniform vec4 uFreshOutline;
uniform vec4 uFreshParams;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1.0e-10)), d / (q.x + 1.0e-10), q.x);
}
vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}
${COAST_EDGE_GLSL}
vec4 noTile(sampler2D s, vec2 uv, vec2 dx, vec2 dy, float k, float seed) {
  float l = k * 8.0;
  float f = fract(l);
  float ia = floor(l) + seed * 0.618;
  vec4 a = textureGrad(s, uv + sin(vec2(3.0, 7.0) * ia), dx, dy);
  vec4 b = textureGrad(s, uv + sin(vec2(3.0, 7.0) * (ia + 1.0)), dx, dy);
  float dd = dot(a.rgb - b.rgb, vec3(1.0));
  return mix(a, b, smoothstep(0.2, 0.8, f - 0.1 * dd));
}
// Mask edge as a signed distance in world px (+ = inside): offset from 0.5 over the gradient
// per world px (1 texel = 2 world px), plus noise.
float edgeDist(sampler2D s, vec2 uv, float noiseOff) {
  float tx = 1.0 / 512.0;
  float m = texture(s, uv).r;
  float gx = abs(texture(s, uv + vec2(tx, 0.0)).r - m) + abs(m - texture(s, uv - vec2(tx, 0.0)).r);
  float gy = abs(texture(s, uv + vec2(0.0, tx)).r - m) + abs(m - texture(s, uv - vec2(0.0, tx)).r);
  float g = max(length(vec2(gx, gy)) * 0.25, 0.0001);
  return (m - 0.5) / g + noiseOff;
}

void main() {
  float pxWorld = max(fwidth(vWorld.x), 0.0001);
  // Land coverage - the terrain shader's edge, same noise, so the clip lands on the drawn coast.
  // Plan/10 GLB7: globe maps wrap every lattice / repeat at the seam (uParams2.w = width; 0 = flat).
  float wrapW = uParams2.w;
  float nL = coastNoiseW(vWorld, 48.0, vec2(0.0), wrapW) * 0.6 + coastNoiseW(vWorld, 13.0, vec2(0.0), wrapW) * 0.4;
  float land = smoothstep(-0.7 * pxWorld, 0.7 * pxWorld, edgeDist(uLand, vUV, (nL - 0.5) * 56.0));
  // Freshwater edge: finer noise than the coast (rivers are narrow). Band-limited by zoom: each
  // octave fades out before a screen px spans half its period, or it aliases into per-pixel
  // speckle that, at +-5 world px, punches holes through a river only a few screen px wide.
  float nF = (coastNoiseW(vWorld, 24.0, vec2(31.0), wrapW) - 0.5) * 0.6 * (1.0 - smoothstep(4.0, 10.0, pxWorld))
           + (coastNoiseW(vWorld, 7.0, vec2(-11.0), wrapW) - 0.5) * 0.4 * (1.0 - smoothstep(1.0, 3.0, pxWorld));
  float dF = edgeDist(uFresh, vUV, nF * uFreshParams.w);
  float water = smoothstep(-0.7 * pxWorld, 0.7 * pxWorld, dF);

  // The sea's water, as the terrain shader draws it (texture or flat colour -> stain -> HSV).
  float seed = uParams.w;
  float scale = max(uParams2.z, 0.01);
  vec2 seedOff = vec2(fract(sin(seed * 12.9898 + 1.0) * 43758.5453), fract(sin(seed * 78.233 + 2.0) * 43758.5453)) * step(0.5, seed);
  vec2 dpx = dFdx(vWorld);
  vec2 dpy = dFdy(vWorld);
  vec2 wSize = max(uTexInfo.xy, vec2(1.0)) * scale;
  wSize *= coastWrapSize(wSize.x, wrapW) / wSize.x;
  vec4 wt = noTile(uWater, vWorld / wSize + seedOff, dpx / wSize, dpy / wSize, coastNoiseW(vWorld, wSize.x * 0.7, vec2(seed * 3.1), wrapW), seed);
  vec4 wsrc = mix(vec4(uWaterFlat.rgb, 1.0), wt, uWaterFlat.a);
  vec3 wcol = max(wsrc.rgb + 0.5 * uWaterHsv.w * (wsrc.a - 1.0), 0.0);
  vec3 hsv = rgb2hsv(wcol) + uWaterHsv.xyz;
  wcol = hsv2rgb(vec3(hsv.x, clamp(hsv.y, 0.0, 1.0), clamp(hsv.z, 0.0, 1.0)));

  // Fill: the theme's freshwater colour over the water, then the coast colour glowing in from
  // the shore (Wonderdraft mixes its coastal colour into freshwater the same way).
  vec3 fill = mix(wcol, uFreshFill.rgb, uFreshFill.a);
  float depth = max(dF, 0.0);
  float glowW = max(4.0, uFreshParams.x * 3.0 + 6.0);
  float glowA = uFreshParams.y * uCoast.a * pow(1.0 - smoothstep(0.0, glowW, depth), 2.0);
  fill = mix(fill, uCoast.rgb, clamp(glowA, 0.0, 1.0));

  // Outline centred on the edge; never thinner than ~1.5 screen px - but that minimum grows
  // OUTWARD only. Centred, it covered the whole of a 3-screen-px river when zoomed out (an 8K map
  // at fit), leaving a dark line full of holes. Zoomed in (pxWorld <= 1.33 at the default 2 px
  // outline) this is the same band as before.
  float olIn = uFreshParams.x * 0.5;
  float olOut = max(olIn, pxWorld * 1.5 - olIn);
  float e = (1.0 - smoothstep(olIn, olIn + pxWorld, dF)) * (1.0 - smoothstep(olOut, olOut + pxWorld, -dF)) * step(0.001, uFreshParams.x) * uFreshOutline.a;

  vec4 col = vec4(fill * water, water);
  col = col * (1.0 - e) + vec4(uFreshOutline.rgb * e, e);
  finalColor = col * (land * uFreshParams.z);
}
`;

export const FRESH_WGSL = /* wgsl */ `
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
struct TileUniforms {
  uTileOrigin: vec2<f32>,
}
struct LookUniforms {
  uCoast: vec4<f32>,
  uGlowColour: vec4<f32>,
  uOutline: vec4<f32>,
  uWaterHsv: vec4<f32>,
  uWaterFlat: vec4<f32>,
  uGroundTint: vec4<f32>,
  uGroundFlat: vec4<f32>,
  uTexInfo: vec4<f32>,
  uPatternInfo: vec4<f32>,
  uParams: vec4<f32>,
  uParams2: vec4<f32>,
  uDepth: vec4<f32>,
  uDepthShallow: vec4<f32>,
  uDepthDeep: vec4<f32>,
}
struct FreshLook {
  uFreshFill: vec4<f32>,
  uFreshOutline: vec4<f32>,
  uFreshParams: vec4<f32>,
}

@group(0) @binding(0) var<uniform> globalUniforms: GlobalUniforms;
@group(1) @binding(0) var<uniform> localUniforms: LocalUniforms;
@group(2) @binding(0) var uFresh: texture_2d<f32>;
@group(2) @binding(1) var uFreshSampler: sampler;
@group(2) @binding(2) var uLand: texture_2d<f32>;
@group(2) @binding(3) var uLandSampler: sampler;
@group(2) @binding(4) var uWater: texture_2d<f32>;
@group(2) @binding(5) var uWaterSampler: sampler;
@group(2) @binding(6) var<uniform> tileUniforms: TileUniforms;
@group(2) @binding(7) var<uniform> lookUniforms: LookUniforms;
@group(2) @binding(8) var<uniform> freshLook: FreshLook;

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
  out.vWorld = tileUniforms.uTileOrigin + aPosition;
  return out;
}

fn hash(q: vec2<f32>) -> f32 {
  var p = fract(q * vec2<f32>(123.34, 456.21));
  p = p + dot(p, p + 45.32);
  return fract(p.x * p.y);
}
fn vnoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2<f32>(1.0, 0.0)), u.x), mix(hash(i + vec2<f32>(0.0, 1.0)), hash(i + vec2<f32>(1.0, 1.0)), u.x), u.y);
}
fn rgb2hsv(c: vec3<f32>) -> vec3<f32> {
  let K = vec4<f32>(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  let p = mix(vec4<f32>(c.bg, K.wz), vec4<f32>(c.gb, K.xy), step(c.b, c.g));
  let q = mix(vec4<f32>(p.xyw, c.r), vec4<f32>(c.r, p.yzx), step(p.x, c.r));
  let d = q.x - min(q.w, q.y);
  return vec3<f32>(abs(q.z + (q.w - q.y) / (6.0 * d + 1.0e-10)), d / (q.x + 1.0e-10), q.x);
}
fn hsv2rgb(c: vec3<f32>) -> vec3<f32> {
  let K = vec4<f32>(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  let p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, vec3<f32>(0.0), vec3<f32>(1.0)), c.y);
}
${COAST_EDGE_WGSL}
fn noTileWater(uv: vec2<f32>, dx: vec2<f32>, dy: vec2<f32>, k: f32, seed: f32) -> vec4<f32> {
  let l = k * 8.0;
  let f = fract(l);
  let ia = floor(l) + seed * 0.618;
  let a = textureSampleGrad(uWater, uWaterSampler, uv + sin(vec2<f32>(3.0, 7.0) * ia), dx, dy);
  let b = textureSampleGrad(uWater, uWaterSampler, uv + sin(vec2<f32>(3.0, 7.0) * (ia + 1.0)), dx, dy);
  let dd = dot(a.rgb - b.rgb, vec3<f32>(1.0));
  return mix(a, b, smoothstep(0.2, 0.8, f - 0.1 * dd));
}

@fragment
fn mainFrag(@location(0) vUV: vec2<f32>, @location(1) vWorld: vec2<f32>) -> @location(0) vec4<f32> {
  let L = lookUniforms;
  let F = freshLook;
  let pxWorld = max(fwidth(vWorld.x), 0.0001);
  let tx = 1.0 / 512.0;

  let mL = textureSample(uLand, uLandSampler, vUV).r;
  let gxL = abs(textureSample(uLand, uLandSampler, vUV + vec2<f32>(tx, 0.0)).r - mL) + abs(mL - textureSample(uLand, uLandSampler, vUV - vec2<f32>(tx, 0.0)).r);
  let gyL = abs(textureSample(uLand, uLandSampler, vUV + vec2<f32>(0.0, tx)).r - mL) + abs(mL - textureSample(uLand, uLandSampler, vUV - vec2<f32>(0.0, tx)).r);
  let wrapW = L.uParams2.w; // Plan/10 GLB7 (see the GLSL)
  let nL = coastNoiseW(vWorld, 48.0, vec2<f32>(0.0), wrapW) * 0.6 + coastNoiseW(vWorld, 13.0, vec2<f32>(0.0), wrapW) * 0.4;
  let dL = (mL - 0.5) / max(length(vec2<f32>(gxL, gyL)) * 0.25, 0.0001) + (nL - 0.5) * 56.0;
  let land = smoothstep(-0.7 * pxWorld, 0.7 * pxWorld, dL);

  let mF = textureSample(uFresh, uFreshSampler, vUV).r;
  let gxF = abs(textureSample(uFresh, uFreshSampler, vUV + vec2<f32>(tx, 0.0)).r - mF) + abs(mF - textureSample(uFresh, uFreshSampler, vUV - vec2<f32>(tx, 0.0)).r);
  let gyF = abs(textureSample(uFresh, uFreshSampler, vUV + vec2<f32>(0.0, tx)).r - mF) + abs(mF - textureSample(uFresh, uFreshSampler, vUV - vec2<f32>(0.0, tx)).r);
  let nF = (coastNoiseW(vWorld, 24.0, vec2<f32>(31.0), wrapW) - 0.5) * 0.6 * (1.0 - smoothstep(4.0, 10.0, pxWorld))
         + (coastNoiseW(vWorld, 7.0, vec2<f32>(-11.0), wrapW) - 0.5) * 0.4 * (1.0 - smoothstep(1.0, 3.0, pxWorld));
  let dF = (mF - 0.5) / max(length(vec2<f32>(gxF, gyF)) * 0.25, 0.0001) + nF * F.uFreshParams.w;
  let water = smoothstep(-0.7 * pxWorld, 0.7 * pxWorld, dF);

  let seed = L.uParams.w;
  let scale = max(L.uParams2.z, 0.01);
  let seedOff = vec2<f32>(fract(sin(seed * 12.9898 + 1.0) * 43758.5453), fract(sin(seed * 78.233 + 2.0) * 43758.5453)) * step(0.5, seed);
  let dpx = dpdx(vWorld);
  let dpy = dpdy(vWorld);
  let wSize0 = max(L.uTexInfo.xy, vec2<f32>(1.0)) * scale;
  let wSize = wSize0 * (coastWrapSize(wSize0.x, wrapW) / wSize0.x);
  let wt = noTileWater(vWorld / wSize + seedOff, dpx / wSize, dpy / wSize, coastNoiseW(vWorld, wSize.x * 0.7, vec2<f32>(seed * 3.1), wrapW), seed);
  let wsrc = mix(vec4<f32>(L.uWaterFlat.rgb, 1.0), wt, L.uWaterFlat.a);
  var wcol = max(wsrc.rgb + 0.5 * L.uWaterHsv.w * (wsrc.a - 1.0), vec3<f32>(0.0));
  let hsv = rgb2hsv(wcol) + L.uWaterHsv.xyz;
  wcol = hsv2rgb(vec3<f32>(hsv.x, clamp(hsv.y, 0.0, 1.0), clamp(hsv.z, 0.0, 1.0)));

  var fill = mix(wcol, F.uFreshFill.rgb, F.uFreshFill.a);
  let depth = max(dF, 0.0);
  let glowW = max(4.0, F.uFreshParams.x * 3.0 + 6.0);
  let glowA = F.uFreshParams.y * L.uCoast.a * pow(1.0 - smoothstep(0.0, glowW, depth), 2.0);
  fill = mix(fill, L.uCoast.rgb, clamp(glowA, 0.0, 1.0));

  let olIn = F.uFreshParams.x * 0.5;
  let olOut = max(olIn, pxWorld * 1.5 - olIn);
  let e = (1.0 - smoothstep(olIn, olIn + pxWorld, dF)) * (1.0 - smoothstep(olOut, olOut + pxWorld, -dF)) * step(0.001, F.uFreshParams.x) * F.uFreshOutline.a;

  var col = vec4<f32>(fill * water, water);
  col = col * (1.0 - e) + vec4<f32>(F.uFreshOutline.rgb * e, e);
  return col * (land * F.uFreshParams.z);
}
`;

/** Edge noise amplitude of the freshwater threshold, world px (peak to peak). */
export const FRESH_EDGE_NOISE = 10;
