/** The Phase 0 terrain/coast shader: one quad per 1024² world tile, drawn on WebGPU (WGSL) and
 * WebGL2 (GLSL ES 3) from the same inputs.
 *
 *   uLand  - this tile's 1:2 land mask (R8). Threshold + value noise -> a crisp, organic edge
 *            at any zoom (Plan/04 §4.1: "shader threshold + noise gives an SDF-style edge").
 *   uPaint - this tile's second mask layer (R8), tinting the ground: the "2 texture layers" the
 *            brush budget is written against.
 *   uField - the whole map's signed distance field, sampled in world space so ripple rings and
 *            glow cross tile seams cleanly. Read it ONLY through `fieldDistance()`, which returns
 *            signed WORLD PX (+ = sea, ±256 at most) whatever the texture's encoding:
 *   uFieldDecode - (scale, offset): distance = texel.r * scale + offset. FIELD_DECODE_* below.
 *            GPU jump flooding (engine/GpuDistanceField.ts) writes r16float world px -> (1, 0);
 *            the CPU worker fallback writes R8 unorm, 128 = coast (engine/distanceField.ts).
 *   uQuality - 1 normally; 0 drops the ring/glow passes (Memory Governor step 2).
 *
 * Both sources must stay in step: change one, change the other.
 *
 * The GLSL MUST start with `#version 300 es`. Without it Pixi compiles the source as GLSL ES 1.0
 * (it only emits the ES 3 header when the source already has one), where `fwidth` does not
 * exist - the program fails to link and every terrain tile silently draws nothing. That shipped
 * once in the spike and is now caught by the perf suite's "terrain draws" test. */

/** `uFieldDecode` for the GPU field: r16float already holds signed world px. */
export const FIELD_DECODE_FLOAT: readonly [number, number] = [1, 0];
/** `uFieldDecode` for the CPU worker's R8 field: (byte - 128) * 256 / 127, with byte = r * 255. */
export const FIELD_DECODE_R8: readonly [number, number] = [(255 * 256) / 127, (-128 * 256) / 127];

export const COAST_GL_VERTEX = /* glsl */ `#version 300 es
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

export const COAST_GL_FRAGMENT = /* glsl */ `#version 300 es
in vec2 vUV;
in vec2 vWorld;
out vec4 finalColor;
uniform sampler2D uLand;
uniform sampler2D uPaint;
uniform sampler2D uField;
uniform vec2 uWorldSize;
uniform vec2 uFieldDecode;
uniform float uQuality;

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

void main() {
  float m = texture(uLand, vUV).r;
  float p = texture(uPaint, vUV).r;
  float sd = fieldDistance(vWorld);
  float n = vnoise(vWorld / 48.0) * 0.6 + vnoise(vWorld / 13.0) * 0.4;
  // The coast as a SIGNED DISTANCE IN WORLD PX (+ = land): the mask's offset from its 0.5
  // threshold divided by its gradient per world px (central difference over neighbouring texels,
  // 1 texel = 2 world px), plus noise of +-28 world px. Working in world px is what keeps the
  // edge crisp and the wobble the same size for a soft 1400 px brush and a hard 64 px one, with
  // no noise at all in flat interiors. Anti-aliasing and the outline are sized in screen px.
  float tx = 1.0 / 512.0;
  float gx = texture(uLand, vUV + vec2(tx, 0.0)).r - texture(uLand, vUV - vec2(tx, 0.0)).r;
  float gy = texture(uLand, vUV + vec2(0.0, tx)).r - texture(uLand, vUV - vec2(0.0, tx)).r;
  float g = max(length(vec2(gx, gy)) * 0.25, 0.0001);
  float dWorld = (m - 0.5) / g + (n - 0.5) * 56.0;
  float pxWorld = max(fwidth(vWorld.x), 0.0001);
  float land = smoothstep(-0.7 * pxWorld, 0.7 * pxWorld, dWorld);

  float sea = max(sd, 0.0);
  vec3 water = mix(vec3(0.62, 0.76, 0.80), vec3(0.45, 0.60, 0.69), smoothstep(0.0, 220.0, sea));
  float rv = sea / 22.0;
  float rw = fwidth(rv);
  float ring = (1.0 - smoothstep(0.0, clamp(rw * 1.5, 0.02, 0.5), abs(fract(rv) - 0.5) - 0.06));
  ring *= (1.0 - smoothstep(20.0, 120.0, sea)) * (1.0 - smoothstep(0.3, 0.6, rw)) * uQuality;
  water = mix(water, vec3(0.30, 0.44, 0.52), ring * 0.55);
  water = mix(water, vec3(0.86, 0.93, 0.90), (1.0 - smoothstep(0.0, 18.0, sea)) * 0.5 * uQuality);

  vec3 ground = mix(vec3(0.87, 0.81, 0.67), vec3(0.80, 0.74, 0.58), n);
  ground = mix(ground, vec3(0.47, 0.60, 0.37), smoothstep(0.35, 0.65, p + (n - 0.5) * 0.2));
  float halfW = max(2.5, pxWorld * 0.75);
  float edgeBand = 1.0 - smoothstep(halfW, halfW + pxWorld, abs(dWorld));
  vec3 col = mix(water, ground, land);
  col = mix(col, vec3(0.20, 0.18, 0.15), edgeBand * 0.85);
  finalColor = vec4(col, 1.0);
}
`;

export const COAST_WGSL = /* wgsl */ `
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

