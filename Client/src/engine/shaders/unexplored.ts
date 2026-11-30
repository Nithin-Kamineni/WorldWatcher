/** The Unexplored ("terra incognita") shader (Plan/10 GLB1, editor/render/UnexploredRenderer.ts):
 * ONE canvas-sized quad drawn in its own overlay slot above the labels and cartography overlays,
 * so the blackout covers everything the map draws. WebGPU (WGSL) and WebGL2 (GLSL ES 3) from the
 * same inputs - change one, change the other.
 *
 *   uMask   - the Unexplored mask (R8, 1 = unexplored) box-averaged to 1:8, linear-filtered.
 *             Its edge is rebuilt as a DISTANCE in world px (tent-blurred mask offset / mask
 *             gradient over +-3 texels, + = hidden - linear to ~+-24 px) and broken by the coast
 *             edge's value noise (coastEdge.ts, the same integer-free hash), so it reads as a
 *             soft, torn line, never the mask's steps.
 *   uPaper  - a Wonderdraft parchment ground (`/editor-textures/ground/Paper`, bank fallback),
 *             tinted warm; a flat parchment until it lands.
 *   uLabel  - "Terra incognita" (optional): a canvas-made strip, tiled at a fixed spacing inside
 *             the blackout only; a 1x1 clear texel when off.
 *   ueUniforms:
 *     uParams   (style 0 parchment / 1 black / 2 mist, mode 0 GM veil / 1 player opaque,
 *                edge 0..1, GM opacity 0..1)
 *     uMaskInfo (uv per world px x, y, texel u, texel v)
 *     uPaperInfo(repeat world px, paper loaded 0/1, label world width, label world height)
 *     uParams2  (label on 0/1, label spacing x, label spacing y, mask px per world px)
 *     uWrap     (Plan/10 GLB7: globe map width in world px or 0, seam cross-fade band px, -, -)
 *
 * Looks (6-blackout-styles.png): parchment = aged paper (texture + low-frequency stains + fibre
 * noise), faint broken diagonal hatching, a darker burnt rim and a soft shadow on the explored
 * side; black = near-black with a wide soft edge; mist = layered cloud, very soft wisps. GM mode:
 * a dark sepia veil at `gmOpacity` and a dashed gold iso-line where the players' edge falls.
 * Output is premultiplied alpha (Pixi's normal blend), dithered by 1/255 against banding.
 *
 * The GLSL MUST start with `#version 300 es` (CLAUDE.md: otherwise fwidth fails and the shader
 * silently draws nothing on WebGL). WGSL: every texture sample and fwidth is at the top level
 * (uniform control flow); the style branches only pick values. */
import { COAST_EDGE_GLSL, COAST_EDGE_WGSL } from './coastEdge';

