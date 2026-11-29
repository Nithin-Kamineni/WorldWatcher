/** The `recolour` shader (Phase 4, Plan/04 §3.4 render order 10, §3.5; Wonderdraft's
 * custom_colors*.shader + colorize.shader): ONE placed stamp that uses per-object colour - the 3
 * custom-colour masks, HSV, a colorize tint or an outline. Plain stamps never come here: they are
 * batched Sprites (render/ObjectRenderer.ts), so only the objects that need it pay a draw call.
 *
 * Geometry: a quad in the sprite's untrimmed local px RELATIVE TO ITS ANCHOR (the mesh carries the
 * object's position / rotation / scale / flip exactly like the Sprite would), grown by the outline
 * width so the outline can draw outside the art. `aUV` carries the untrimmed local px (0..w, 0..h).
 *
 *   uTexture       - the atlas page (or single image), premultiplied (Pixi uploads it that way).
 *   objUniforms:
 *     uFrame   (x, y, w, h)  the trimmed sprite's rect on the page, page px
 *     uMap     (trimX, trimY, sx, sy)  local px -> page px: page = frame.xy + (local - trim) * s
 *     uPage    (w, h, outline width in local px, -)
 *     uC0..uC2 (rgb, on)     custom colour per mask channel R / G / B (on = 0 keeps the art)
 *     uHsv     (hue deg, sat x, val x, on)
 *     uTint    (rgb, amount) Wonderdraft colorize: desaturate, then mix toward the colour
 *     uOutline (rgb, on)
 *
 * Custom colours: Wonderdraft keys the recolourable parts in the art itself (pure-ish red, green
 * and blue regions; 0A notes: the separate `textures/trees` masks are byte-identical to the
 * sprites). A pixel's key weight for channel R is how far red dominates the other two, relative
 * to its brightness; the slot colour then replaces it at the pixel's brightness, so shading and
 * ink lines (grey, unkeyed) survive.
 *
 * Both languages sample mip level 0 (WGSL forbids implicit-derivative sampling in the outline
 * loop's helper under some drivers' uniformity rules; GLSL matches it so the two draw alike).
 *
 * Output is premultiplied alpha x the mesh's group colour/alpha (layer opacity, ghost alpha).
 * The GLSL MUST start with `#version 300 es` (CLAUDE.md). WGSL: no texture sample inside a
 * branch; the outline taps are a constant-bound loop. Change one language, change the other. */

export const RECOLOUR_GL_VERTEX = /* glsl */ `#version 300 es
in vec2 aPosition;
in vec2 aUV;
out vec2 vLocal;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vLocal = aUV;
}
`;

export const RECOLOUR_GL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vLocal;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform vec4 uFrame;
uniform vec4 uMap;
uniform vec4 uPage;
uniform vec4 uC0;
uniform vec4 uC1;
uniform vec4 uC2;
uniform vec4 uHsv;
uniform vec4 uTint;
uniform vec4 uOutline;
uniform vec4 uColor;
uniform vec4 uWorldColorAlpha;

vec4 art(vec2 local) {
  vec2 t = (local - uMap.xy) * uMap.zw;
  vec2 inside = step(vec2(0.0), t) * step(t, uFrame.zw);
  vec2 uv = (uFrame.xy + clamp(t, vec2(0.0), uFrame.zw)) / uPage.xy;
  return textureLod(uTexture, uv, 0.0) * inside.x * inside.y;
}

vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

void main() {
  vec4 src = art(vLocal);
  float a = src.a;
  vec3 col = a > 0.0 ? src.rgb / a : vec3(0.0);

  // custom colours (R / G / B keyed regions)
  float mx = max(col.r, max(col.g, col.b));
  float inv = 1.0 / max(mx, 0.001);
  float wr = smoothstep(0.12, 0.55, (col.r - max(col.g, col.b)) * inv);
  float wg = smoothstep(0.12, 0.55, (col.g - max(col.r, col.b)) * inv);
  float wb = smoothstep(0.12, 0.55, (col.b - max(col.r, col.g)) * inv);
  col = mix(col, uC0.rgb * mx, wr * uC0.a);
  col = mix(col, uC1.rgb * mx, wg * uC1.a);
  col = mix(col, uC2.rgb * mx, wb * uC2.a);

  // HSV
  vec3 hsv = rgb2hsv(col);
  hsv.x = fract(hsv.x + uHsv.x / 360.0);
  hsv.y = clamp(hsv.y * uHsv.y, 0.0, 1.0);
  hsv.z = clamp(hsv.z * uHsv.z, 0.0, 1.0);
  col = mix(col, hsv2rgb(hsv), uHsv.w);

  // colorize tint
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(col, uTint.rgb * lum, uTint.a);

  // outline: the strongest neighbour alpha on two rings, outside the art only
  float w = uPage.z;
  float o = 0.0;
  for (int i = 0; i < 12; i++) {
    float ang = float(i) * 0.5235988;
    vec2 d = vec2(cos(ang), sin(ang));
    o = max(o, art(vLocal + d * w).a);
    o = max(o, art(vLocal + d * w * 0.5).a);
  }
  float oa = o * (1.0 - a) * uOutline.a;

  vec4 outc = vec4(col * a + uOutline.rgb * oa, a + oa);
  finalColor = outc * uColor.a * uWorldColorAlpha.a;
}
`;

export const RECOLOUR_WGSL = /* wgsl */ `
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
struct ObjUniforms {
  uFrame: vec4<f32>,
  uMap: vec4<f32>,
  uPage: vec4<f32>,
  uC0: vec4<f32>,
  uC1: vec4<f32>,
  uC2: vec4<f32>,
  uHsv: vec4<f32>,
  uTint: vec4<f32>,
  uOutline: vec4<f32>,
}
@group(0) @binding(0) var<uniform> globalUniforms: GlobalUniforms;
@group(1) @binding(0) var<uniform> localUniforms: LocalUniforms;
@group(2) @binding(0) var uTexture: texture_2d<f32>;
@group(2) @binding(1) var uSampler: sampler;
@group(2) @binding(2) var<uniform> objUniforms: ObjUniforms;

