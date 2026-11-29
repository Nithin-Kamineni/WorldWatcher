/** The `path stroke` shader (Phase 5, Plan/04 §3.4 render order 8; Wonderdraft's path strips):
 * a chunk of paths merged into one mesh (core/vector/pathBatch.ts), one strip texture tiled along
 * the curve.
 *
 *   aPosition  world px
 *   aUV        u = pattern repeats along the path (the sampler repeats in u), v = 0..1 across
 *   aColor     straight rgb tint + opacity, per path
 *   uTexture   the style's strip (WD path_*.png, a generated textured style, or the flat
 *              fallback), premultiplied by Pixi on upload, mipmapped
 *
 * Output = strip x tint (multiply; white keeps the strip's colours) x opacity x the layer's alpha,
 * premultiplied. The edge is antialiased ACROSS the stroke with fwidth(v): the outermost screen
 * pixel fades out, so a 3 px ink line has no stair-steps along a gentle curve, and a stroke
 * thinner than a pixel fades instead of flickering.
 *
 * GLSL MUST start with `#version 300 es` (CLAUDE.md: otherwise fwidth fails and nothing draws on
 * WebGL). Change one language, change the other. */

export const PATH_GL_VERTEX = /* glsl */ `#version 300 es
in vec2 aPosition;
in vec2 aUV;
in vec4 aColor;
out vec2 vUV;
out vec4 vColor;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vUV = aUV;
  vColor = aColor;
}
`;

export const PATH_GL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUV;
in vec4 vColor;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform vec4 uColor;
uniform vec4 uWorldColorAlpha;
void main() {
  vec4 t = texture(uTexture, vUV);
  float fw = max(fwidth(vUV.y), 1e-5);
  float edge = clamp(min(vUV.y, 1.0 - vUV.y) / fw, 0.0, 1.0);
  finalColor = vec4(t.rgb * vColor.rgb, t.a) * (vColor.a * edge * uColor.a * uWorldColorAlpha.a);
}
`;

export const PATH_WGSL = /* wgsl */ `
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
@group(2) @binding(0) var uTexture: texture_2d<f32>;
@group(2) @binding(1) var uSampler: sampler;

struct VOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vUV: vec2<f32>,
  @location(1) vColor: vec4<f32>,
}

@vertex
fn mainVert(@location(0) aPosition: vec2<f32>, @location(1) aUV: vec2<f32>, @location(2) aColor: vec4<f32>) -> VOut {
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  var out: VOut;
  out.position = vec4<f32>((mvp * vec3<f32>(aPosition, 1.0)).xy, 0.0, 1.0);
  out.vUV = aUV;
  out.vColor = aColor;
  return out;
}

@fragment
fn mainFrag(@location(0) vUV: vec2<f32>, @location(1) vColor: vec4<f32>) -> @location(0) vec4<f32> {
  let t = textureSample(uTexture, uSampler, vUV);
  let fw = max(fwidth(vUV.y), 1e-5);
  let edge = clamp(min(vUV.y, 1.0 - vUV.y) / fw, 0.0, 1.0);
  return vec4<f32>(t.rgb * vColor.rgb, t.a) * (vColor.a * edge * localUniforms.uColor.a * globalUniforms.uWorldColorAlpha.a);
}
`;
