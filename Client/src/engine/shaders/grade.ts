/** The `grade` post pass (Plan/04 §3.5, compositing step 11): gradient-map colour grading,
 * vignette and a paper-fibre overlay, as a Pixi filter on the map content (not the grid, cursor
 * or gizmos). Wonderdraft's postfx_shader.shader, with one change: everything is computed in
 * CANVAS space (world px), not screen space, so the editor view at any pan/zoom and a 2048²
 * export chunk agree pixel for pixel - a chunked export shows the whole-map vignette.
 *
 *   gradeUniforms:
 *     uView   (world container x, y, scale, -)   screen px -> canvas px = (p - xy) / scale
 *     uCanvas (canvas width, height, vignette, grade amount)
 *     uStop0..3  gradient stops (rgb), evenly spaced over luminance; uParams.x = stop count
 *     uParams (stop count, paper amount, globe wrap width, -)
 *
 * Plan/10 GLB-S3: on a globe map (uParams.z = the canvas width, world px; 0 = flat) the paper
 * grain's value-noise lattices wrap in x - each cell width snapped so W is a whole number of cells
 * - so it is seamless where the Atlas globe joins the published render's edges. The flat path is
 * the original expressions, untouched. The vignette is positional by nature: a globe map's region
 * renders leave it out (TerrainLook.setVignetteOff), the gradient map is per pixel and stays.
 *
 * `vGlobal` is the fragment's position in the filter's output space (Pixi's uOutputFrame is the
 * filtered bounds in global px when the filter writes the final target, which it does here: one
 * filter, nothing nested). GLSL must start with `#version 300 es` (see terrain.ts). */

export const GRADE_GL_VERTEX = /* glsl */ `#version 300 es
in vec2 aPosition;
out vec2 vTextureCoord;
out vec2 vGlobal;
uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform vec4 uOutputTexture;
void main() {
  vec2 position = aPosition * uOutputFrame.zw + uOutputFrame.xy;
  vGlobal = position;
  position.x = position.x * (2.0 / uOutputTexture.x) - 1.0;
  position.y = position.y * (2.0 * uOutputTexture.z / uOutputTexture.y) - uOutputTexture.z;
  gl_Position = vec4(position, 0.0, 1.0);
  vTextureCoord = aPosition * (uOutputFrame.zw * uInputSize.zw);
}
`;

export const GRADE_GL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vTextureCoord;
in vec2 vGlobal;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform vec4 uView;
uniform vec4 uCanvas;
uniform vec4 uStop0;
uniform vec4 uStop1;
uniform vec4 uStop2;
uniform vec4 uStop3;
uniform vec4 uParams;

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
// Value noise whose lattice repeats every 'period' cells in x (Plan/10 GLB-S3).
float vnoiseP(vec2 p, float period) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float x0 = i.x - period * floor((i.x + 0.5) / period);
  float x1 = x0 + 1.0 >= period ? 0.0 : x0 + 1.0;
  return mix(mix(hash(vec2(x0, i.y)), hash(vec2(x1, i.y)), u.x), mix(hash(vec2(x0, i.y + 1.0)), hash(vec2(x1, i.y + 1.0)), u.x), u.y);
}
// vnoise(canvas / cell) with the cell's width snapped so W is a whole number of cells.
float vnoiseW(vec2 canvas, vec2 cell, float wrapW) {
  float n = max(1.0, floor(wrapW / cell.x + 0.5));
  return vnoiseP(vec2(canvas.x * (n / wrapW), canvas.y / cell.y), n);
}
vec3 gradientAt(float t) {
  float segs = max(uParams.x - 1.0, 1.0);
  float x = clamp(t, 0.0, 1.0) * segs;
  vec3 c = mix(uStop0.rgb, uStop1.rgb, clamp(x, 0.0, 1.0));
  c = mix(c, uStop2.rgb, clamp(x - 1.0, 0.0, 1.0) * step(2.5, uParams.x));
  c = mix(c, uStop3.rgb, clamp(x - 2.0, 0.0, 1.0) * step(3.5, uParams.x));
  return c;
}

void main() {
  vec4 src = texture(uTexture, vTextureCoord);
  vec3 col = src.a > 0.0 ? src.rgb / src.a : src.rgb;
  vec2 canvas = (vGlobal - uView.xy) / max(uView.z, 1.0e-6);
  vec2 cuv = canvas / max(uCanvas.xy, vec2(1.0));

  float gray = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(col, gradientAt(gray), uCanvas.w);

  // paper: soft blotches + fine fibres, multiplied in
  float blot;
  float fibre;
  float wrapW = uParams.z;
  if (wrapW > 0.0) {
    blot = vnoiseW(canvas, vec2(220.0), wrapW) * 0.6 + vnoiseW(canvas, vec2(57.0), wrapW) * 0.4;
    fibre = vnoiseW(canvas, vec2(2.5, 31.0), wrapW) * vnoiseW(canvas, vec2(29.0, 2.2), wrapW);
  } else {
    blot = vnoise(canvas / 220.0) * 0.6 + vnoise(canvas / 57.0) * 0.4;
    fibre = vnoise(vec2(canvas.x / 2.5, canvas.y / 31.0)) * vnoise(vec2(canvas.x / 29.0, canvas.y / 2.2));
  }
  col *= 1.0 - uParams.y * (0.16 * blot + 0.12 * fibre);

  // vignette (Wonderdraft: radius 0.8, softness 0.8, burnt towards a warm brown)
  float v = 1.0 - smoothstep(0.0, 0.8, length(cuv - 0.5));
  vec3 burn = max(col + mix(vec3(0.96, 0.7, 0.55), vec3(1.0), v) - 1.0, 0.0);
  burn = mix(burn, vec3(0.0), (1.0 - v) * 0.2);
  col = mix(col, burn, (1.0 - v) * uCanvas.z);

  finalColor = vec4(col * src.a, src.a);
}
`;

export const GRADE_WGSL = /* wgsl */ `
struct GlobalFilterUniforms {
  uInputSize: vec4<f32>,
  uInputPixel: vec4<f32>,
  uInputClamp: vec4<f32>,
  uOutputFrame: vec4<f32>,
  uGlobalFrame: vec4<f32>,
  uOutputTexture: vec4<f32>,
}
struct GradeUniforms {
  uView: vec4<f32>,
  uCanvas: vec4<f32>,
  uStop0: vec4<f32>,
  uStop1: vec4<f32>,
  uStop2: vec4<f32>,
  uStop3: vec4<f32>,
  uParams: vec4<f32>,
}

