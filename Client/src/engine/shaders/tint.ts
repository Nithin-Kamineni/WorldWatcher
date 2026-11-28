/** Paint-layer shader: one quad per painted 1024² tile, coloured by the layer's colour where its
 * mask says so. Premultiplied output (Pixi's 'normal' blend expects it). Phase 1's colour and
 * texture-paint layers both draw with this; Phase 3 replaces texture paint with the splat shader.
 * GLSL must start with `#version 300 es` - see coast.ts for why. */

export const TINT_GL_VERTEX = /* glsl */ `#version 300 es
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

export const TINT_GL_FRAGMENT = /* glsl */ `#version 300 es
in vec2 vUV;
in vec2 vWorld;
out vec4 finalColor;
uniform sampler2D uMask;
uniform vec4 uTint;
float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
void main() {
  float m = texture(uMask, vUV).r;
  // A little grain so a flat tint reads as paint, not a vector fill.
  float grain = 0.92 + 0.08 * hash(floor(vWorld / 3.0));
  float a = m * uTint.a;
  finalColor = vec4(uTint.rgb * grain * a, a);
}
`;

export const TINT_WGSL = /* wgsl */ `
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
struct TintUniforms {
  uTint: vec4<f32>,
  uTileOrigin: vec2<f32>,
}
@group(0) @binding(0) var<uniform> globalUniforms: GlobalUniforms;
@group(1) @binding(0) var<uniform> localUniforms: LocalUniforms;
@group(2) @binding(0) var uMask: texture_2d<f32>;
@group(2) @binding(1) var uMaskSampler: sampler;
@group(2) @binding(2) var<uniform> tintUniforms: TintUniforms;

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
  out.vWorld = tintUniforms.uTileOrigin + aPosition;
  return out;
}

fn hash(q: vec2<f32>) -> f32 {
  var p = fract(q * vec2<f32>(123.34, 456.21));
  p = p + dot(p, p + 45.32);
  return fract(p.x * p.y);
}

@fragment
fn mainFrag(@location(0) vUV: vec2<f32>, @location(1) vWorld: vec2<f32>) -> @location(0) vec4<f32> {
  let m = textureSample(uMask, uMaskSampler, vUV).r;
  let grain = 0.92 + 0.08 * hash(floor(vWorld / 3.0));
  let a = m * tintUniforms.uTint.a;
  return vec4<f32>(tintUniforms.uTint.rgb * grain * a, a);
}
`;

/** "#rrggbb" -> [r, g, b] in 0..1. Unparseable colours come back mid-grey rather than throwing. */
export function hexToRgb(hex: unknown): [number, number, number] {
  const m = typeof hex === 'string' ? /^#?([0-9a-f]{6})$/i.exec(hex.trim()) : null;
  if (!m) return [0.5, 0.5, 0.5];
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
