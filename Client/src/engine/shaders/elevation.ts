/** The `elevation` shader (AU5, 2026-11-30): hill shading, a height tint and contour lines from
 * the map-wide elevation layer, one quad per elevation tile, drawn over the land and the paint
 * layers (under freshwater, so rivers sit on the shading). WebGL2 (GLSL ES 3) and WebGPU (WGSL)
 * from the same inputs - change one, change the other.
 *
 *   uElev  - this tile's heights (R8 at the land's scale, 0 = sea level .. 1 = highest).
 *   uLand  - the SAME tile of the land mask: coastEdge.ts `coastDistance` / `coastClip`, so the
 *            relief stops exactly on the drawn coast and fades under the land outline.
 *   lookUniforms - TerrainLook's shared group (uParams2: outline width, globe wrap; uOutline.a).
 *   elevLook (shared, ElevationRenderer):
 *     uElevContour RGBA  - contour ink; a = opacity (0 = contours off)
 *     uElevParams        - (interval in height levels of 255, index every N (0 none), hillshade, tint)
 *     uElevParams2       - (layer opacity, world px per elevation texel, vertical scale world px, -)
 *   tileUniforms (per tile): uTileOrigin.
 *
 * Contours are iso-lines of h x 255 / interval, anti-aliased in SCREEN px through fwidth, never
 * drawn at sea level (that is the coast), and faded out when they would crowd closer than ~2
 * screen px apart (zoomed far out). Output is premultiplied alpha.
 *
 * GLSL MUST start with `#version 300 es` (CLAUDE.md). WGSL: every textureSample / fwidth at the
 * top level (uniform control flow); no branches. */
import { COAST_EDGE_GLSL, COAST_EDGE_WGSL, LOOK_UNIFORMS_WGSL } from './coastEdge';

export const ELEV_GL_VERTEX = /* glsl */ `#version 300 es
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

export const ELEV_GL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUV;
in vec2 vWorld;
out vec4 finalColor;
uniform sampler2D uElev;
uniform sampler2D uLand;
uniform vec4 uOutline;
uniform vec4 uParams2;
uniform vec4 uElevContour;
uniform vec4 uElevParams;
uniform vec4 uElevParams2;

${COAST_EDGE_GLSL}
void main() {
  // Sobel over +-1.5 texels (bilinear taps): 8-bit heights differenced over one texel turned every
  // height step into a visible stripe; the wider, averaged slope is smooth.
  float tx = 1.5 / 512.0;
  float h = texture(uElev, vUV).r;
  float a00 = texture(uElev, vUV + vec2(-tx, -tx)).r;
  float a10 = texture(uElev, vUV + vec2(0.0, -tx)).r;
  float a20 = texture(uElev, vUV + vec2(tx, -tx)).r;
  float a01 = texture(uElev, vUV + vec2(-tx, 0.0)).r;
  float a21 = texture(uElev, vUV + vec2(tx, 0.0)).r;
  float a02 = texture(uElev, vUV + vec2(-tx, tx)).r;
  float a12 = texture(uElev, vUV + vec2(0.0, tx)).r;
  float a22 = texture(uElev, vUV + vec2(tx, tx)).r;
  // Normalised to a central difference over 2 x 1.5 texels.
  float hx = ((a20 + 2.0 * a21 + a22) - (a00 + 2.0 * a01 + a02)) * 0.25;
  float hy = ((a02 + 2.0 * a12 + a22) - (a00 + 2.0 * a10 + a20)) * 0.25;
  float pxWorld = max(fwidth(vWorld.x), 0.0001);
  float dWorld = coastDistance(uLand, vUV, vWorld, uParams2.w);
  float land = coastClip(dWorld, pxWorld, 1.0, uParams2.x, uOutline.a);

  // Hill shading: light from the north-west, 0 on flat ground.
  float k = uElevParams2.z / (3.0 * max(uElevParams2.y, 0.0001));
  vec3 n = normalize(vec3(-hx * k, -hy * k, 1.0));
  vec3 L = normalize(vec3(-1.0, -1.0, 1.2));
  float s = dot(n, L) - L.z;
  float dark = clamp(-s * 1.2, 0.0, 0.85) * uElevParams.z;
  float light = clamp(s * 1.2, 0.0, 1.0) * uElevParams.z * 0.45;

  // Height tint: lowland green -> upland tan -> snow.
  vec3 tc = mix(mix(vec3(0.47, 0.58, 0.36), vec3(0.74, 0.63, 0.43), smoothstep(0.05, 0.5, h)), vec3(0.95, 0.94, 0.91), smoothstep(0.62, 0.9, h));
  float ta = uElevParams.w * smoothstep(0.0, 0.03, h) * 0.6;

  // Contours.
  float v = h * 255.0 / max(uElevParams.x, 1.0);
  float fw = max(fwidth(v), 0.0001);
  float lvl = floor(v + 0.5);
  float px = abs(v - lvl) / fw;
  float every = max(uElevParams.y, 1.0);
  float isIndex = step(0.5, uElevParams.y) * (1.0 - step(0.5, lvl - every * floor(lvl / every)));
  float w = mix(0.6, 1.2, isIndex);
  float line = (1.0 - smoothstep(w - 0.6, w + 0.6, px)) * step(0.5, lvl) * (1.0 - smoothstep(0.3, 0.55, fw));
  float ca = line * uElevContour.a * mix(0.8, 1.0, isIndex);

  vec4 col = vec4(tc * ta, ta);
  col = vec4(col.rgb * (1.0 - dark), dark + col.a * (1.0 - dark));
  col = col * (1.0 - light) + vec4(vec3(light), light);
  col = col * (1.0 - ca) + vec4(uElevContour.rgb * ca, ca);
  finalColor = col * (land * uElevParams2.x);
}
`;

