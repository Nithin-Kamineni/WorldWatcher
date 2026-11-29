/** Filter-layer passes (Phase 7, editor/render/FilterRenderer.ts): one quad over the canvas per
 * pass, composited with a plain GPU blend state - no Pixi filters, so nothing reads the backdrop,
 * nothing walks bounds, and a chunked export draws exactly what the screen shows. Each filter layer
 * is one or two passes (the night filter is the lighting composite, shaders/light.ts):
 *
 *   mode 0 vignette    MULTIPLY  darken towards the colour at the canvas edges
 *   mode 1 mist        NORMAL    drifting two-octave noise, premultiplied colour
 *   mode 2 underwater  MULTIPLY  teal tint
 *   mode 3 caustics    ADD       slow moving light ripples (underwater's second pass)
 *   mode 4 grade lo    MULTIPLY  highlights towards colour2
 *   mode 5 grade hi    SCREEN    shadows lifted towards colour  -> a two-colour duotone grade
 *
 *   fxUniforms: uColour (rgb, amount = strength x layer opacity), uColour2 (rgb, -),
 *               uParams (mode, time s, canvas w, canvas h), uMaskUv (u, v scale, -, -)
 * The mask (R8) marks where the filter is REMOVED (1 = gone). Every output is dithered by 1/255 so
 * soft gradients never band. Noise is an integer-free fract hash (like grade.ts) - no textures.
 * GLSL must start with `#version 300 es` (see terrain.ts); the WGSL below is the same maths. */

export const FX_GL_VERTEX = /* glsl */ `#version 300 es
in vec2 aPosition;
in vec2 aUV;
out vec2 vUV;
out vec2 vWorld;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vUV = aUV;
  vWorld = aPosition;
}
`;

export const FX_GL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUV;
in vec2 vWorld;
out vec4 finalColor;
uniform sampler2D uMask;
uniform vec4 uColour;
uniform vec4 uColour2;
uniform vec4 uParams;
uniform vec4 uMaskUv;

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
float fbm(vec2 p) {
  return vnoise(p) * 0.55 + vnoise(p * 2.03 + 17.1) * 0.3 + vnoise(p * 4.11 + 3.7) * 0.15;
}

void main() {
  float keep = 1.0 - texture(uMask, vUV * uMaskUv.xy).r;
  float amt = uColour.a * keep;
  float t = uParams.y;
  float mode = uParams.x;
  float dither = (hash(gl_FragCoord.xy) - 0.5) / 255.0;
  vec3 one = vec3(1.0);
  if (mode < 0.5) {
    vec2 d = (vUV - 0.5) * 2.0;
    float v = smoothstep(0.45, 1.45, length(d));
    finalColor = vec4(clamp(mix(one, uColour.rgb, v * amt) + dither, 0.0, 1.0), 1.0);
  } else if (mode < 1.5) {
    vec2 p = vWorld / 420.0;
    float n = fbm(p + vec2(t * 0.045, t * 0.018)) * 0.6 + fbm(p * 1.7 - vec2(t * 0.03, -t * 0.022) + 9.0) * 0.4;
    float dens = smoothstep(0.28, 0.82, n);
    float a = clamp(amt * (0.16 + 0.74 * dens) + dither, 0.0, 1.0);
    finalColor = vec4(uColour.rgb * a, a);
  } else if (mode < 2.5) {
    vec3 tint = min(mix(uColour.rgb, one, 0.3) * 1.15, one);
    finalColor = vec4(clamp(mix(one, tint, amt) + dither, 0.0, 1.0), 1.0);
  } else if (mode < 3.5) {
    vec2 p = vWorld / 240.0;
    float n1 = vnoise(p + vec2(t * 0.16, t * 0.07));
    float n2 = vnoise(p * 1.37 - vec2(t * 0.11, -t * 0.13) + 5.0);
    float c = pow(clamp(1.0 - abs(n1 - n2) * 3.2, 0.0, 1.0), 5.0);
    vec3 col = vec3(0.72, 0.95, 1.0) * c * amt * 0.32;
    finalColor = vec4(max(col + dither, 0.0), 0.0);
  } else if (mode < 4.5) {
    finalColor = vec4(clamp(mix(one, uColour2.rgb, amt) + dither, 0.0, 1.0), 1.0);
  } else {
    vec3 col = clamp(uColour.rgb * amt * 0.8 + dither, 0.0, 1.0);
    finalColor = vec4(col, max(col.r, max(col.g, col.b)));
  }
}
`;

export const FX_WGSL = /* wgsl */ `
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
struct FxUniforms {
  uColour: vec4<f32>,
  uColour2: vec4<f32>,
  uParams: vec4<f32>,
  uMaskUv: vec4<f32>,
}
@group(0) @binding(0) var<uniform> globalUniforms: GlobalUniforms;
@group(1) @binding(0) var<uniform> localUniforms: LocalUniforms;
@group(2) @binding(0) var uMask: texture_2d<f32>;
@group(2) @binding(1) var uMaskSampler: sampler;
@group(2) @binding(2) var<uniform> fxUniforms: FxUniforms;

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
  out.vWorld = aPosition;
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
fn fbm(p: vec2<f32>) -> f32 {
  return vnoise(p) * 0.55 + vnoise(p * 2.03 + 17.1) * 0.3 + vnoise(p * 4.11 + 3.7) * 0.15;
}

