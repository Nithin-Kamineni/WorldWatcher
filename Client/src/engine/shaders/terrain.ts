/** The themeable terrain shader (Phase 2): one quad per 1024² world tile, WebGPU (WGSL) and WebGL2
 * (GLSL ES 3) from the same inputs - change one, change the other. Compositing steps 1-3 and 6 of
 * Plan/04 §3.4 in one pass: water base, coast FX, land, land outline.
 *
 *   uLand    - this tile's 1:2 land mask (R8). Threshold + value noise -> the crisp, organic edge,
 *              as a distance in WORLD px (see coast.ts for why world px).
 *   uField   - the whole map's signed distance field. Read it ONLY through `fieldDistance()`,
 *              which is copied verbatim from coast.ts so there is one encoding (uFieldDecode:
 *              distance = texel.r * scale + offset; + = sea, world px).
 *   uWater / uGround - theme textures, tiled in world space with Inigo Quilez's "texture
 *              repetition" trick (two samples at noise-chosen offsets, blended), so an 8K map
 *              shows no grid of repeats. `uWaterFlat.a` / `uGroundFlat.a` = 1 once the texture
 *              has loaded; until then the flat mean colour draws (S7 progressive).
 *   uPattern - the hatch / dashes coastline pattern (alpha only).
 *   coastUniforms - per tile: world size of the field, tile origin, field decode, quality.
 *   lookUniforms  - ONE group shared by every tile (editor/core/theme `lookUniforms`):
 *     uCoast, uGlowColour, uOutline       RGBA
 *     uWaterHsv  (dh, ds, dv, stain)       uWaterFlat  (rgb, hasTexture)
 *     uGroundTint (rgb, -)                 uGroundFlat (rgb, hasTexture)
 *     uTexInfo   (water w, h, ground w, h texels)
 *     uPatternInfo (w, h, hasPattern, world px per pattern texel)
 *     uParams    (style index, fx distance world px, glow, seed)
 *     uParams2   (outline width world px, outline blend, world px per texel, -)
 *   uQuality - 1 normally; 0 (Memory Governor step 2) drops the shallow glow and ripple rings.
 *
 * Coast styles (COAST_STYLES order): 0 none, 1 solid, 2 glow, 3 ring, 4 ripple, 5 hatch,
 * 6 dashes - Wonderdraft's landmass.shader modes re-expressed on a distance field: its gaussian
 * blur of the land mask at radius r is G(d, r/2) = 1 - smoothstep(-r, r, d) here.
 *
 * The GLSL MUST start with `#version 300 es` (CLAUDE.md): without it Pixi compiles ES 1.0, where
 * fwidth / textureGrad don't exist, and every tile silently draws nothing. WGSL: every
 * textureSample / dpdx is at the top level (uniform control flow); branches use select(). */

import { COAST_EDGE_GLSL, COAST_EDGE_WGSL } from './coastEdge';

