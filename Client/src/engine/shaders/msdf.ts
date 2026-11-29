/** The `msdf text` shader (Phase 6, Plan/04 §3.4 render order 12): map labels from the MTSDF font
 * atlases built offline by Database/Maintainance/scripts/build_label_fonts.py (msdf-atlas-gen).
 *
 * One mesh per label chunk (render/LabelRenderer.ts). Every quad is one PASS of one glyph - fill,
 * outline, glow or shadow - and all passes are the same maths on the distance field, so a label's
 * whole look is one draw call and there are NO Pixi filters (a blur filter over 2,000 labels is too
 * slow, and a filtered container needs a fixed filterArea):
 *
 *   aPosition  image (world) px of the quad corner (a shadow pass is offset by the shadow's dx/dy)
 *   aUV        normalised atlas uv
 *   aColor     straight rgb + alpha (the pass's colour x opacity x the label's opacity)
 *   aStyle     x = image px per field unit (distanceRange x size / atlas em)
 *              y = threshold, image px: how far OUTSIDE the glyph edge this pass reaches
 *                  (0 fill, outline width, outline + glow / 2, ...)
 *              z = softness, image px (0 = crisp, antialiased over one screen px)
 *              w = flags: +1 read the TRUE distance (atlas alpha) instead of median(rgb) - glow and
 *                  shadow, which reach further than MSDF's corner-accurate band;
 *                  + 2 x the atlas slot (0..7: uFont0..uFont7 - a mesh binds up to eight font
 *                  atlases, the fallback font's among them when a glyph needs it)
 *
 * The atlases have no mipmaps, so each slot is read with an explicit level 0 (textureLod /
 * textureSampleLevel), which is valid inside the slot branch (non-uniform control flow); fwidth is
 * taken before it.
 *
 * The distance is turned into SCREEN px with fwidth(world x): the camera only scales and pans, so
 * that is exactly image px per screen px, at every zoom from 10 % to 800 % (no uniform to keep in
 * step). Field values saturate at +-distanceRange / 2 atlas px; the renderer clamps every pass so
 * threshold + softness / 2 stays inside that band, or the quad's edge would show.
 *
 * Output is premultiplied, x the mesh's alpha (layer opacity) and the world alpha.
 *
 * GLSL MUST start with `#version 300 es` (CLAUDE.md: otherwise fwidth fails and nothing draws on
 * WebGL). Change one language, change the other. */

export const MSDF_GL_VERTEX = /* glsl */ `#version 300 es
in vec2 aPosition;
in vec2 aUV;
in vec4 aColor;
in vec4 aStyle;
out vec2 vUV;
out vec4 vColor;
flat out vec4 vStyle;
out vec2 vWorld;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vUV = aUV;
  vColor = aColor;
  vStyle = aStyle;
  vWorld = aPosition;
}
`;

export const MSDF_GL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUV;
in vec4 vColor;
flat in vec4 vStyle;
in vec2 vWorld;
out vec4 finalColor;
uniform sampler2D uFont0;
uniform sampler2D uFont1;
uniform sampler2D uFont2;
uniform sampler2D uFont3;
uniform sampler2D uFont4;
uniform sampler2D uFont5;
uniform sampler2D uFont6;
uniform sampler2D uFont7;
uniform vec4 uColor;
uniform vec4 uWorldColorAlpha;
float median3(float r, float g, float b) { return max(min(r, g), min(max(r, g), b)); }
void main() {
  float imgPerScreen = max(fwidth(vWorld.x), 1e-6);
  float flags = vStyle.w;
  float slot = floor(flags * 0.5 + 0.01);
  float useTrue = flags - 2.0 * slot;
  vec4 t;
  if (slot < 0.5) t = textureLod(uFont0, vUV, 0.0);
  else if (slot < 1.5) t = textureLod(uFont1, vUV, 0.0);
  else if (slot < 2.5) t = textureLod(uFont2, vUV, 0.0);
  else if (slot < 3.5) t = textureLod(uFont3, vUV, 0.0);
  else if (slot < 4.5) t = textureLod(uFont4, vUV, 0.0);
  else if (slot < 5.5) t = textureLod(uFont5, vUV, 0.0);
  else if (slot < 6.5) t = textureLod(uFont6, vUV, 0.0);
  else t = textureLod(uFont7, vUV, 0.0);
  float sd = mix(median3(t.r, t.g, t.b), t.a, useTrue) - 0.5;
  float dImg = sd * vStyle.x + vStyle.y;
  float e = dImg / imgPerScreen;
  float w = max(1.0, vStyle.z / imgPerScreen);
  float cov = vStyle.z > 0.0 ? smoothstep(-0.5, 0.5, e / w) : clamp(e + 0.5, 0.0, 1.0);
  finalColor = vec4(vColor.rgb, 1.0) * (vColor.a * cov * uColor.a * uWorldColorAlpha.a);
}
`;

export const MSDF_WGSL = /* wgsl */ `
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
@group(2) @binding(0) var uFont0: texture_2d<f32>;
@group(2) @binding(1) var uFont0Sampler: sampler;
@group(2) @binding(2) var uFont1: texture_2d<f32>;
@group(2) @binding(3) var uFont1Sampler: sampler;
@group(2) @binding(4) var uFont2: texture_2d<f32>;
@group(2) @binding(5) var uFont2Sampler: sampler;
@group(2) @binding(6) var uFont3: texture_2d<f32>;
@group(2) @binding(7) var uFont3Sampler: sampler;
@group(2) @binding(8) var uFont4: texture_2d<f32>;
@group(2) @binding(9) var uFont4Sampler: sampler;
@group(2) @binding(10) var uFont5: texture_2d<f32>;
@group(2) @binding(11) var uFont5Sampler: sampler;
@group(2) @binding(12) var uFont6: texture_2d<f32>;
@group(2) @binding(13) var uFont6Sampler: sampler;
@group(2) @binding(14) var uFont7: texture_2d<f32>;
@group(2) @binding(15) var uFont7Sampler: sampler;