export const ELEV_WGSL = /* wgsl */ `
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
struct ElevLook {
  uElevContour: vec4<f32>,
  uElevParams: vec4<f32>,
  uElevParams2: vec4<f32>,
}
${LOOK_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> globalUniforms: GlobalUniforms;
@group(1) @binding(0) var<uniform> localUniforms: LocalUniforms;
@group(2) @binding(0) var uElev: texture_2d<f32>;
@group(2) @binding(1) var uElevSampler: sampler;
@group(2) @binding(2) var uLand: texture_2d<f32>;
@group(2) @binding(3) var uLandSampler: sampler;
@group(2) @binding(4) var<uniform> tileUniforms: TileUniforms;
@group(2) @binding(5) var<uniform> lookUniforms: LookUniforms;
@group(2) @binding(6) var<uniform> elevLook: ElevLook;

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

${COAST_EDGE_WGSL}
@fragment
fn mainFrag(@location(0) vUV: vec2<f32>, @location(1) vWorld: vec2<f32>) -> @location(0) vec4<f32> {
  let Lk = lookUniforms;
  let E = elevLook;
  let tx = 1.5 / 512.0;
  let h = textureSample(uElev, uElevSampler, vUV).r;
  let a00 = textureSample(uElev, uElevSampler, vUV + vec2<f32>(-tx, -tx)).r;
  let a10 = textureSample(uElev, uElevSampler, vUV + vec2<f32>(0.0, -tx)).r;
  let a20 = textureSample(uElev, uElevSampler, vUV + vec2<f32>(tx, -tx)).r;
  let a01 = textureSample(uElev, uElevSampler, vUV + vec2<f32>(-tx, 0.0)).r;
  let a21 = textureSample(uElev, uElevSampler, vUV + vec2<f32>(tx, 0.0)).r;
  let a02 = textureSample(uElev, uElevSampler, vUV + vec2<f32>(-tx, tx)).r;
  let a12 = textureSample(uElev, uElevSampler, vUV + vec2<f32>(0.0, tx)).r;
  let a22 = textureSample(uElev, uElevSampler, vUV + vec2<f32>(tx, tx)).r;
  let hx = ((a20 + 2.0 * a21 + a22) - (a00 + 2.0 * a01 + a02)) * 0.25;
  let hy = ((a02 + 2.0 * a12 + a22) - (a00 + 2.0 * a10 + a20)) * 0.25;
  let pxWorld = max(fwidth(vWorld.x), 0.0001);
  let v = h * 255.0 / max(E.uElevParams.x, 1.0);
  let fw = max(fwidth(v), 0.0001);
  let dWorld = coastDistance(uLand, uLandSampler, vUV, vWorld, Lk.uParams2.w);
  let land = coastClip(dWorld, pxWorld, 1.0, Lk.uParams2.x, Lk.uOutline.a);

  let k = E.uElevParams2.z / (3.0 * max(E.uElevParams2.y, 0.0001));
  let n = normalize(vec3<f32>(-hx * k, -hy * k, 1.0));
  let L = normalize(vec3<f32>(-1.0, -1.0, 1.2));
  let s = dot(n, L) - L.z;
  let dark = clamp(-s * 1.2, 0.0, 0.85) * E.uElevParams.z;
  let light = clamp(s * 1.2, 0.0, 1.0) * E.uElevParams.z * 0.45;

  let tc = mix(mix(vec3<f32>(0.47, 0.58, 0.36), vec3<f32>(0.74, 0.63, 0.43), smoothstep(0.05, 0.5, h)), vec3<f32>(0.95, 0.94, 0.91), smoothstep(0.62, 0.9, h));
  let ta = E.uElevParams.w * smoothstep(0.0, 0.03, h) * 0.6;

  let lvl = floor(v + 0.5);
  let px = abs(v - lvl) / fw;
  let every = max(E.uElevParams.y, 1.0);
  let isIndex = step(0.5, E.uElevParams.y) * (1.0 - step(0.5, lvl - every * floor(lvl / every)));
  let w = mix(0.6, 1.2, isIndex);
  let line = (1.0 - smoothstep(w - 0.6, w + 0.6, px)) * step(0.5, lvl) * (1.0 - smoothstep(0.3, 0.55, fw));
  let ca = line * E.uElevContour.a * mix(0.8, 1.0, isIndex);

  var col = vec4<f32>(tc * ta, ta);
  col = vec4<f32>(col.rgb * (1.0 - dark), dark + col.a * (1.0 - dark));
  col = col * (1.0 - light) + vec4<f32>(vec3<f32>(light), light);
  col = col * (1.0 - ca) + vec4<f32>(E.uElevContour.rgb * ca, ca);
  return col * (land * E.uElevParams2.x);
}
`;

/** Vertical scale: how many world px of "rise" a full-height (255) peak stands for, for shading. */
export const ELEV_VERTICAL_PX = 260;