@fragment
fn mainFrag(@builtin(position) frag: vec4<f32>, @location(0) vUV: vec2<f32>, @location(1) vWorld: vec2<f32>) -> @location(0) vec4<f32> {
  let F = fxUniforms;
  let keep = 1.0 - textureSample(uMask, uMaskSampler, vUV * F.uMaskUv.xy).r;
  let amt = F.uColour.a * keep;
  let t = F.uParams.y;
  let mode = F.uParams.x;
  let dither = (hash(frag.xy) - 0.5) / 255.0;
  let one = vec3<f32>(1.0);
  let zero = vec3<f32>(0.0);
  if (mode < 0.5) {
    let d = (vUV - 0.5) * 2.0;
    let v = smoothstep(0.45, 1.45, length(d));
    return vec4<f32>(clamp(mix(one, F.uColour.rgb, v * amt) + vec3<f32>(dither), zero, one), 1.0);
  } else if (mode < 1.5) {
    let p = vWorld / 420.0;
    let n = fbm(p + vec2<f32>(t * 0.045, t * 0.018)) * 0.6 + fbm(p * 1.7 - vec2<f32>(t * 0.03, -t * 0.022) + 9.0) * 0.4;
    let dens = smoothstep(0.28, 0.82, n);
    let a = clamp(amt * (0.16 + 0.74 * dens) + dither, 0.0, 1.0);
    return vec4<f32>(F.uColour.rgb * a, a);
  } else if (mode < 2.5) {
    let tint = min(mix(F.uColour.rgb, one, 0.3) * 1.15, one);
    return vec4<f32>(clamp(mix(one, tint, amt) + vec3<f32>(dither), zero, one), 1.0);
  } else if (mode < 3.5) {
    let p = vWorld / 240.0;
    let n1 = vnoise(p + vec2<f32>(t * 0.16, t * 0.07));
    let n2 = vnoise(p * 1.37 - vec2<f32>(t * 0.11, -t * 0.13) + 5.0);
    let c = pow(clamp(1.0 - abs(n1 - n2) * 3.2, 0.0, 1.0), 5.0);
    let col = vec3<f32>(0.72, 0.95, 1.0) * c * amt * 0.32;
    return vec4<f32>(max(col + vec3<f32>(dither), zero), 0.0);
  } else if (mode < 4.5) {
    return vec4<f32>(clamp(mix(one, F.uColour2.rgb, amt) + vec3<f32>(dither), zero, one), 1.0);
  }
  let col = clamp(F.uColour.rgb * amt * 0.8 + vec3<f32>(dither), zero, one);
  return vec4<f32>(col, max(col.r, max(col.g, col.b)));
}
`;

/** The passes (mode + Pixi blend) each filter kind draws, bottom first. Night is not here: it is the
 * lighting composite (shaders/light.ts), so lights can cut through it. */
export const FX_PASSES = {
  vignette: [{ mode: 0, blend: 'multiply' }],
  mist: [{ mode: 1, blend: 'normal' }],
  underwater: [
    { mode: 2, blend: 'multiply' },
    { mode: 3, blend: 'add' },
  ],
  grade: [
    { mode: 4, blend: 'multiply' },
    { mode: 5, blend: 'screen' },
  ],
} as const;

/** Kinds whose look moves with time (the renderer keeps redrawing while one is shown). */
export const ANIMATED_FX = new Set(['mist', 'underwater']);
