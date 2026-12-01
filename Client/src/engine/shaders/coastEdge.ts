/** The land / sea edge for paint layers clipped to land or water (Phase 3): colourPaint.ts and
 * splat.ts both include these snippets, so a tint and a material stop on the SAME coastline the
 * terrain shader draws (terrain.ts main(): mask offset / mask gradient + the same value noise -
 * kept verbatim; change one, change both).
 *
 *   coastDistance(land, uv, world, wrapW)  signed distance in world px to the drawn coast, + = land.
 *                                   `land` is the 512² R8 land tile under the quad (1:2), `uv` the
 *                                   quad's 0..1 uv over it, `wrapW` the look group's uParams2.w.
 *   coastNoiseW(world, cell, off, wrapW)  Plan/10 GLB7: value noise at world / cell + off whose
 *                                   lattice wraps in x on a globe map (`wrapW` = the canvas width in
 *                                   world px; the cell is snapped - both axes, so it stays square -
 *                                   so W is a whole number of cells). wrapW 0 = flat = exactly
 *                                   coastNoise(world / cell + off).
 *   coastWrapSize(size, wrapW)      a texture / pattern repeat in world px snapped the same way, so
 *                                   W is a whole number of repeats (unchanged when flat).
 *   coastClip(d, px, tgt, w, a)     what the layer keeps: tgt 0 all / 1 land / 2 water; the land
 *                                   outline (width w world px, alpha a - the look group's
 *                                   uParams2.x / uOutline.a) fades it out, so the outline reads
 *                                   as drawn after the paint. TS mirror: paint/splat.ts targetClip.
 *
 * Names are coast*-prefixed so they never collide with a host shader's own noise (WGSL has no
 * overloading). The WGSL samples with textureSampleLevel (the land tiles have no mips, so level 0
 * is what implicit sampling gives) so it is legal anywhere, including after a discard. Call
 * fwidth in the host's uniform control flow and pass it in as `px`. */

export const COAST_EDGE_GLSL = /* glsl */ `
float coastHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float coastNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(coastHash(i), coastHash(i + vec2(1.0, 0.0)), u.x), mix(coastHash(i + vec2(0.0, 1.0)), coastHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float coastNoiseP(vec2 p, float period) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float x0 = i.x - period * floor((i.x + 0.5) / period); // +0.5: i.x is whole, the GPU divide may round down
  float x1 = x0 + 1.0 >= period ? 0.0 : x0 + 1.0;
  return mix(mix(coastHash(vec2(x0, i.y)), coastHash(vec2(x1, i.y)), u.x), mix(coastHash(vec2(x0, i.y + 1.0)), coastHash(vec2(x1, i.y + 1.0)), u.x), u.y);
}
float coastNoiseW(vec2 world, float cell, vec2 off, float wrapW) {
  if (wrapW <= 0.0) return coastNoise(world / cell + off);
  float n = max(1.0, floor(wrapW / cell + 0.5));
  return coastNoiseP(world * (n / wrapW) + off, n);
}
float coastWrapSize(float size, float wrapW) {
  return wrapW > 0.0 ? wrapW / max(1.0, floor(wrapW / size + 0.5)) : size;
}
float coastDistance(sampler2D land, vec2 uv, vec2 world, float wrapW) {
  float m = texture(land, uv).r;
  float tx = 1.0 / 512.0;
  float gx = abs(texture(land, uv + vec2(tx, 0.0)).r - m) + abs(m - texture(land, uv - vec2(tx, 0.0)).r);
  float gy = abs(texture(land, uv + vec2(0.0, tx)).r - m) + abs(m - texture(land, uv - vec2(0.0, tx)).r);
  float n = coastNoiseW(world, 48.0, vec2(0.0), wrapW) * 0.6 + coastNoiseW(world, 13.0, vec2(0.0), wrapW) * 0.4;
  float noiseOff = (n - 0.5) * 56.0;
  float g = max(length(vec2(gx, gy)) * 0.25, 0.0001);
  return (m - 0.5) / g + noiseOff;
}
float coastClip(float dWorld, float pxWorld, float tgt, float outlineW, float outlineA) {
  if (tgt < 0.5) return 1.0;
  float land = smoothstep(-0.7 * pxWorld, 0.7 * pxWorld, dWorld);
  float halfW = max(outlineW * 0.5, pxWorld * 0.75);
  float edge = (1.0 - smoothstep(halfW, halfW + pxWorld, abs(dWorld))) * step(0.001, outlineW) * outlineA;
  return (tgt < 1.5 ? land : 1.0 - land) * (1.0 - edge);
}
`;