export const TERRAIN_GL_VERTEX = /* glsl */ `#version 300 es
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

export const TERRAIN_GL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUV;
in vec2 vWorld;
out vec4 finalColor;
uniform sampler2D uLand;
uniform sampler2D uField;
uniform sampler2D uWater;
uniform sampler2D uGround;
uniform sampler2D uPattern;
uniform vec2 uWorldSize;
uniform vec2 uFieldDecode;
uniform float uQuality;
uniform vec4 uCoast;
uniform vec4 uGlowColour;
uniform vec4 uOutline;
uniform vec4 uWaterHsv;
uniform vec4 uWaterFlat;
uniform vec4 uGroundTint;
uniform vec4 uGroundFlat;
uniform vec4 uTexInfo;
uniform vec4 uPatternInfo;
uniform vec4 uParams;
uniform vec4 uParams2;
uniform vec4 uDepth;
uniform vec4 uDepthShallow;
uniform vec4 uDepthDeep;

// Signed distance to the coast in world px (+ = sea), from any field encoding.
float fieldDistance(vec2 world) {
  return texture(uField, world / uWorldSize).r * uFieldDecode.x + uFieldDecode.y;
}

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
// Blurred land fraction at sea distance d for a blur of "sigma" s (0.5 at the coast).
float blurG(float d, float s) {
  return 1.0 - smoothstep(-2.0 * s, 2.0 * s, d);
}
${COAST_EDGE_GLSL}
// Texture without visible repetition: two samples at offsets picked by low-frequency noise k.
vec4 noTile(sampler2D s, vec2 uv, vec2 dx, vec2 dy, float k, float seed) {
  float l = k * 8.0;
  float f = fract(l);
  float ia = floor(l) + seed * 0.618;
  vec4 a = textureGrad(s, uv + sin(vec2(3.0, 7.0) * ia), dx, dy);
  vec4 b = textureGrad(s, uv + sin(vec2(3.0, 7.0) * (ia + 1.0)), dx, dy);
  float dd = dot(a.rgb - b.rgb, vec3(1.0));
  return mix(a, b, smoothstep(0.2, 0.8, f - 0.1 * dd));
}

void main() {
  float m = texture(uLand, vUV).r;
  float sd = fieldDistance(vWorld);
  // Plan/10 GLB7: on a globe map (uParams2.w = canvas width) every noise lattice and texture repeat
  // wraps at the seam (coastEdge.ts coastNoiseW / coastWrapSize); 0 = flat, as before.
  float wrapW = uParams2.w;
  float n = coastNoiseW(vWorld, 48.0, vec2(0.0), wrapW) * 0.6 + coastNoiseW(vWorld, 13.0, vec2(0.0), wrapW) * 0.4;
  float noiseOff = (n - 0.5) * 56.0;
  // The crisp edge: mask offset from 0.5 / its gradient per world px (1 texel = 2 world px), plus
  // noise - a signed distance in world px, + = land.
  float tx = 1.0 / 512.0;
  // Slope as the SUM OF ONE-SIDED |differences|, not the central difference: on a ramp they are
  // equal, but on a crest (a ridge of mask just under 0.5, which the land eraser's min() leaves
  // between strokes) the central difference cancels to ~0 and (m - 0.5) / g dived to -infinity,
  // cutting a one-texel crack of sea down the middle of the land the noise drew there (AU6).
  // Same rule in coastEdge.ts and freshwater.ts.
  float gx = abs(texture(uLand, vUV + vec2(tx, 0.0)).r - m) + abs(m - texture(uLand, vUV - vec2(tx, 0.0)).r);
  float gy = abs(texture(uLand, vUV + vec2(0.0, tx)).r - m) + abs(m - texture(uLand, vUV - vec2(0.0, tx)).r);
  float g = max(length(vec2(gx, gy)) * 0.25, 0.0001);
  float dWorld = (m - 0.5) / g + noiseOff;
  float pxWorld = max(fwidth(vWorld.x), 0.0001);
  float land = smoothstep(-0.7 * pxWorld, 0.7 * pxWorld, dWorld);
  // One coast distance for every FX (+ = sea): the mask's own near the edge (exact, noisy like
  // the edge), the field's further out - with the edge noise fading over 64 px, so far rings
  // follow the coast's shape without its wobble.
  float cd = mix(-dWorld, sd - noiseOff * (1.0 - smoothstep(0.0, 64.0, abs(sd))), smoothstep(4.0, 12.0, abs(dWorld)));
  float sea = max(cd, 0.0);
  float inland = max(-cd, 0.0);

  float style = uParams.x;
  float fx = max(uParams.y, 0.5);
  float seed = uParams.w;
  float scale = max(uParams2.z, 0.01);
  vec2 seedOff = vec2(fract(sin(seed * 12.9898 + 1.0) * 43758.5453), fract(sin(seed * 78.233 + 2.0) * 43758.5453)) * step(0.5, seed);
  vec2 dpx = dFdx(vWorld);
  vec2 dpy = dFdy(vWorld);

  // 1 water: texture (or its flat colour) -> stain -> HSV shift (Wonderdraft water.shader)
  vec2 wSize = max(uTexInfo.xy, vec2(1.0)) * scale;
  wSize *= coastWrapSize(wSize.x, wrapW) / wSize.x;
  vec4 wt = noTile(uWater, vWorld / wSize + seedOff, dpx / wSize, dpy / wSize, coastNoiseW(vWorld, wSize.x * 0.7, vec2(seed * 3.1), wrapW), seed);
  vec4 wsrc = mix(vec4(uWaterFlat.rgb, 1.0), wt, uWaterFlat.a);
  vec3 water = max(wsrc.rgb + 0.5 * uWaterHsv.w * (wsrc.a - 1.0), 0.0);
  vec3 hsv = rgb2hsv(water) + uWaterHsv.xyz;
  water = hsv2rgb(vec3(hsv.x, clamp(hsv.y, 0.0, 1.0), clamp(hsv.z, 0.0, 1.0)));

  // 1b sea depth bands (AU5): step the sea colour by distance from the coast, off the same field
  // the coast FX read. Mirrors editor/core/theme/depthBands.ts - change one, change both.
  float dAmt = uDepth.x;
  float dCount = max(uDepth.y, 1.0);
  float dSpacing = max(uDepth.z, 1.0);
  float dStyle = uDepth.w;
  float du = sea / dSpacing;
  float dw = clamp(max(fwidth(du), 1.0e-4) * 1.5, 0.001, 0.5);
  float df = fract(du);
  float dIdx = min(floor(du) + smoothstep(1.0 - dw, 1.0, df), dCount - 1.0);
  float dq = dCount > 1.5 ? dIdx / (dCount - 1.0) : 0.0;
  float dInside = step(0.5, du) * (1.0 - step(dCount - 0.5, du));
  float dLine = (1.0 - smoothstep(0.0, max(dw, 0.02), min(df, 1.0 - df))) * dInside;
  float dSteps = 1.0 - step(0.5, dStyle) * (1.0 - step(1.5, dStyle));
  float dLines = step(0.5, dStyle);
  water = mix(water, mix(uDepthShallow.rgb, uDepthDeep.rgb, dq), clamp(dAmt * dSteps, 0.0, 1.0));
  water = mix(water, uDepthDeep.rgb, clamp(dAmt * dLines * dLine, 0.0, 1.0));

  // 3 land: ground texture colorized by the ground colour (Wonderdraft colorize.shader)
  vec2 gSize = max(uTexInfo.zw, vec2(1.0)) * scale;
  gSize *= coastWrapSize(gSize.x, wrapW) / gSize.x;
  vec4 gt = noTile(uGround, vWorld / gSize + seedOff * 0.37, dpx / gSize, dpy / gSize, coastNoiseW(vWorld, gSize.x * 0.7, vec2(17.0), wrapW), 0.0);
  vec3 gsrc = mix(uGroundFlat.rgb, gt.rgb, uGroundFlat.a);
  float lum = (gsrc.r + gsrc.g + gsrc.b) / 3.0;
  vec3 ground = mix(lum * uGroundTint.rgb, max(vec3(lum) + uGroundTint.rgb - 1.0, 0.0), 0.5);

  // 2 coast FX (sea side)
  float aa = max(pxWorld, 0.75);
  float a = 0.0;
  float gl = blurG(sea, 0.5 * fx);
  if (style < 0.5) {
    a = 0.0;
  } else if (style < 1.5) {
    a = 1.0 - smoothstep(fx - aa, fx + aa, sea);
  } else if (style < 2.5) {
    a = gl;
  } else if (style < 3.5) {
    float gr = sqrt(blurG(sea, 0.125 * fx)) * 2.0;
    float ring = clamp(1.0 - abs(gr - 0.35) * 2.5, 0.0, 1.0) * smoothstep(0.19, 0.21, gr);
    a = mix(ring, 0.5, smoothstep(0.49, 0.51, gr));
  } else if (style < 4.5) {
    float gp = pow(max(blurG(sea, 0.25 * fx), 1.0e-6), 0.3);
    a = smoothstep(0.2, 0.5, gp) * 0.33;
    a = mix(a, 0.5, smoothstep(0.49, 0.51, gp));
    a = mix(a, 0.67, smoothstep(0.64, 0.66, gp));
    float rv = sea / (0.35 * fx);
    float rw = max(fwidth(rv), 0.0001);
    float rings = 1.0 - smoothstep(0.0, clamp(rw * 1.5, 0.02, 0.5), abs(fract(rv) - 0.5) - 0.06);
    rings *= (1.0 - smoothstep(fx, 2.2 * fx, sea)) * (1.0 - smoothstep(0.3, 0.6, rw)) * uQuality;
    a = max(a, rings * 0.6);
  } else if (style > 4.5) {
    a = gl * 2.0;
  }
  vec3 seaCol = mix(water, uCoast.rgb, clamp(uCoast.a * a, 0.0, 1.0));
  vec2 pSize = max(uPatternInfo.xy, vec2(1.0)) * max(uPatternInfo.w, 0.01);
  pSize *= coastWrapSize(pSize.x, wrapW) / pSize.x;
  float pat = textureGrad(uPattern, vWorld / pSize, dpx / pSize, dpy / pSize).a * uPatternInfo.z;
  if (style > 4.5) {
    float cap = style > 5.5 ? 0.8 : 1.0;
    seaCol = mix(seaCol, uOutline.rgb, clamp(pat * gl * gl * 4.0, 0.0, cap));
  }
  float glowA = uParams.z * uQuality * pow(1.0 - smoothstep(0.0, 2.0 * fx, sea), 2.0);
  seaCol = mix(seaCol, uGlowColour.rgb, clamp(glowA * uGlowColour.a, 0.0, 1.0));

  // inner shadow along the coast (Wonderdraft "landmass outline blend")
  float shadow = pow(max(blurG(inland, 0.5 * fx), 1.0e-6), max(uParams2.y, 0.01)) * uOutline.a;
  ground = mix(ground, uOutline.rgb, clamp(shadow, 0.0, 1.0));

  vec3 col = mix(seaCol, ground, land);
  // 6 the outline: width in world px, never thinner than ~1.5 screen px
  float halfW = max(uParams2.x * 0.5, pxWorld * 0.75);
  float edge = (1.0 - smoothstep(halfW, halfW + pxWorld, abs(dWorld))) * step(0.001, uParams2.x);
  col = mix(col, uOutline.rgb, edge * uOutline.a);
  finalColor = vec4(col, 1.0);
}
`;

