/** The globe (Plan/10 §4.5, GLB5): ONE full-screen quad. Per pixel: ray-sphere hit (orthographic)
 * -> (lon, lat) -> equirectangular UV -> sample the map texture; around the sphere a dark
 * starfield and the atmosphere's glow.
 *
 * Shared by the editor's globe view (editor/render/GlobeView.ts) and, in Session 2, the Atlas
 * page's light viewer - so this file imports nothing. The CPU twin of the projection is
 * editor/core/globe/globeMath.ts (`GlobeCamera.screenToLonLat`); keep them in step.
 *
 *   - Manual LOD: the texture is mipmapped and sampled with explicit gradients. u jumps 1 -> 0 at
 *     the seam (lon +-180), which would make the hardware's derivative huge there and draw a
 *     one-pixel line of the smallest mip, so the gradient of u is taken from u or fract(u + 0.5),
 *     whichever is smaller (the "two-UV trick"); fract(u + 0.5) has its jump on the far side.
 *   - Derivatives are all taken at the top of the fragment shader, before any branch: WGSL demands
 *     uniform control flow for dpdx / textureSampleGrad's inputs. Off the sphere the hit point is
 *     clamped onto the limb, so the maths stays finite and smooth there.
 *   - Soft day / night terminator from a VIEW-space sun (the lit side is always the side you look
 *     at; the terminator sits near the right-hand limb), limb darkening, an atmosphere rim inside
 *     the limb and a glow outside it. Graticule every uOpts.y degrees, the equator brighter, all
 *     anti-aliased with fwidth (~1.2 screen px whatever the zoom). The limb itself is AA'd too.
 *
 * Uniforms (globeUniforms): uView (centre x, y, radius - CSS px - and device px per CSS px),
 * uEast / uNorth / uForward (.xyz: the view basis in world space = GlobeCamera.basis()), uSun
 * (.xyz view-space sun direction, .w lighting on 0/1), uOpts (.x graticule on, .y graticule step
 * degrees, .z atmosphere on, .w stars on). GLSL must start with `#version 300 es` (see coast.ts). */

export const GLOBE_GL_VERTEX = /* glsl */ `#version 300 es
in vec2 aPosition;
out vec2 vScreen;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vScreen = aPosition;
}
`;

export const GLOBE_GL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vScreen;
out vec4 finalColor;
uniform sampler2D uMap;
uniform vec4 uView;
uniform vec4 uEast;
uniform vec4 uNorth;
uniform vec4 uForward;
uniform vec4 uSun;
uniform vec4 uOpts;

const float PI = 3.14159265359;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 space(vec2 px, float vy) {
  vec3 col = mix(vec3(0.010, 0.013, 0.024), vec3(0.028, 0.036, 0.062), clamp(0.5 + 0.5 * vy, 0.0, 1.0));
  // Round, soft stars: one candidate per cell at a hashed spot, radial falloff (a cell-sized
  // step() drew them as hard squares).
  vec2 c1 = floor(px / 9.0);
  vec2 o1 = vec2(hash12(c1 + 5.1), hash12(c1 + 8.7)) * 7.0 + 1.0;
  float s1 = step(0.93, hash12(c1));
  float b1 = hash12(c1 + 17.31);
  float g1 = exp(-dot(px - c1 * 9.0 - o1, px - c1 * 9.0 - o1) / 0.55);
  vec2 c2 = floor(px / 41.0);
  vec2 o2 = vec2(hash12(c2 + 2.3), hash12(c2 + 4.9)) * 35.0 + 3.0;
  float s2 = step(0.8, hash12(c2 + 91.7));
  float b2 = hash12(c2 + 3.17);
  float r2 = dot(px - c2 * 41.0 - o2, px - c2 * 41.0 - o2);
  float g2 = exp(-r2 / 1.3) + 0.12 * exp(-r2 / 14.0);
  col += s1 * g1 * (0.2 + 0.5 * b1 * b1) * vec3(0.82, 0.88, 1.0);
  col += s2 * g2 * (0.5 + 0.5 * b2) * vec3(1.0, 0.95, 0.86);
  return col;
}