@group(0) @binding(0) var<uniform> gfu: GlobalFilterUniforms;
@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@group(1) @binding(0) var<uniform> gradeUniforms: GradeUniforms;

struct VSOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) gpos: vec2<f32>,
}

@vertex
fn mainVertex(@location(0) aPosition: vec2<f32>) -> VSOutput {
  var position = aPosition * gfu.uOutputFrame.zw + gfu.uOutputFrame.xy;
  let gpos = position;
  position.x = position.x * (2.0 / gfu.uOutputTexture.x) - 1.0;
  position.y = position.y * (2.0 * gfu.uOutputTexture.z / gfu.uOutputTexture.y) - gfu.uOutputTexture.z;
  return VSOutput(vec4<f32>(position, 0.0, 1.0), aPosition * (gfu.uOutputFrame.zw * gfu.uInputSize.zw), gpos);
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
fn vnoiseP(p: vec2<f32>, period: f32) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let x0 = i.x - period * floor((i.x + 0.5) / period);
  let x1 = select(x0 + 1.0, 0.0, x0 + 1.0 >= period);
  return mix(mix(hash(vec2<f32>(x0, i.y)), hash(vec2<f32>(x1, i.y)), u.x), mix(hash(vec2<f32>(x0, i.y + 1.0)), hash(vec2<f32>(x1, i.y + 1.0)), u.x), u.y);
}
fn vnoiseW(canvas: vec2<f32>, cell: vec2<f32>, wrapW: f32) -> f32 {
  let n = max(1.0, floor(wrapW / cell.x + 0.5));
  return vnoiseP(vec2<f32>(canvas.x * (n / wrapW), canvas.y / cell.y), n);
}
fn gradientAt(t: f32) -> vec3<f32> {
  let G = gradeUniforms;
  let segs = max(G.uParams.x - 1.0, 1.0);
  let x = clamp(t, 0.0, 1.0) * segs;
  var c = mix(G.uStop0.rgb, G.uStop1.rgb, clamp(x, 0.0, 1.0));
  c = mix(c, G.uStop2.rgb, clamp(x - 1.0, 0.0, 1.0) * step(2.5, G.uParams.x));
  c = mix(c, G.uStop3.rgb, clamp(x - 2.0, 0.0, 1.0) * step(3.5, G.uParams.x));
  return c;
}

@fragment
fn mainFragment(@location(0) uv: vec2<f32>, @location(1) gpos: vec2<f32>) -> @location(0) vec4<f32> {
  let G = gradeUniforms;
  let src = textureSample(uTexture, uSampler, uv);
  var col = select(src.rgb, src.rgb / src.a, src.a > 0.0);
  let canvas = (gpos - G.uView.xy) / max(G.uView.z, 1.0e-6);
  let cuv = canvas / max(G.uCanvas.xy, vec2<f32>(1.0));

  let gray = dot(col, vec3<f32>(0.299, 0.587, 0.114));
  col = mix(col, gradientAt(gray), G.uCanvas.w);

  var blot: f32;
  var fibre: f32;
  let wrapW = G.uParams.z;
  if (wrapW > 0.0) {
    blot = vnoiseW(canvas, vec2<f32>(220.0), wrapW) * 0.6 + vnoiseW(canvas, vec2<f32>(57.0), wrapW) * 0.4;
    fibre = vnoiseW(canvas, vec2<f32>(2.5, 31.0), wrapW) * vnoiseW(canvas, vec2<f32>(29.0, 2.2), wrapW);
  } else {
    blot = vnoise(canvas / 220.0) * 0.6 + vnoise(canvas / 57.0) * 0.4;
    fibre = vnoise(vec2<f32>(canvas.x / 2.5, canvas.y / 31.0)) * vnoise(vec2<f32>(canvas.x / 29.0, canvas.y / 2.2));
  }
  col = col * (1.0 - G.uParams.y * (0.16 * blot + 0.12 * fibre));

  let v = 1.0 - smoothstep(0.0, 0.8, length(cuv - 0.5));
  var burn = max(col + mix(vec3<f32>(0.96, 0.7, 0.55), vec3<f32>(1.0), v) - 1.0, vec3<f32>(0.0));
  burn = mix(burn, vec3<f32>(0.0), (1.0 - v) * 0.2);
  col = mix(col, burn, (1.0 - v) * G.uCanvas.z);

  return vec4<f32>(col * src.a, src.a);
}
`;