struct VOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vLocal: vec2<f32>,
}

@vertex
fn mainVert(@location(0) aPosition: vec2<f32>, @location(1) aUV: vec2<f32>) -> VOut {
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  var out: VOut;
  out.position = vec4<f32>((mvp * vec3<f32>(aPosition, 1.0)).xy, 0.0, 1.0);
  out.vLocal = aUV;
  return out;
}

fn art(local: vec2<f32>) -> vec4<f32> {
  let u = objUniforms;
  let t = (local - u.uMap.xy) * u.uMap.zw;
  let inside = step(vec2<f32>(0.0), t) * step(t, u.uFrame.zw);
  let uv = (u.uFrame.xy + clamp(t, vec2<f32>(0.0), u.uFrame.zw)) / u.uPage.xy;
  return textureSampleLevel(uTexture, uSampler, uv, 0.0) * inside.x * inside.y;
}

fn rgb2hsv(c: vec3<f32>) -> vec3<f32> {
  let K = vec4<f32>(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  let p = mix(vec4<f32>(c.bg, K.wz), vec4<f32>(c.gb, K.xy), step(c.b, c.g));
  let q = mix(vec4<f32>(p.xyw, c.r), vec4<f32>(c.r, p.yzx), step(p.x, c.r));
  let d = q.x - min(q.w, q.y);
  let e = 1.0e-10;
  return vec3<f32>(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}

fn hsv2rgb(c: vec3<f32>) -> vec3<f32> {
  let K = vec4<f32>(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  let p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, vec3<f32>(0.0), vec3<f32>(1.0)), c.y);
}

@fragment
fn mainFrag(@location(0) vLocal: vec2<f32>) -> @location(0) vec4<f32> {
  let u = objUniforms;
  let src = art(vLocal);
  let a = src.a;
  var col = select(vec3<f32>(0.0), src.rgb / max(a, 1e-6), a > 0.0);

  let mx = max(col.r, max(col.g, col.b));
  let inv = 1.0 / max(mx, 0.001);
  let wr = smoothstep(0.12, 0.55, (col.r - max(col.g, col.b)) * inv);
  let wg = smoothstep(0.12, 0.55, (col.g - max(col.r, col.b)) * inv);
  let wb = smoothstep(0.12, 0.55, (col.b - max(col.r, col.g)) * inv);
  col = mix(col, u.uC0.rgb * mx, wr * u.uC0.a);
  col = mix(col, u.uC1.rgb * mx, wg * u.uC1.a);
  col = mix(col, u.uC2.rgb * mx, wb * u.uC2.a);

  var hsv = rgb2hsv(col);
  hsv.x = fract(hsv.x + u.uHsv.x / 360.0);
  hsv.y = clamp(hsv.y * u.uHsv.y, 0.0, 1.0);
  hsv.z = clamp(hsv.z * u.uHsv.z, 0.0, 1.0);
  col = mix(col, hsv2rgb(hsv), u.uHsv.w);

  let lum = dot(col, vec3<f32>(0.299, 0.587, 0.114));
  col = mix(col, u.uTint.rgb * lum, u.uTint.a);

  let w = u.uPage.z;
  var o = 0.0;
  for (var i = 0; i < 12; i = i + 1) {
    let ang = f32(i) * 0.5235988;
    let d = vec2<f32>(cos(ang), sin(ang));
    o = max(o, art(vLocal + d * w).a);
    o = max(o, art(vLocal + d * w * 0.5).a);
  }
  let oa = o * (1.0 - a) * u.uOutline.a;

  let outc = vec4<f32>(col * a + u.uOutline.rgb * oa, a + oa);
  return outc * localUniforms.uColor.a * globalUniforms.uWorldColorAlpha.a;
}
`;