float lineCover(float f, float w, float widthPx) {
  float d = abs(fract(f + 0.5) - 0.5) / max(w, 1e-6);
  return 1.0 - smoothstep(0.5 * widthPx - 0.5, 0.5 * widthPx + 0.75, d);
}

void main() {
  float R = uView.z;
  vec2 d = (vScreen - uView.xy) / R;
  d.y = -d.y;
  float r = length(d);
  vec2 dc = r > 1.0 ? d / r : d;
  float vz = sqrt(max(0.0, 1.0 - dot(dc, dc)));
  vec3 n = uEast.xyz * dc.x + uNorth.xyz * dc.y + uForward.xyz * vz;
  float lon = atan(n.y, n.x);
  float lat = asin(clamp(n.z, -1.0, 1.0));
  float u = lon / (2.0 * PI) + 0.5;
  float v = 0.5 - lat / PI;
  float u2 = fract(u + 0.5);
  vec2 gu1 = vec2(dFdx(u), dFdy(u));
  vec2 gu2 = vec2(dFdx(u2), dFdy(u2));
  vec2 gu = (abs(gu2.x) + abs(gu2.y) < abs(gu1.x) + abs(gu1.y)) ? gu2 : gu1;
  vec2 gv = vec2(dFdx(v), dFdy(v));
  vec4 tex = textureGrad(uMap, vec2(u, v), vec2(gu.x, gv.x), vec2(gu.y, gv.y));

  float step15 = max(uOpts.y, 1.0);
  float lonDeg = lon * 180.0 / PI;
  float latDeg = lat * 180.0 / PI;
  float fLon = lonDeg / step15;
  float fLon2 = fract(lonDeg / 360.0 + 0.5) * 360.0 / step15;
  float wLon = min(fwidth(fLon), fwidth(fLon2));
  float fLat = latDeg / step15;
  float wLat = fwidth(fLat);

  // ---- the surface
  vec3 col = tex.rgb / max(tex.a, 1e-4);
  col = tex.a > 0.0 ? col : vec3(0.0);
  vec3 nv = vec3(dc, vz);
  float lit = dot(nv, normalize(uSun.xyz));
  float day = smoothstep(-0.22, 0.28, lit);
  float limb = 0.80 + 0.20 * vz;
  vec3 night = col * vec3(0.42, 0.50, 0.78) * 0.30;
  vec3 surf = uSun.w > 0.5 ? mix(night, col * limb, day) : col * (0.9 + 0.1 * vz);
  if (uOpts.x > 0.5) {
    float gLon = lineCover(fLon, wLon, 1.1) * (1.0 - smoothstep(76.0, 88.0, abs(latDeg)));
    float gLat = lineCover(fLat, wLat, 1.1) * (1.0 - step(0.5, abs(latDeg / step15)) );
    float gPar = lineCover(fLat, wLat, 1.1) * step(0.5, abs(latDeg / step15));
    float eq = 1.0 - smoothstep(1.0, 2.2, abs(fLat) / max(wLat, 1e-6));
    float g = max(gLon, gPar) * 0.30;
    float fade = uSun.w > 0.5 ? (0.55 + 0.45 * day) : 1.0;
    surf = mix(surf, vec3(0.95, 0.95, 0.92), g * fade);
    surf = mix(surf, vec3(1.0, 0.84, 0.52), max(eq, gLat) * 0.78 * fade);
  }
  vec3 atmo = vec3(0.45, 0.70, 1.0);
  float rim = pow(1.0 - vz, 3.0);
  float atmoLit = uSun.w > 0.5 ? (0.30 + 0.70 * day) : 1.0;
  surf = mix(surf, atmo, rim * 0.55 * atmoLit * uOpts.z);

  // ---- space and the glow outside the limb
  vec2 px = vScreen * uView.w;
  vec3 bg = uOpts.w > 0.5 ? space(px, d.y / 3.0) : vec3(0.02, 0.025, 0.04);
  float outside = max(0.0, r - 1.0) * R;
  float halo = exp(-outside / (0.045 * R + 2.0));
  vec2 sunDir2 = normalize(uSun.xy + vec2(1e-5));
  float side = uSun.w > 0.5 ? (0.45 + 0.55 * clamp(dot(normalize(d + vec2(1e-5)), sunDir2) * 0.5 + 0.5, 0.0, 1.0)) : 0.8;
  bg += atmo * halo * 0.60 * side * uOpts.z;

  float aa = 1.0 / R;
  float inside = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, r);
  finalColor = vec4(mix(bg, surf, inside), 1.0);
}
`;

export const GLOBE_WGSL = /* wgsl */ `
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
struct GlobeUniforms {
  uView: vec4<f32>,
  uEast: vec4<f32>,
  uNorth: vec4<f32>,
  uForward: vec4<f32>,
  uSun: vec4<f32>,
  uOpts: vec4<f32>,
}
@group(0) @binding(0) var<uniform> globalUniforms: GlobalUniforms;
@group(1) @binding(0) var<uniform> localUniforms: LocalUniforms;
@group(2) @binding(0) var uMap: texture_2d<f32>;
@group(2) @binding(1) var uMapSampler: sampler;
@group(2) @binding(2) var<uniform> globeUniforms: GlobeUniforms;