export const UNEXPLORED_GL_VERTEX = /* glsl */ `#version 300 es
in vec2 aPosition;
in vec2 aUV;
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

export const UNEXPLORED_GL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vWorld;
out vec4 finalColor;
uniform sampler2D uMask;
uniform sampler2D uPaper;
uniform sampler2D uLabel;
uniform vec4 uParams;
uniform vec4 uMaskInfo;
uniform vec4 uPaperInfo;
uniform vec4 uParams2;
uniform vec4 uWrap;
${COAST_EDGE_GLSL}
// Each octave rotated (~37 deg, ~-61 deg) so value noise's axis-aligned lattice never lines up into
// rounded-square blobs (it read as camouflage once thresholded).
float ueFbm(vec2 p) {
  vec2 p2 = mat2(0.8, 0.6, -0.6, 0.8) * p * 2.07 + 11.3;
  vec2 p3 = mat2(0.485, -0.875, 0.875, 0.485) * p * 4.13 + 5.1;
  return coastNoise(p) * 0.5 + coastNoise(p2) * 0.3 + coastNoise(p3) * 0.2;
}
// Plan/10 GLB7: on a globe map (uWrap.x = width, world px) the rotated fbm can't wrap its lattice,
// so within uWrap.y px of the seam it is cross-faded with its value one period over: equal at
// x = 0 and x = W, continuous everywhere. Flat (0): exactly ueFbm(w / cell + off).
float ueFbmW(vec2 w, float cell, vec2 off) {
  float a = ueFbm(w / cell + off);
  float W = uWrap.x;
  if (W <= 0.0) return a;
  float band = min(uWrap.y, W * 0.25);
  float t = 0.0;
  float sx = 0.0;
  if (w.x < band) { t = 0.5 * (1.0 - w.x / band); sx = W; }
  else if (w.x > W - band) { t = 0.5 * (1.0 - (W - w.x) / band); sx = -W; }
  if (t <= 0.0) return a;
  return mix(a, ueFbm((w + vec2(sx, 0.0)) / cell + off), t);
}
float ueTap(vec2 uv, vec2 o) {
  return textureLod(uMask, uv + o * uMaskInfo.zw, 0.0).r;
}

void main() {
  vec2 w = vWorld;
  vec2 uv = w * uMaskInfo.xy;
  // A 3x3 tent over +-2 texels widens the ramp so the distance stays linear well past the noise.
  float m = (4.0 * ueTap(uv, vec2(0.0)) + 2.0 * (ueTap(uv, vec2(2.0, 0.0)) + ueTap(uv, vec2(-2.0, 0.0)) + ueTap(uv, vec2(0.0, 2.0)) + ueTap(uv, vec2(0.0, -2.0)))
    + ueTap(uv, vec2(2.0, 2.0)) + ueTap(uv, vec2(-2.0, 2.0)) + ueTap(uv, vec2(2.0, -2.0)) + ueTap(uv, vec2(-2.0, -2.0))) / 16.0;
  float gx = ueTap(uv, vec2(3.0, 0.0)) - ueTap(uv, vec2(-3.0, 0.0));
  float gy = ueTap(uv, vec2(0.0, 3.0)) - ueTap(uv, vec2(0.0, -3.0));
  float s = uParams2.w;
  vec2 g = vec2(gx, gy) / 6.0 * s;
  float glen = max(length(g), 0.01 * s);
  float edge = uParams.z;
  float wrapW = uWrap.x;
  float n = coastNoiseW(w, 90.0, vec2(0.0), wrapW) * 0.55 + coastNoiseW(w, 23.0, vec2(0.0), wrapW) * 0.3 + coastNoiseW(w, 7.0, vec2(0.0), wrapW) * 0.15;
  float d = clamp((m - 0.5) / glen, -400.0, 400.0) + (n - 0.5) * mix(6.0, 26.0, edge);
  float px = max(fwidth(d), 1e-4);
  vec4 paperTex = texture(uPaper, w / coastWrapSize(uPaperInfo.x, wrapW));
  vec2 lofs = vec2(mod(floor(w.y / uParams2.z), 2.0) * 0.5 * uParams2.y, 0.0);
  vec2 lpos = (w + lofs) - floor((w + lofs) / uParams2.yz) * uParams2.yz;
  float labelA = texture(uLabel, clamp(lpos / uPaperInfo.zw, 0.0, 1.0)).a * step(lpos.x, uPaperInfo.z) * step(lpos.y, uPaperInfo.w);
  float hu = (w.x + w.y) * 0.70710678 / 15.0;
  if (wrapW > 0.0) hu = w.x * (max(1.0, floor(wrapW * 0.70710678 / 15.0 + 0.5)) / wrapW) + w.y * 0.70710678 / 15.0;
  float hfw = fwidth(hu);
  float style = uParams.x;
  float mode = uParams.y;
  float dither = (coastHash(gl_FragCoord.xy) - 0.5) / 255.0;

  float soft = mix(1.5, 16.0, edge);
  float wpx = max(soft, px);
  vec3 col;
  float cov;
  float shadow = 0.0;
  if (style < 0.5) {
    // Parchment: the paper, aged.
    vec3 base = vec3(0.905, 0.835, 0.665);
    float lum = dot(paperTex.rgb, vec3(0.299, 0.587, 0.114));
    vec3 paper = mix(base, base * (0.62 + 0.45 * lum), uPaperInfo.y);
    float stain = ueFbmW(w, 900.0, vec2(0.0));
    paper *= 0.93 + 0.1 * stain;
    // Water stains: large, soft, faint - a wide ramp so they never read as cut-out shapes.
    paper *= 1.0 - 0.07 * smoothstep(0.5, 0.95, ueFbmW(w, 700.0, vec2(13.0)));
    paper *= 0.97 + 0.06 * coastNoiseW(w, 2.5, vec2(0.0), wrapW);
    float hatch = (1.0 - smoothstep(0.38, 0.47, abs(fract(hu) - 0.5))) * (0.35 + 0.65 * smoothstep(0.3, 0.8, ueFbmW(w, 420.0, vec2(3.0))));
    hatch *= 1.0 - smoothstep(0.12, 0.4, hfw);
    paper = mix(paper, vec3(0.43, 0.32, 0.19), hatch * 0.12);
    float rim = 1.0 - smoothstep(0.0, mix(4.0, 22.0, edge), d);
    paper = mix(paper, vec3(0.52, 0.37, 0.21), rim * 0.5);
    paper = mix(paper, vec3(0.38, 0.27, 0.15), labelA * 0.42 * uParams2.x * smoothstep(wpx * 2.0, wpx * 6.0, d));
    col = paper;
    cov = smoothstep(-wpx, wpx, d);
    shadow = (1.0 - smoothstep(0.0, mix(8.0, 22.0, edge), -d)) * 0.3;
  } else if (style < 1.5) {
    // Black: near-black with a wide soft edge.
    col = vec3(0.035, 0.034, 0.04) + (ueFbmW(w, 300.0, vec2(0.0)) - 0.5) * 0.03;
    col = mix(col, vec3(0.5, 0.5, 0.53), labelA * 0.22 * uParams2.x * smoothstep(wpx * 2.0, wpx * 6.0, d));
    cov = smoothstep(-wpx * 1.6, wpx * 1.6, d);
    shadow = (1.0 - smoothstep(0.0, mix(10.0, 28.0, edge), -d)) * 0.25;
  } else {
    // Mist: layered cloud, very soft wisps.
    float c1 = ueFbmW(w, 380.0, vec2(3.1, 7.7));
    float c2 = ueFbmW(w, 120.0, vec2(21.0));
    col = mix(vec3(0.84, 0.865, 0.89), vec3(0.975, 0.98, 0.985), clamp(c1 * 0.8 + c2 * 0.35, 0.0, 1.0));
    col = mix(col, vec3(0.52, 0.55, 0.6), labelA * 0.3 * uParams2.x * smoothstep(wpx * 3.0, wpx * 8.0, d));
    float wisp = (c2 - 0.5) * mix(14.0, 40.0, edge);
    cov = smoothstep(-wpx * 3.0, wpx * 1.5, d + wisp);
  }

  vec4 outC;
  if (mode < 0.5) {
    // GM: a dark sepia veil + a dashed gold line where the players' edge falls.
    float a = cov * uParams.w;
    vec3 veil = vec3(0.13, 0.115, 0.1) * (0.92 + 0.1 * ueFbmW(w, 300.0, vec2(0.0)));
    vec2 t = normalize(vec2(-g.y, g.x) + vec2(1e-6, 0.0));
    float dash = step(0.45, fract(dot(w, t) / (px * 9.0)));
    float line = (1.0 - smoothstep(px * 1.0, px * 2.0, abs(d))) * dash;
    float under = (1.0 - smoothstep(px * 2.0, px * 3.2, abs(d))) * dash;
    outC = vec4(veil * a, a);
    outC = outC * (1.0 - under * 0.55) + vec4(0.0, 0.0, 0.0, under * 0.55);
    vec3 gold = vec3(0.96, 0.78, 0.3);
    outC = outC * (1.0 - line) + vec4(gold * line, line);
  } else {
    float a = cov + (1.0 - cov) * shadow;
    outC = vec4(col * cov, a);
  }
  finalColor = vec4(clamp(outC.rgb + dither * outC.a, 0.0, 1.0), clamp(outC.a, 0.0, 1.0));
}
`;