@group(0) @binding(0) var<uniform> globalUniforms: GlobalUniforms;
@group(1) @binding(0) var<uniform> localUniforms: LocalUniforms;
@group(2) @binding(0) var uLand: texture_2d<f32>;
@group(2) @binding(1) var uLandSampler: sampler;
@group(2) @binding(2) var uPaint: texture_2d<f32>;
@group(2) @binding(3) var uPaintSampler: sampler;
@group(2) @binding(4) var uField: texture_2d<f32>;
@group(2) @binding(5) var uFieldSampler: sampler;
@group(2) @binding(6) var<uniform> coastUniforms: CoastUniforms;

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

// Signed distance to the coast in world px (+ = sea), from any field encoding.
fn fieldDistance(world: vec2<f32>) -> f32 {
  return textureSample(uField, uFieldSampler, world / coastUniforms.uWorldSize).r * coastUniforms.uFieldDecode.x + coastUniforms.uFieldDecode.y;
}

@fragment
fn mainFrag(@location(0) vUV: vec2<f32>, @location(1) vWorld: vec2<f32>) -> @location(0) vec4<f32> {
  let m = textureSample(uLand, uLandSampler, vUV).r;
  let p = textureSample(uPaint, uPaintSampler, vUV).r;
  let sd = fieldDistance(vWorld);
  let n = vnoise(vWorld / 48.0) * 0.6 + vnoise(vWorld / 13.0) * 0.4;
  let tx = 1.0 / 512.0;
  let gx = textureSample(uLand, uLandSampler, vUV + vec2<f32>(tx, 0.0)).r - textureSample(uLand, uLandSampler, vUV - vec2<f32>(tx, 0.0)).r;
  let gy = textureSample(uLand, uLandSampler, vUV + vec2<f32>(0.0, tx)).r - textureSample(uLand, uLandSampler, vUV - vec2<f32>(0.0, tx)).r;
  let g = max(length(vec2<f32>(gx, gy)) * 0.25, 0.0001);
  let dWorld = (m - 0.5) / g + (n - 0.5) * 56.0;
  let pxWorld = max(fwidth(vWorld.x), 0.0001);
  let land = smoothstep(-0.7 * pxWorld, 0.7 * pxWorld, dWorld);

  let sea = max(sd, 0.0);
  var water = mix(vec3<f32>(0.62, 0.76, 0.80), vec3<f32>(0.45, 0.60, 0.69), smoothstep(0.0, 220.0, sea));
  let rv = sea / 22.0;
  let rw = fwidth(rv);
  var ring = 1.0 - smoothstep(0.0, clamp(rw * 1.5, 0.02, 0.5), abs(fract(rv) - 0.5) - 0.06);
  ring = ring * (1.0 - smoothstep(20.0, 120.0, sea)) * (1.0 - smoothstep(0.3, 0.6, rw)) * coastUniforms.uQuality;
  water = mix(water, vec3<f32>(0.30, 0.44, 0.52), ring * 0.55);
  water = mix(water, vec3<f32>(0.86, 0.93, 0.90), (1.0 - smoothstep(0.0, 18.0, sea)) * 0.5 * coastUniforms.uQuality);

  var ground = mix(vec3<f32>(0.87, 0.81, 0.67), vec3<f32>(0.80, 0.74, 0.58), n);
  ground = mix(ground, vec3<f32>(0.47, 0.60, 0.37), smoothstep(0.35, 0.65, p + (n - 0.5) * 0.2));
  let halfW = max(2.5, pxWorld * 0.75);
  let edgeBand = 1.0 - smoothstep(halfW, halfW + pxWorld, abs(dWorld));
  var col = mix(water, ground, land);
  col = mix(col, vec3<f32>(0.20, 0.18, 0.15), edgeBand * 0.85);
  return vec4<f32>(col, 1.0);
}
`;
