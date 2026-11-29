/** Map grid shader (Phase 6, editor/render/GridRenderer.ts): ONE quad over the whole canvas; every
 * fragment computes its distance to the nearest grid line in world (image) px and anti-aliases it
 * with fwidth, so the grid is crisp at every zoom without regenerating any geometry on a camera
 * move. The CPU twin (and the lattice definition) is editor/core/overlay/grid.ts
 * `distanceToGridLine` / `gridShaderParams` - keep them in step.
 *
 * uKind: 0 none, 1 square, 2 pointy-top hex, 3 flat-top hex. uOrigin: square = the offset; hex =
 * cell (0, 0)'s centre. uSize: square side / hex flat-to-flat width. uLineWidth: image px; the
 * line never gets thinner than ~1 screen px, and a grid whose cells shrink under ~4 screen px
 * fades out instead of turning into moire. Premultiplied output.
 * GLSL must start with `#version 300 es` - see coast.ts for why. */

export const GRID_GL_VERTEX = /* glsl */ `#version 300 es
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

export const GRID_GL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vWorld;
out vec4 finalColor;
uniform float uKind;
uniform float uSize;
uniform vec2 uOrigin;
uniform float uLineWidth;
uniform vec4 uColour;

vec2 wrapMod(vec2 v, vec2 m) { return v - m * floor(v / m); }

float lineDistance(vec2 world) {
  vec2 p = world - uOrigin;
  float s = uSize;
  if (uKind < 1.5) {
    vec2 f = abs(fract(p / s + 0.5) - 0.5) * s;
    return min(f.x, f.y);
  }
  // Hexes, worked in pointy-top space (flat swaps the axes).
  vec2 u = uKind > 2.5 ? p.yx : p;
  float R = s / 1.7320508;
  vec2 per = vec2(s, 3.0 * R);
  vec2 a = wrapMod(u + 0.5 * per, per) - 0.5 * per;
  vec2 b = wrapMod(u, per) - 0.5 * per;
  vec2 l = dot(a, a) <= dot(b, b) ? a : b;
  float m = max(abs(l.x), 0.5 * abs(l.x) + 0.8660254 * abs(l.y));
  return abs(0.5 * s - m);
}

void main() {
  if (uKind < 0.5) discard;
  // World px per screen px here (the export renders at 1:1, the screen at any zoom).
  vec2 fw = fwidth(vWorld);
  float px = max(max(fw.x, fw.y), 1e-6);
  float d = lineDistance(vWorld);
  float hw = max(0.5 * uLineWidth, 0.5 * px);
  float cov = 1.0 - smoothstep(hw - 0.5 * px, hw + 0.5 * px, d);
  cov = max(cov, 0.0);
  // Cells under ~4 screen px fade out (no moire when zoomed far out).
  cov *= smoothstep(2.0, 6.0, uSize / px);
  float alpha = cov * uColour.a;
  if (alpha <= 0.0) discard;
  finalColor = vec4(uColour.rgb * alpha, alpha);
}
`;

export const GRID_WGSL = /* wgsl */ `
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
struct GridUniforms {
  uKind: f32,
  uSize: f32,
  uOrigin: vec2<f32>,
  uLineWidth: f32,
  uColour: vec4<f32>,
}
@group(0) @binding(0) var<uniform> globalUniforms: GlobalUniforms;
@group(1) @binding(0) var<uniform> localUniforms: LocalUniforms;
@group(2) @binding(0) var<uniform> gridUniforms: GridUniforms;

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

fn wrapMod(v: vec2<f32>, m: vec2<f32>) -> vec2<f32> { return v - m * floor(v / m); }

fn lineDistance(world: vec2<f32>) -> f32 {
  let p = world - gridUniforms.uOrigin;
  let s = gridUniforms.uSize;
  if (gridUniforms.uKind < 1.5) {
    let f = abs(fract(p / s + 0.5) - 0.5) * s;
    return min(f.x, f.y);
  }
  var u = p;
  if (gridUniforms.uKind > 2.5) { u = p.yx; }
  let R = s / 1.7320508;
  let per = vec2<f32>(s, 3.0 * R);
  let a = wrapMod(u + 0.5 * per, per) - 0.5 * per;
  let b = wrapMod(u, per) - 0.5 * per;
  var l = b;
  if (dot(a, a) <= dot(b, b)) { l = a; }
  let m = max(abs(l.x), 0.5 * abs(l.x) + 0.8660254 * abs(l.y));
  return abs(0.5 * s - m);
}

@fragment
fn mainFrag(@location(0) vWorld: vec2<f32>) -> @location(0) vec4<f32> {
  // Derivatives first, in uniform control flow (WGSL requires it).
  let fw = fwidth(vWorld);
  let px = max(max(fw.x, fw.y), 1e-6);
  if (gridUniforms.uKind < 0.5) { return vec4<f32>(0.0); }
  let d = lineDistance(vWorld);
  let lw = gridUniforms.uLineWidth;
  let hw = max(0.5 * lw, 0.5 * px);
  var cov = 1.0 - smoothstep(hw - 0.5 * px, hw + 0.5 * px, d);
  cov = max(cov, 0.0);
  cov = cov * smoothstep(2.0, 6.0, gridUniforms.uSize / px);
  let alpha = cov * gridUniforms.uColour.a;
  return vec4<f32>(gridUniforms.uColour.rgb * alpha, alpha);
}
`;
