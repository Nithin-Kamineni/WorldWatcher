/** Colour-paint shader (Phase 3, Plan/04 §3.4 step 5): one quad per LAND tile (1024² world px)
 * drawing its quarter of an RGBA colour tile (2048² world px at 1:4), clipped to land or water.
 *
 *   uPaint   - premultiplied RGBA8 colour paint (editor/core/paint/colourLayer.ts).
 *   uLand    - the land tile under this quad (R8, 1:2). The land / sea edge is computed EXACTLY
 *              like terrain.ts (mask offset / gradient + the same value noise), so the tint stops
 *              on the drawn coastline, not on a rounder version of it.
 *   lookUniforms - the shared theme group (TerrainLook): uOutline + uParams2.x (outline width)
 *              fade the tint out under the land outline, so the outline reads as drawn AFTER the
 *              colour paint (step 6) although the terrain pass drew it earlier.
 *   paintUniforms - uTileOrigin (world px of this quad), uPaintUv (uv offset.xy, scale.zw into
 *              uPaint), uPaintParams (opacity, target 0 all / 1 land / 2 water, -, -).
 *              (`tgt` in the code: `target` is a reserved word in WGSL.)
 *
 * Output is premultiplied (Pixi's blend modes expect it); the layer's blend mode is the
 * container's. GLSL MUST start with `#version 300 es` (CLAUDE.md). WGSL: every textureSample at
 * the top level (uniform control flow), branches via select(). */

export const COLOUR_PAINT_GL_VERTEX = /* glsl */ `#version 300 es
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

export const COLOUR_PAINT_GL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUV;
in vec2 vWorld;
out vec4 finalColor;
uniform sampler2D uPaint;
uniform sampler2D uLand;
uniform vec4 uPaintUv;
uniform vec4 uPaintParams;
uniform vec4 uOutline;
uniform vec4 uParams2;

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

void main() {
  vec4 paint = texture(uPaint, uPaintUv.xy + vUV * uPaintUv.zw);
  float m = texture(uLand, vUV).r;
  float tx = 1.0 / 512.0;
  float gx = texture(uLand, vUV + vec2(tx, 0.0)).r - texture(uLand, vUV - vec2(tx, 0.0)).r;
  float gy = texture(uLand, vUV + vec2(0.0, tx)).r - texture(uLand, vUV - vec2(0.0, tx)).r;
  // terrain.ts's edge, verbatim: a signed distance in world px, + = land.
  float n = vnoise(vWorld / 48.0) * 0.6 + vnoise(vWorld / 13.0) * 0.4;
  float noiseOff = (n - 0.5) * 56.0;
  float g = max(length(vec2(gx, gy)) * 0.25, 0.0001);
  float dWorld = (m - 0.5) / g + noiseOff;
  float pxWorld = max(fwidth(vWorld.x), 0.0001);
  float land = smoothstep(-0.7 * pxWorld, 0.7 * pxWorld, dWorld);
  float halfW = max(uParams2.x * 0.5, pxWorld * 0.75);
  float edge = (1.0 - smoothstep(halfW, halfW + pxWorld, abs(dWorld))) * step(0.001, uParams2.x) * uOutline.a;
  float tgt = uPaintParams.y;
  float clip = tgt < 0.5 ? 1.0 : (tgt < 1.5 ? land : 1.0 - land) * (1.0 - edge);
  finalColor = paint * (clip * uPaintParams.x);
}
`;

export const COLOUR_PAINT_WGSL = /* wgsl */ `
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
struct PaintUniforms {
  uTileOrigin: vec2<f32>,
  uPaintUv: vec4<f32>,
  uPaintParams: vec4<f32>,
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
}

@group(0) @binding(0) var<uniform> globalUniforms: GlobalUniforms;
@group(1) @binding(0) var<uniform> localUniforms: LocalUniforms;
@group(2) @binding(0) var uPaint: texture_2d<f32>;
@group(2) @binding(1) var uPaintSampler: sampler;
@group(2) @binding(2) var uLand: texture_2d<f32>;
@group(2) @binding(3) var uLandSampler: sampler;
@group(2) @binding(4) var<uniform> paintUniforms: PaintUniforms;
@group(2) @binding(5) var<uniform> lookUniforms: LookUniforms;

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
  out.vWorld = paintUniforms.uTileOrigin + aPosition;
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

@fragment
fn mainFrag(@location(0) vUV: vec2<f32>, @location(1) vWorld: vec2<f32>) -> @location(0) vec4<f32> {
  let P = paintUniforms;
  let L = lookUniforms;
  let paint = textureSample(uPaint, uPaintSampler, P.uPaintUv.xy + vUV * P.uPaintUv.zw);
  let m = textureSample(uLand, uLandSampler, vUV).r;
  let tx = 1.0 / 512.0;
  let gx = textureSample(uLand, uLandSampler, vUV + vec2<f32>(tx, 0.0)).r - textureSample(uLand, uLandSampler, vUV - vec2<f32>(tx, 0.0)).r;
  let gy = textureSample(uLand, uLandSampler, vUV + vec2<f32>(0.0, tx)).r - textureSample(uLand, uLandSampler, vUV - vec2<f32>(0.0, tx)).r;
  let pxWorld = max(fwidth(vWorld.x), 0.0001);
  let n = vnoise(vWorld / 48.0) * 0.6 + vnoise(vWorld / 13.0) * 0.4;
  let noiseOff = (n - 0.5) * 56.0;
  let g = max(length(vec2<f32>(gx, gy)) * 0.25, 0.0001);
  let dWorld = (m - 0.5) / g + noiseOff;
  let land = smoothstep(-0.7 * pxWorld, 0.7 * pxWorld, dWorld);
  let halfW = max(L.uParams2.x * 0.5, pxWorld * 0.75);
  let edge = (1.0 - smoothstep(halfW, halfW + pxWorld, abs(dWorld))) * step(0.001, L.uParams2.x) * L.uOutline.a;
  let tgt = P.uPaintParams.y;
  let side = select(1.0 - land, land, tgt < 1.5);
  let clip = select(side * (1.0 - edge), 1.0, tgt < 0.5);
  return paint * (clip * P.uPaintParams.x);
}
`;