struct VOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vUV: vec2<f32>,
  @location(1) vColor: vec4<f32>,
  @location(2) @interpolate(flat) vStyle: vec4<f32>,
  @location(3) vWorld: vec2<f32>,
}

@vertex
fn mainVert(@location(0) aPosition: vec2<f32>, @location(1) aUV: vec2<f32>, @location(2) aColor: vec4<f32>, @location(3) aStyle: vec4<f32>) -> VOut {
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  var out: VOut;
  out.position = vec4<f32>((mvp * vec3<f32>(aPosition, 1.0)).xy, 0.0, 1.0);
  out.vUV = aUV;
  out.vColor = aColor;
  out.vStyle = aStyle;
  out.vWorld = aPosition;
  return out;
}

fn median3(r: f32, g: f32, b: f32) -> f32 { return max(min(r, g), min(max(r, g), b)); }

@fragment
fn mainFrag(@location(0) vUV: vec2<f32>, @location(1) vColor: vec4<f32>, @location(2) @interpolate(flat) vStyle: vec4<f32>, @location(3) vWorld: vec2<f32>) -> @location(0) vec4<f32> {
  let imgPerScreen = max(fwidth(vWorld.x), 1e-6);
  let flags = vStyle.w;
  let slot = floor(flags * 0.5 + 0.01);
  let useTrue = flags - 2.0 * slot;
  var t: vec4<f32>;
  if (slot < 0.5) { t = textureSampleLevel(uFont0, uFont0Sampler, vUV, 0.0); }
  else if (slot < 1.5) { t = textureSampleLevel(uFont1, uFont1Sampler, vUV, 0.0); }
  else if (slot < 2.5) { t = textureSampleLevel(uFont2, uFont2Sampler, vUV, 0.0); }
  else if (slot < 3.5) { t = textureSampleLevel(uFont3, uFont3Sampler, vUV, 0.0); }
  else if (slot < 4.5) { t = textureSampleLevel(uFont4, uFont4Sampler, vUV, 0.0); }
  else if (slot < 5.5) { t = textureSampleLevel(uFont5, uFont5Sampler, vUV, 0.0); }
  else if (slot < 6.5) { t = textureSampleLevel(uFont6, uFont6Sampler, vUV, 0.0); }
  else { t = textureSampleLevel(uFont7, uFont7Sampler, vUV, 0.0); }
  let sd = mix(median3(t.r, t.g, t.b), t.a, useTrue) - 0.5;
  let dImg = sd * vStyle.x + vStyle.y;
  let e = dImg / imgPerScreen;
  let w = max(1.0, vStyle.z / imgPerScreen);
  var cov = clamp(e + 0.5, 0.0, 1.0);
  if (vStyle.z > 0.0) { cov = smoothstep(-0.5, 0.5, e / w); }
  return vec4<f32>(vColor.rgb, 1.0) * (vColor.a * cov * localUniforms.uColor.a * globalUniforms.uWorldColorAlpha.a);
}
`;
