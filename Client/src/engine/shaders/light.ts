/** Lighting shaders (Phase 7), shared by the map editor's preview (editor/render/LightRenderer.ts)
 * and the play map (map/render/lights.ts).
 *
 * 1. LIGHT - one mesh per light: a triangle fan over the light's visibility polygon (walls already
 *    cut it, editor/core/battle/lightMath.ts), drawn with ADDITIVE blending into a light map render
 *    texture. `falloff()` is lightMath.ts `lightFalloff` - keep them in step.
 *      lightUniforms: uCentre (cx, cy, bright px, dim px), uColour (r, g, b, gain = intensity x flicker)
 *
 * 2. COMPOSITE - one quad over the map, UV 0..1 = the whole canvas:
 *      mode 0 "night" (MULTIPLY blend): ambient darkness where the mask allows, lights cut through:
 *        factor = M + L (1 - M),  M = mix(1, uAmbient.rgb, 1 - mask)
 *      mode 1 "glow" (SCREEN blend): no night - lights only brighten a little (L x uParams.y).
 *      compUniforms: uAmbient (multiply rgb of full darkness, -), uParams (mode, glow gain, mask uv
 *      scale x, y). The mask (R8) marks where the night is REMOVED; bind a 1x1 black one for none.
 *    Both modes dither by 1/255 so the gradients never band.
 *
 * Positions are world (image / stage) px in the mesh's own space; the vertex stage is Pixi's mesh
 * pipeline. GLSL must start with `#version 300 es` (see terrain.ts). */

const FALLOFF_GLSL = /* glsl */ `
float falloff(float d, float bright, float dimR) {
  float dimv = max(dimR, bright);
  if (dimv <= 0.0) return 0.0;
  float soft = max(dimv * 0.06, 2.0);
  float inner = bright > 0.0 ? 1.0 - smoothstep(bright - soft, bright + soft, d) : 0.0;
  float outer = 1.0 - smoothstep(dimv - 2.0 * soft, dimv, d);
  float r = d / dimv;
  return (0.5 + 0.5 * inner) * outer * (1.0 - 0.25 * r * r);
}
`;

const FALLOFF_WGSL = /* wgsl */ `
fn falloff(d: f32, bright: f32, dimR: f32) -> f32 {
  let dimv = max(dimR, bright);
  if (dimv <= 0.0) { return 0.0; }
  let soft = max(dimv * 0.06, 2.0);
  var inner = 0.0;
  if (bright > 0.0) { inner = 1.0 - smoothstep(bright - soft, bright + soft, d); }
  let outer = 1.0 - smoothstep(dimv - 2.0 * soft, dimv, d);
  let r = d / dimv;
  return (0.5 + 0.5 * inner) * outer * (1.0 - 0.25 * r * r);
}
`;

const MESH_GLOBALS_WGSL = /* wgsl */ `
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
@group(0) @binding(0) var<uniform> globalUniforms: GlobalUniforms;
@group(1) @binding(0) var<uniform> localUniforms: LocalUniforms;
`;

// ------------------------------------------------------------------------------ light

export const LIGHT_GL_VERTEX = /* glsl */ `#version 300 es
in vec2 aPosition;
out vec2 vWorld;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vWorld = aPosition;
}
`;

export const LIGHT_GL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vWorld;
out vec4 finalColor;
uniform vec4 uCentre;
uniform vec4 uColour;
${FALLOFF_GLSL}
void main() {
  float f = falloff(distance(vWorld, uCentre.xy), uCentre.z, uCentre.w) * uColour.a;
  // A quarter white: a torch warms the floor without dyeing it orange.
  finalColor = vec4(mix(uColour.rgb, vec3(1.0), 0.25) * f, f);
}
`;

export const LIGHT_WGSL = /* wgsl */ `
${MESH_GLOBALS_WGSL}
struct LightUniforms {
  uCentre: vec4<f32>,
  uColour: vec4<f32>,
}
@group(2) @binding(0) var<uniform> lightUniforms: LightUniforms;

struct VOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vWorld: vec2<f32>,
}