struct VOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vScreen: vec2<f32>,
}

@vertex
fn mainVert(@location(0) aPosition: vec2<f32>) -> VOut {
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  var out: VOut;
  out.position = vec4<f32>((mvp * vec3<f32>(aPosition, 1.0)).xy, 0.0, 1.0);
  out.vScreen = aPosition;
  return out;
}

const PI: f32 = 3.14159265359;

fn hash12(p: vec2<f32>) -> f32 {
  var p3 = fract(vec3<f32>(p.x, p.y, p.x) * 0.1031);
  p3 = p3 + dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

fn space(px: vec2<f32>, vy: f32) -> vec3<f32> {
  var col = mix(vec3<f32>(0.010, 0.013, 0.024), vec3<f32>(0.028, 0.036, 0.062), clamp(0.5 + 0.5 * vy, 0.0, 1.0));
  let c1 = floor(px / 9.0);
  let o1 = vec2<f32>(hash12(c1 + 5.1), hash12(c1 + 8.7)) * 7.0 + 1.0;
  let s1 = step(0.93, hash12(c1));
  let b1 = hash12(c1 + 17.31);
  let q1 = px - c1 * 9.0 - o1;
  let g1 = exp(-dot(q1, q1) / 0.55);
  let c2 = floor(px / 41.0);
  let o2 = vec2<f32>(hash12(c2 + 2.3), hash12(c2 + 4.9)) * 35.0 + 3.0;
  let s2 = step(0.8, hash12(c2 + 91.7));
  let b2 = hash12(c2 + 3.17);
  let q2 = px - c2 * 41.0 - o2;
  let r2 = dot(q2, q2);
  let g2 = exp(-r2 / 1.3) + 0.12 * exp(-r2 / 14.0);
  col = col + s1 * g1 * (0.2 + 0.5 * b1 * b1) * vec3<f32>(0.82, 0.88, 1.0);
  col = col + s2 * g2 * (0.5 + 0.5 * b2) * vec3<f32>(1.0, 0.95, 0.86);
  return col;
}

fn lineCover(f: f32, w: f32, widthPx: f32) -> f32 {
  let d = abs(fract(f + 0.5) - 0.5) / max(w, 1e-6);
  return 1.0 - smoothstep(0.5 * widthPx - 0.5, 0.5 * widthPx + 0.75, d);
}

@fragment
fn mainFrag(@location(0) vScreen: vec2<f32>) -> @location(0) vec4<f32> {
  let g = globeUniforms;
  let R = g.uView.z;
  var d = (vScreen - g.uView.xy) / R;
  d.y = -d.y;
  let r = length(d);
  var dc = d;
  if (r > 1.0) { dc = d / r; }
  let vz = sqrt(max(0.0, 1.0 - dot(dc, dc)));
  let n = g.uEast.xyz * dc.x + g.uNorth.xyz * dc.y + g.uForward.xyz * vz;
  let lon = atan2(n.y, n.x);
  let lat = asin(clamp(n.z, -1.0, 1.0));
  let u = lon / (2.0 * PI) + 0.5;
  let v = 0.5 - lat / PI;
  let u2 = fract(u + 0.5);
  // Every derivative here, in uniform control flow.
  let gu1 = vec2<f32>(dpdx(u), dpdy(u));
  let gu2 = vec2<f32>(dpdx(u2), dpdy(u2));
  let gu = select(gu1, gu2, abs(gu2.x) + abs(gu2.y) < abs(gu1.x) + abs(gu1.y));
  let gv = vec2<f32>(dpdx(v), dpdy(v));
  let tex = textureSampleGrad(uMap, uMapSampler, vec2<f32>(u, v), vec2<f32>(gu.x, gv.x), vec2<f32>(gu.y, gv.y));

  let step15 = max(g.uOpts.y, 1.0);
  let lonDeg = lon * 180.0 / PI;
  let latDeg = lat * 180.0 / PI;
  let fLon = lonDeg / step15;
  let fLon2 = fract(lonDeg / 360.0 + 0.5) * 360.0 / step15;
  let wLon = min(fwidth(fLon), fwidth(fLon2));
  let fLat = latDeg / step15;
  let wLat = fwidth(fLat);

  var col = select(vec3<f32>(0.0), tex.rgb / max(tex.a, 1e-4), tex.a > 0.0);
  let nv = vec3<f32>(dc, vz);
  let lit = dot(nv, normalize(g.uSun.xyz));
  let day = smoothstep(-0.22, 0.28, lit);
  let limb = 0.80 + 0.20 * vz;
  let night = col * vec3<f32>(0.42, 0.50, 0.78) * 0.30;
  var surf = select(col * (0.9 + 0.1 * vz), mix(night, col * limb, day), g.uSun.w > 0.5);
  let fade = select(1.0, 0.55 + 0.45 * day, g.uSun.w > 0.5);
  let gLon = lineCover(fLon, wLon, 1.1) * (1.0 - smoothstep(76.0, 88.0, abs(latDeg)));
  let onEq = 1.0 - step(0.5, abs(latDeg / step15));
  let gLat = lineCover(fLat, wLat, 1.1) * onEq;
  let gPar = lineCover(fLat, wLat, 1.1) * (1.0 - onEq);
  let eq = 1.0 - smoothstep(1.0, 2.2, abs(fLat) / max(wLat, 1e-6));
  let grat = select(0.0, 1.0, g.uOpts.x > 0.5);
  surf = mix(surf, vec3<f32>(0.95, 0.95, 0.92), max(gLon, gPar) * 0.30 * fade * grat);
  surf = mix(surf, vec3<f32>(1.0, 0.84, 0.52), max(eq, gLat) * 0.78 * fade * grat);
  let atmo = vec3<f32>(0.45, 0.70, 1.0);
  let rim = pow(1.0 - vz, 3.0);
  let atmoLit = select(1.0, 0.30 + 0.70 * day, g.uSun.w > 0.5);
  surf = mix(surf, atmo, rim * 0.55 * atmoLit * g.uOpts.z);

  let px = vScreen * g.uView.w;
  var bg = select(vec3<f32>(0.02, 0.025, 0.04), space(px, d.y / 3.0), g.uOpts.w > 0.5);
  let outside = max(0.0, r - 1.0) * R;
  let halo = exp(-outside / (0.045 * R + 2.0));
  let sunDir2 = normalize(g.uSun.xy + vec2<f32>(1e-5));
  let side = select(0.8, 0.45 + 0.55 * clamp(dot(normalize(d + vec2<f32>(1e-5)), sunDir2) * 0.5 + 0.5, 0.0, 1.0), g.uSun.w > 0.5);
  bg = bg + atmo * halo * 0.60 * side * g.uOpts.z;

  let aa = 1.0 / R;
  let inside = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, r);
  return vec4<f32>(mix(bg, surf, inside), 1.0);
}
`;

/** The default view-space sun: upper left, mostly in front (the terminator near the right limb). */
export const GLOBE_SUN: readonly [number, number, number] = [-0.42, 0.36, 0.83];