export const UNEXPLORED_WGSL = /* wgsl */ `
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
struct UeUniforms {
  uParams: vec4<f32>,
  uMaskInfo: vec4<f32>,
  uPaperInfo: vec4<f32>,
  uParams2: vec4<f32>,
  uWrap: vec4<f32>,
}
@group(0) @binding(0) var<uniform> globalUniforms: GlobalUniforms;
@group(1) @binding(0) var<uniform> localUniforms: LocalUniforms;
@group(2) @binding(0) var uMask: texture_2d<f32>;
@group(2) @binding(1) var uMaskSampler: sampler;
@group(2) @binding(2) var uPaper: texture_2d<f32>;
@group(2) @binding(3) var uPaperSampler: sampler;
@group(2) @binding(4) var uLabel: texture_2d<f32>;
@group(2) @binding(5) var uLabelSampler: sampler;
@group(2) @binding(6) var<uniform> ueUniforms: UeUniforms;

struct VOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vWorld: vec2<f32>,
}

@vertex
fn mainVert(@location(0) aPosition: vec2<f32>, @location(1) aUV: vec2<f32>) -> VOut {
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  var out: VOut;
  out.position = vec4<f32>((mvp * vec3<f32>(aPosition, 1.0)).xy, 0.0, 1.0);
  out.vWorld = aPosition;
  return out;
}
${COAST_EDGE_WGSL}
fn ueFbm(p: vec2<f32>) -> f32 {
  let p2 = mat2x2<f32>(0.8, 0.6, -0.6, 0.8) * p * 2.07 + 11.3;
  let p3 = mat2x2<f32>(0.485, -0.875, 0.875, 0.485) * p * 4.13 + 5.1;
  return coastNoise(p) * 0.5 + coastNoise(p2) * 0.3 + coastNoise(p3) * 0.2;
}
// Plan/10 GLB7 (see the GLSL).
fn ueFbmW(w: vec2<f32>, cell: f32, off: vec2<f32>) -> f32 {
  let a = ueFbm(w / cell + off);
  let W = ueUniforms.uWrap.x;
  if (W <= 0.0) { return a; }
  let band = min(ueUniforms.uWrap.y, W * 0.25);
  var t = 0.0;
  var sx = 0.0;
  if (w.x < band) { t = 0.5 * (1.0 - w.x / band); sx = W; }
  else if (w.x > W - band) { t = 0.5 * (1.0 - (W - w.x) / band); sx = -W; }
  if (t <= 0.0) { return a; }
  return mix(a, ueFbm((w + vec2<f32>(sx, 0.0)) / cell + off), t);
}
fn ueTap(uv: vec2<f32>, o: vec2<f32>) -> f32 {
  return textureSampleLevel(uMask, uMaskSampler, uv + o * ueUniforms.uMaskInfo.zw, 0.0).r;
}

@fragment
fn mainFrag(@builtin(position) frag: vec4<f32>, @location(0) vWorld: vec2<f32>) -> @location(0) vec4<f32> {
  let U = ueUniforms;
  let w = vWorld;
  let uv = w * U.uMaskInfo.xy;
  let m = (4.0 * ueTap(uv, vec2<f32>(0.0, 0.0)) + 2.0 * (ueTap(uv, vec2<f32>(2.0, 0.0)) + ueTap(uv, vec2<f32>(-2.0, 0.0)) + ueTap(uv, vec2<f32>(0.0, 2.0)) + ueTap(uv, vec2<f32>(0.0, -2.0)))
    + ueTap(uv, vec2<f32>(2.0, 2.0)) + ueTap(uv, vec2<f32>(-2.0, 2.0)) + ueTap(uv, vec2<f32>(2.0, -2.0)) + ueTap(uv, vec2<f32>(-2.0, -2.0))) / 16.0;
  let gx = ueTap(uv, vec2<f32>(3.0, 0.0)) - ueTap(uv, vec2<f32>(-3.0, 0.0));
  let gy = ueTap(uv, vec2<f32>(0.0, 3.0)) - ueTap(uv, vec2<f32>(0.0, -3.0));
  let s = U.uParams2.w;
  let g = vec2<f32>(gx, gy) / 6.0 * s;
  let glen = max(length(g), 0.01 * s);
  let edge = U.uParams.z;
  let wrapW = U.uWrap.x;
  let n = coastNoiseW(w, 90.0, vec2<f32>(0.0), wrapW) * 0.55 + coastNoiseW(w, 23.0, vec2<f32>(0.0), wrapW) * 0.3 + coastNoiseW(w, 7.0, vec2<f32>(0.0), wrapW) * 0.15;
  let d = clamp((m - 0.5) / glen, -400.0, 400.0) + (n - 0.5) * mix(6.0, 26.0, edge);
  let px = max(fwidth(d), 1e-4);
  let paperTex = textureSample(uPaper, uPaperSampler, w / coastWrapSize(U.uPaperInfo.x, wrapW));
  let lofs = vec2<f32>((floor(w.y / U.uParams2.z) % 2.0) * 0.5 * U.uParams2.y, 0.0);
  let lpos = (w + lofs) - floor((w + lofs) / U.uParams2.yz) * U.uParams2.yz;
  let labelA = textureSample(uLabel, uLabelSampler, clamp(lpos / U.uPaperInfo.zw, vec2<f32>(0.0), vec2<f32>(1.0))).a * step(lpos.x, U.uPaperInfo.z) * step(lpos.y, U.uPaperInfo.w);
  var hu = (w.x + w.y) * 0.70710678 / 15.0;
  if (wrapW > 0.0) { hu = w.x * (max(1.0, floor(wrapW * 0.70710678 / 15.0 + 0.5)) / wrapW) + w.y * 0.70710678 / 15.0; }
  let hfw = fwidth(hu);
  let style = U.uParams.x;
  let mode = U.uParams.y;
  let dither = (coastHash(frag.xy) - 0.5) / 255.0;

  let soft = mix(1.5, 16.0, edge);
  let wpx = max(soft, px);
  let labelOn = U.uParams2.x;

  // Parchment.
  let base = vec3<f32>(0.905, 0.835, 0.665);
  let lum = dot(paperTex.rgb, vec3<f32>(0.299, 0.587, 0.114));
  var paper = mix(base, base * (0.62 + 0.45 * lum), U.uPaperInfo.y);
  paper = paper * (0.93 + 0.1 * ueFbmW(w, 900.0, vec2<f32>(0.0)));
  paper = paper * (1.0 - 0.07 * smoothstep(0.5, 0.95, ueFbmW(w, 700.0, vec2<f32>(13.0))));
  paper = paper * (0.97 + 0.06 * coastNoiseW(w, 2.5, vec2<f32>(0.0), wrapW));
  var hatch = (1.0 - smoothstep(0.38, 0.47, abs(fract(hu) - 0.5))) * (0.35 + 0.65 * smoothstep(0.3, 0.8, ueFbmW(w, 420.0, vec2<f32>(3.0))));
  hatch = hatch * (1.0 - smoothstep(0.12, 0.4, hfw));
  paper = mix(paper, vec3<f32>(0.43, 0.32, 0.19), hatch * 0.12);
  let rim = 1.0 - smoothstep(0.0, mix(4.0, 22.0, edge), d);
  paper = mix(paper, vec3<f32>(0.52, 0.37, 0.21), rim * 0.5);
  paper = mix(paper, vec3<f32>(0.38, 0.27, 0.15), labelA * 0.42 * labelOn * smoothstep(wpx * 2.0, wpx * 6.0, d));
  let covP = smoothstep(-wpx, wpx, d);
  let shP = (1.0 - smoothstep(0.0, mix(8.0, 22.0, edge), -d)) * 0.3;

  // Black.
  var black = vec3<f32>(0.035, 0.034, 0.04) + vec3<f32>((ueFbmW(w, 300.0, vec2<f32>(0.0)) - 0.5) * 0.03);
  black = mix(black, vec3<f32>(0.5, 0.5, 0.53), labelA * 0.22 * labelOn * smoothstep(wpx * 2.0, wpx * 6.0, d));
  let covB = smoothstep(-wpx * 1.6, wpx * 1.6, d);
  let shB = (1.0 - smoothstep(0.0, mix(10.0, 28.0, edge), -d)) * 0.25;

  // Mist.
  let c1 = ueFbmW(w, 380.0, vec2<f32>(3.1, 7.7));
  let c2 = ueFbmW(w, 120.0, vec2<f32>(21.0));
  var mist = mix(vec3<f32>(0.84, 0.865, 0.89), vec3<f32>(0.975, 0.98, 0.985), clamp(c1 * 0.8 + c2 * 0.35, 0.0, 1.0));
  mist = mix(mist, vec3<f32>(0.52, 0.55, 0.6), labelA * 0.3 * labelOn * smoothstep(wpx * 3.0, wpx * 8.0, d));
  let covM = smoothstep(-wpx * 3.0, wpx * 1.5, d + (c2 - 0.5) * mix(14.0, 40.0, edge));

  let isP = style < 0.5;
  let isB = style >= 0.5 && style < 1.5;
  let col = select(select(mist, black, isB), paper, isP);
  let cov = select(select(covM, covB, isB), covP, isP);
  let shadow = select(select(0.0, shB, isB), shP, isP);

  // GM veil + dashed gold edge.
  let a = cov * U.uParams.w;
  let veil = vec3<f32>(0.13, 0.115, 0.1) * (0.92 + 0.1 * ueFbmW(w, 300.0, vec2<f32>(0.0)));
  let t = normalize(vec2<f32>(-g.y, g.x) + vec2<f32>(1e-6, 0.0));
  let dash = step(0.45, fract(dot(w, t) / (px * 9.0)));
  let line = (1.0 - smoothstep(px * 1.0, px * 2.0, abs(d))) * dash;
  let under = (1.0 - smoothstep(px * 2.0, px * 3.2, abs(d))) * dash;
  var gm = vec4<f32>(veil * a, a);
  gm = gm * (1.0 - under * 0.55) + vec4<f32>(0.0, 0.0, 0.0, under * 0.55);
  gm = gm * (1.0 - line) + vec4<f32>(vec3<f32>(0.96, 0.78, 0.3) * line, line);

  let pl = vec4<f32>(col * cov, cov + (1.0 - cov) * shadow);
  let outC = select(pl, gm, mode < 0.5);
  return vec4<f32>(clamp(outC.rgb + vec3<f32>(dither * outC.a), vec3<f32>(0.0), vec3<f32>(1.0)), clamp(outC.a, 0.0, 1.0));
}
`;

/** Style -> uParams.x. */
export const UNEXPLORED_STYLE_INDEX = { parchment: 0, black: 1, mist: 2 } as const;