@vertex
fn mainVert(@location(0) aPosition: vec2<f32>) -> VOut {
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  var out: VOut;
  out.position = vec4<f32>((mvp * vec3<f32>(aPosition, 1.0)).xy, 0.0, 1.0);
  out.vWorld = aPosition;
  return out;
}
${FALLOFF_WGSL}
@fragment
fn mainFrag(@location(0) vWorld: vec2<f32>) -> @location(0) vec4<f32> {
  let L = lightUniforms;
  let f = falloff(distance(vWorld, L.uCentre.xy), L.uCentre.z, L.uCentre.w) * L.uColour.a;
  return vec4<f32>(mix(L.uColour.rgb, vec3<f32>(1.0), 0.25) * f, f);
}
`;

// ------------------------------------------------------------------------------ composite

export const COMPOSITE_GL_VERTEX = /* glsl */ `#version 300 es
in vec2 aPosition;
in vec2 aUV;
out vec2 vUV;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vUV = aUV;
}
`;

export const COMPOSITE_GL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 finalColor;
uniform sampler2D uLight;
uniform sampler2D uMask;
uniform vec4 uAmbient;
uniform vec4 uParams;
float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
// 5 taps (centre + diagonals at one texel): soft shadow edges, no stair-steps from the light map.
vec3 lightAt(vec2 uv) {
  vec2 px = 1.0 / vec2(textureSize(uLight, 0));
  return (texture(uLight, uv).rgb * 2.0 + texture(uLight, uv + vec2(px.x, px.y)).rgb + texture(uLight, uv + vec2(-px.x, px.y)).rgb
    + texture(uLight, uv + vec2(px.x, -px.y)).rgb + texture(uLight, uv - px).rgb) / 6.0;
}
void main() {
  vec3 L = lightAt(vUV);
  float dither = (hash(gl_FragCoord.xy) - 0.5) / 255.0;
  if (uParams.x > 0.5) {
    vec3 g = clamp(L * uParams.y + dither, 0.0, 1.0);
    finalColor = vec4(g, max(g.r, max(g.g, g.b)));
    return;
  }
  float keep = 1.0 - texture(uMask, vUV * uParams.zw).r;
  vec3 M = mix(vec3(1.0), uAmbient.rgb, keep);
  vec3 lit = M + L * (vec3(1.0) - M);
  finalColor = vec4(clamp(lit + dither, 0.0, 1.0), 1.0);
}
`;

export const COMPOSITE_WGSL = /* wgsl */ `
${MESH_GLOBALS_WGSL}
struct CompUniforms {
  uAmbient: vec4<f32>,
  uParams: vec4<f32>,
}
@group(2) @binding(0) var uLight: texture_2d<f32>;
@group(2) @binding(1) var uLightSampler: sampler;
@group(2) @binding(2) var uMask: texture_2d<f32>;
@group(2) @binding(3) var uMaskSampler: sampler;
@group(2) @binding(4) var<uniform> compUniforms: CompUniforms;

struct VOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vUV: vec2<f32>,
}

@vertex
fn mainVert(@location(0) aPosition: vec2<f32>, @location(1) aUV: vec2<f32>) -> VOut {
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  var out: VOut;
  out.position = vec4<f32>((mvp * vec3<f32>(aPosition, 1.0)).xy, 0.0, 1.0);
  out.vUV = aUV;
  return out;
}

fn hash(q: vec2<f32>) -> f32 {
  var p = fract(q * vec2<f32>(123.34, 456.21));
  p = p + dot(p, p + 45.32);
  return fract(p.x * p.y);
}

@fragment
fn mainFrag(@builtin(position) frag: vec4<f32>, @location(0) vUV: vec2<f32>) -> @location(0) vec4<f32> {
  let C = compUniforms;
  let px = 1.0 / vec2<f32>(textureDimensions(uLight));
  let L = (textureSample(uLight, uLightSampler, vUV).rgb * 2.0 + textureSample(uLight, uLightSampler, vUV + px).rgb
    + textureSample(uLight, uLightSampler, vUV + vec2<f32>(-px.x, px.y)).rgb + textureSample(uLight, uLightSampler, vUV + vec2<f32>(px.x, -px.y)).rgb
    + textureSample(uLight, uLightSampler, vUV - px).rgb) / 6.0;
  let keep = 1.0 - textureSample(uMask, uMaskSampler, vUV * C.uParams.zw).r;
  let dither = (hash(frag.xy) - 0.5) / 255.0;
  if (C.uParams.x > 0.5) {
    let g = clamp(L * C.uParams.y + vec3<f32>(dither), vec3<f32>(0.0), vec3<f32>(1.0));
    return vec4<f32>(g, max(g.r, max(g.g, g.b)));
  }
  let M = mix(vec3<f32>(1.0), C.uAmbient.rgb, keep);
  let lit = M + L * (vec3<f32>(1.0) - M);
  return vec4<f32>(clamp(lit + vec3<f32>(dither), vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
`;