export const TERRAIN_WGSL = /* wgsl */ `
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
struct CoastUniforms {
  uWorldSize: vec2<f32>,
  uTileOrigin: vec2<f32>,
  uFieldDecode: vec2<f32>,
  uQuality: f32,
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

@group(0) @binding(0) var<uniform> globalUniforms: GlobalUniforms;
@group(1) @binding(0) var<uniform> localUniforms: LocalUniforms;
@group(2) @binding(0) var uLand: texture_2d<f32>;
@group(2) @binding(1) var uLandSampler: sampler;
@group(2) @binding(2) var uField: texture_2d<f32>;
@group(2) @binding(3) var uFieldSampler: sampler;
@group(2) @binding(4) var uWater: texture_2d<f32>;
@group(2) @binding(5) var uWaterSampler: sampler;
@group(2) @binding(6) var uGround: texture_2d<f32>;
@group(2) @binding(7) var uGroundSampler: sampler;
@group(2) @binding(8) var uPattern: texture_2d<f32>;
@group(2) @binding(9) var uPatternSampler: sampler;
@group(2) @binding(10) var<uniform> coastUniforms: CoastUniforms;
@group(2) @binding(11) var<uniform> lookUniforms: LookUniforms;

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
  out.vWorld = coastUniforms.uTileOrigin + aPosition;
  return out;
}

// Signed distance to the coast in world px (+ = sea), from any field encoding.
fn fieldDistance(world: vec2<f32>) -> f32 {
  return textureSample(uField, uFieldSampler, world / coastUniforms.uWorldSize).r * coastUniforms.uFieldDecode.x + coastUniforms.uFieldDecode.y;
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
fn blurG(d: f32, s: f32) -> f32 {
  return 1.0 - smoothstep(-2.0 * s, 2.0 * s, d);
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
fn noTileGround(uv: vec2<f32>, dx: vec2<f32>, dy: vec2<f32>, k: f32, seed: f32) -> vec4<f32> {
  let l = k * 8.0;
  let f = fract(l);
  let ia = floor(l) + seed * 0.618;
  let a = textureSampleGrad(uGround, uGroundSampler, uv + sin(vec2<f32>(3.0, 7.0) * ia), dx, dy);
  let b = textureSampleGrad(uGround, uGroundSampler, uv + sin(vec2<f32>(3.0, 7.0) * (ia + 1.0)), dx, dy);
  let dd = dot(a.rgb - b.rgb, vec3<f32>(1.0));
  return mix(a, b, smoothstep(0.2, 0.8, f - 0.1 * dd));
}

@fragment
fn mainFrag(@location(0) vUV: vec2<f32>, @location(1) vWorld: vec2<f32>) -> @location(0) vec4<f32> {
  let L = lookUniforms;
  let quality = coastUniforms.uQuality;
  let m = textureSample(uLand, uLandSampler, vUV).r;
  let sd = fieldDistance(vWorld);
  let wrapW = L.uParams2.w; // Plan/10 GLB7 (see the GLSL)
  let n = coastNoiseW(vWorld, 48.0, vec2<f32>(0.0), wrapW) * 0.6 + coastNoiseW(vWorld, 13.0, vec2<f32>(0.0), wrapW) * 0.4;
  let noiseOff = (n - 0.5) * 56.0;
  let tx = 1.0 / 512.0;
  let gx = abs(textureSample(uLand, uLandSampler, vUV + vec2<f32>(tx, 0.0)).r - m) + abs(m - textureSample(uLand, uLandSampler, vUV - vec2<f32>(tx, 0.0)).r);
  let gy = abs(textureSample(uLand, uLandSampler, vUV + vec2<f32>(0.0, tx)).r - m) + abs(m - textureSample(uLand, uLandSampler, vUV - vec2<f32>(0.0, tx)).r);
  let g = max(length(vec2<f32>(gx, gy)) * 0.25, 0.0001);
  let dWorld = (m - 0.5) / g + noiseOff;
  let pxWorld = max(fwidth(vWorld.x), 0.0001);
  let land = smoothstep(-0.7 * pxWorld, 0.7 * pxWorld, dWorld);
  let cd = mix(-dWorld, sd - noiseOff * (1.0 - smoothstep(0.0, 64.0, abs(sd))), smoothstep(4.0, 12.0, abs(dWorld)));
  let sea = max(cd, 0.0);
  let inland = max(-cd, 0.0);

  let style = L.uParams.x;
  let fx = max(L.uParams.y, 0.5);
  let seed = L.uParams.w;
  let scale = max(L.uParams2.z, 0.01);
  let seedOff = vec2<f32>(fract(sin(seed * 12.9898 + 1.0) * 43758.5453), fract(sin(seed * 78.233 + 2.0) * 43758.5453)) * step(0.5, seed);
  let dpx = dpdx(vWorld);
  let dpy = dpdy(vWorld);

  // 1 water
  let wSize0 = max(L.uTexInfo.xy, vec2<f32>(1.0)) * scale;
  let wSize = wSize0 * (coastWrapSize(wSize0.x, wrapW) / wSize0.x);
  let wt = noTileWater(vWorld / wSize + seedOff, dpx / wSize, dpy / wSize, coastNoiseW(vWorld, wSize.x * 0.7, vec2<f32>(seed * 3.1), wrapW), seed);
  let wsrc = mix(vec4<f32>(L.uWaterFlat.rgb, 1.0), wt, L.uWaterFlat.a);
  var water = max(wsrc.rgb + 0.5 * L.uWaterHsv.w * (wsrc.a - 1.0), vec3<f32>(0.0));
  let hsv = rgb2hsv(water) + L.uWaterHsv.xyz;
  water = hsv2rgb(vec3<f32>(hsv.x, clamp(hsv.y, 0.0, 1.0), clamp(hsv.z, 0.0, 1.0)));

  // 1b sea depth bands (AU5) - mirrors editor/core/theme/depthBands.ts and the GLSL above.
  let dAmt = L.uDepth.x;
  let dCount = max(L.uDepth.y, 1.0);
  let dSpacing = max(L.uDepth.z, 1.0);
  let dStyle = L.uDepth.w;
  let du = sea / dSpacing;
  let dw = clamp(max(fwidth(du), 1.0e-4) * 1.5, 0.001, 0.5);
  let df = fract(du);
  let dIdx = min(floor(du) + smoothstep(1.0 - dw, 1.0, df), dCount - 1.0);
  let dq = select(0.0, dIdx / (dCount - 1.0), dCount > 1.5);
  let dInside = step(0.5, du) * (1.0 - step(dCount - 0.5, du));
  let dLine = (1.0 - smoothstep(0.0, max(dw, 0.02), min(df, 1.0 - df))) * dInside;
  let dSteps = 1.0 - step(0.5, dStyle) * (1.0 - step(1.5, dStyle));
  let dLines = step(0.5, dStyle);
  water = mix(water, mix(L.uDepthShallow.rgb, L.uDepthDeep.rgb, dq), clamp(dAmt * dSteps, 0.0, 1.0));
  water = mix(water, L.uDepthDeep.rgb, clamp(dAmt * dLines * dLine, 0.0, 1.0));

  // 3 land
  let gSize0 = max(L.uTexInfo.zw, vec2<f32>(1.0)) * scale;
  let gSize = gSize0 * (coastWrapSize(gSize0.x, wrapW) / gSize0.x);
  let gt = noTileGround(vWorld / gSize + seedOff * 0.37, dpx / gSize, dpy / gSize, coastNoiseW(vWorld, gSize.x * 0.7, vec2<f32>(17.0), wrapW), 0.0);
  let gsrc = mix(L.uGroundFlat.rgb, gt.rgb, L.uGroundFlat.a);
  let lum = (gsrc.r + gsrc.g + gsrc.b) / 3.0;
  var ground = mix(lum * L.uGroundTint.rgb, max(vec3<f32>(lum) + L.uGroundTint.rgb - 1.0, vec3<f32>(0.0)), 0.5);

  // 2 coast FX - every style evaluated, the chosen one selected (uniform control flow)
  let aa = max(pxWorld, 0.75);
  let gl = blurG(sea, 0.5 * fx);
  let aSolid = 1.0 - smoothstep(fx - aa, fx + aa, sea);
  let gr = sqrt(blurG(sea, 0.125 * fx)) * 2.0;
  let ringBand = clamp(1.0 - abs(gr - 0.35) * 2.5, 0.0, 1.0) * smoothstep(0.19, 0.21, gr);
  let aRing = mix(ringBand, 0.5, smoothstep(0.49, 0.51, gr));
  let gp = pow(max(blurG(sea, 0.25 * fx), 1.0e-6), 0.3);
  var aRipple = smoothstep(0.2, 0.5, gp) * 0.33;
  aRipple = mix(aRipple, 0.5, smoothstep(0.49, 0.51, gp));
  aRipple = mix(aRipple, 0.67, smoothstep(0.64, 0.66, gp));
  let rv = sea / (0.35 * fx);
  let rw = max(fwidth(rv), 0.0001);
  var rings = 1.0 - smoothstep(0.0, clamp(rw * 1.5, 0.02, 0.5), abs(fract(rv) - 0.5) - 0.06);
  rings = rings * (1.0 - smoothstep(fx, 2.2 * fx, sea)) * (1.0 - smoothstep(0.3, 0.6, rw)) * quality;
  aRipple = max(aRipple, rings * 0.6);
  var a = 0.0;
  a = select(a, aSolid, style > 0.5 && style < 1.5);
  a = select(a, gl, style > 1.5 && style < 2.5);
  a = select(a, aRing, style > 2.5 && style < 3.5);
  a = select(a, aRipple, style > 3.5 && style < 4.5);
  a = select(a, gl * 2.0, style > 4.5);
  var seaCol = mix(water, L.uCoast.rgb, clamp(L.uCoast.a * a, 0.0, 1.0));
  let pSize0 = max(L.uPatternInfo.xy, vec2<f32>(1.0)) * max(L.uPatternInfo.w, 0.01);
  let pSize = pSize0 * (coastWrapSize(pSize0.x, wrapW) / pSize0.x);
  let pat = textureSampleGrad(uPattern, uPatternSampler, vWorld / pSize, dpx / pSize, dpy / pSize).a * L.uPatternInfo.z;
  let cap = select(1.0, 0.8, style > 5.5);
  let patA = select(0.0, clamp(pat * gl * gl * 4.0, 0.0, cap), style > 4.5);
  seaCol = mix(seaCol, L.uOutline.rgb, patA);
  let glowA = L.uParams.z * quality * pow(1.0 - smoothstep(0.0, 2.0 * fx, sea), 2.0);
  seaCol = mix(seaCol, L.uGlowColour.rgb, clamp(glowA * L.uGlowColour.a, 0.0, 1.0));

  let shadow = pow(max(blurG(inland, 0.5 * fx), 1.0e-6), max(L.uParams2.y, 0.01)) * L.uOutline.a;
  ground = mix(ground, L.uOutline.rgb, clamp(shadow, 0.0, 1.0));

  var col = mix(seaCol, ground, land);
  let halfW = max(L.uParams2.x * 0.5, pxWorld * 0.75);
  let edge = (1.0 - smoothstep(halfW, halfW + pxWorld, abs(dWorld))) * step(0.001, L.uParams2.x);
  col = mix(col, L.uOutline.rgb, edge * L.uOutline.a);
  return vec4<f32>(col, 1.0);
}
`;

/** Names of the lookUniforms members, in WGSL struct order (all vec4<f32>). */
export const LOOK_UNIFORM_NAMES = [
  'uCoast',
  'uGlowColour',
  'uOutline',
  'uWaterHsv',
  'uWaterFlat',
  'uGroundTint',
  'uGroundFlat',
  'uTexInfo',
  'uPatternInfo',
  'uParams',
  'uParams2',
  'uDepth',
  'uDepthShallow',
  'uDepthDeep',
] as const;
export type LookUniformName = (typeof LOOK_UNIFORM_NAMES)[number];