export const COAST_EDGE_WGSL = /* wgsl */ `
fn coastHash(q: vec2<f32>) -> f32 {
  var p = fract(q * vec2<f32>(123.34, 456.21));
  p = p + dot(p, p + 45.32);
  return fract(p.x * p.y);
}
fn coastNoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(coastHash(i), coastHash(i + vec2<f32>(1.0, 0.0)), u.x), mix(coastHash(i + vec2<f32>(0.0, 1.0)), coastHash(i + vec2<f32>(1.0, 1.0)), u.x), u.y);
}
fn coastNoiseP(p: vec2<f32>, period: f32) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let x0 = i.x - period * floor((i.x + 0.5) / period);
  let x1 = select(x0 + 1.0, 0.0, x0 + 1.0 >= period);
  return mix(mix(coastHash(vec2<f32>(x0, i.y)), coastHash(vec2<f32>(x1, i.y)), u.x), mix(coastHash(vec2<f32>(x0, i.y + 1.0)), coastHash(vec2<f32>(x1, i.y + 1.0)), u.x), u.y);
}
fn coastNoiseW(world: vec2<f32>, cell: f32, off: vec2<f32>, wrapW: f32) -> f32 {
  if (wrapW <= 0.0) { return coastNoise(world / cell + off); }
  let n = max(1.0, floor(wrapW / cell + 0.5));
  return coastNoiseP(world * (n / wrapW) + off, n);
}
fn coastWrapSize(size: f32, wrapW: f32) -> f32 {
  return select(size, wrapW / max(1.0, floor(wrapW / size + 0.5)), wrapW > 0.0);
}
fn coastDistance(land: texture_2d<f32>, smp: sampler, uv: vec2<f32>, world: vec2<f32>, wrapW: f32) -> f32 {
  let m = textureSampleLevel(land, smp, uv, 0.0).r;
  let tx = 1.0 / 512.0;
  let gx = abs(textureSampleLevel(land, smp, uv + vec2<f32>(tx, 0.0), 0.0).r - m) + abs(m - textureSampleLevel(land, smp, uv - vec2<f32>(tx, 0.0), 0.0).r);
  let gy = abs(textureSampleLevel(land, smp, uv + vec2<f32>(0.0, tx), 0.0).r - m) + abs(m - textureSampleLevel(land, smp, uv - vec2<f32>(0.0, tx), 0.0).r);
  let n = coastNoiseW(world, 48.0, vec2<f32>(0.0), wrapW) * 0.6 + coastNoiseW(world, 13.0, vec2<f32>(0.0), wrapW) * 0.4;
  let noiseOff = (n - 0.5) * 56.0;
  let g = max(length(vec2<f32>(gx, gy)) * 0.25, 0.0001);
  return (m - 0.5) / g + noiseOff;
}
fn coastClip(dWorld: f32, pxWorld: f32, tgt: f32, outlineW: f32, outlineA: f32) -> f32 {
  let land = smoothstep(-0.7 * pxWorld, 0.7 * pxWorld, dWorld);
  let halfW = max(outlineW * 0.5, pxWorld * 0.75);
  let edge = (1.0 - smoothstep(halfW, halfW + pxWorld, abs(dWorld))) * step(0.001, outlineW) * outlineA;
  let side = select(1.0 - land, land, tgt < 1.5);
  return select(side * (1.0 - edge), 1.0, tgt < 0.5);
}
`;

/** The shared theme group's WGSL layout (TerrainLook's lookUniforms; must match its order). */
export const LOOK_UNIFORMS_WGSL = /* wgsl */ `
struct LookUniforms {
  uCoast: vec4<f32>,
  uGlowColour: vec4<f32>,
  uOutline: vec4<f32>,
  uWaterHsv: vec4<f32>,
  uWaterFlat: vec4<f32>,
  uGroundTint: vec4<f32>,
  uGroundFlat: vec4<f32>,
  uTexInfo: vec4<f32>,
  uPatternInfo: vec4<f32>,
  uParams: vec4<f32>,
  uParams2: vec4<f32>,
  uDepth: vec4<f32>,
  uDepthShallow: vec4<f32>,
  uDepthDeep: vec4<f32>,
}
`;
