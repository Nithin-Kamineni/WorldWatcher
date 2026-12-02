/** Plan 12 S9: seamless zoom on the Atlas page - pure maths, no Pixi, no React (`seamless.test.ts`).
 *
 * The page's map (the TOP) and its detail maps, their detail maps and so on form a tree. Each
 * child sits in its parent through an axis-aligned affine `toParent` (parent px = a * child px +
 * t, per axis): its crop rect, or - for a child of a globe (Plan 12 S5 frame) - the frame's local
 * linearisation at its centre (the parent's equirect is wider by 1 / cos(lat) than the child's
 * true shape, so `ax != ay` there).
 *
 * THE CAMERA IS RE-ROOTED. World to town is ~1:5,000, past what 32-bit GPU maths can place, so the
 * camera is never kept in the top map's px: it is kept in the px of the ROOT - the deepest map
 * that has fully faded in under the centre of the screen - and every map is placed on screen from
 * that in double precision (`screenOf`). Re-rooting (`rerootView`) changes the numbers, never the
 * picture. The camera may be anisotropic (`aspect` = x stretch) after entering a globe child:
 * the child is then drawn as wide as it is on its parent, so nothing jumps at the hand-over.
 *
 * Crossfade (`fadeIn`): a child fades in over ONE zoom step (2x) as its parent's render runs out
 * of pixels - from 0.5 to 1 screen px per parent render px. Its tiles are asked for from 0.25
 * (`PREFETCH_AT`), so by the time it crosses over there is always something to draw, and let go
 * below 0.125 (`RELEASE_AT`, hysteresis) - only the levels on screen hold tiles.
 *
 * Fly (`flyPath`): van Wijk & Nuij's optimal path ("Smooth and efficient zooming and panning",
 * 2003) - zoom out just enough to see both ends, then in - computed in TOP px. */
import { frameChildToParent, type GlobeFrame } from '../../editor/core/atlas/geoFrame';

export interface Size {
  width: number;
  height: number;
}

/** parent = (ax * u + tx, ay * v + ty) for a child point (u, v). */
export interface Affine {
  ax: number;
  ay: number;
  tx: number;
  ty: number;
}

export const IDENTITY_AFFINE: Affine = { ax: 1, ay: 1, tx: 0, ty: 0 };

/** The re-rooted camera: screen = (u * scale * aspect + x, v * scale + y) for a ROOT point. */
export interface SeamCamera {
  scale: number;
  /** x stretch (1 = square px). */
  aspect: number;
  x: number;
  y: number;
}

/** Where a map's px land on screen: screen = (u * sx + x, v * sy + y). */
export interface ScreenPlacement {
  sx: number;
  sy: number;
  x: number;
  y: number;
}

export const applyAffine = (a: Affine, u: number, v: number) => ({ x: a.ax * u + a.tx, y: a.ay * v + a.ty });

/** outer ∘ inner: first `inner`, then `outer`. */
export function compose(outer: Affine, inner: Affine): Affine {
  return { ax: outer.ax * inner.ax, ay: outer.ay * inner.ay, tx: outer.ax * inner.tx + outer.tx, ty: outer.ay * inner.ty + outer.ty };
}

export function invert(a: Affine): Affine {
  return { ax: 1 / a.ax, ay: 1 / a.ay, tx: -a.tx / a.ax, ty: -a.ty / a.ay };
}

/** A child's place in its parent: its frame (globe child) or its rect. Null when it has neither
 * (a detail map made without a crop) - such a child cannot be zoomed into, only opened. */
export function placementOf(child: Size, rect: { x: number; y: number; width: number; height: number } | null | undefined, frame?: GlobeFrame | null): Affine | null {
  if (!(child.width > 0) || !(child.height > 0)) return null;
  if (frame && frame.kind === 'globe') {
    const w = frame.childWidth;
    const h = frame.childHeight;
    // The frame's linearisation at the centre: one child px east / south, in parent px.
    const c = frameChildToParent(frame, w / 2, h / 2);
    const e = frameChildToParent(frame, w / 2 + 1, h / 2);
    const s = frameChildToParent(frame, w / 2, h / 2 + 1);
    // The child canvas may be stored at a different size than the frame was made for.
    const kx = w / child.width;
    const ky = h / child.height;
    const ax = (e.x - c.x) * kx;
    const ay = (s.y - c.y) * ky;
    if (!(ax > 0) || !(ay > 0) || !Number.isFinite(ax + ay)) return null;
    return { ax, ay, tx: c.x - ax * (child.width / 2), ty: c.y - ay * (child.height / 2) };
  }
  if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;
  return { ax: rect.width / child.width, ay: rect.height / child.height, tx: rect.x, ty: rect.y };
}

/** Same picture, new root: `a` maps NEW-root px to OLD-root px. */
export function rerootView(cam: SeamCamera, a: Affine): SeamCamera {
  const sx = cam.scale * cam.aspect;
  return { scale: cam.scale * a.ay, aspect: (cam.aspect * a.ax) / a.ay, x: a.tx * sx + cam.x, y: a.ty * cam.scale + cam.y };
}

/** Where a map lands on screen, given the camera and the map -> root affine. */
export function screenOf(cam: SeamCamera, toRoot: Affine): ScreenPlacement {
  const sx = cam.scale * cam.aspect;
  return { sx: sx * toRoot.ax, sy: cam.scale * toRoot.ay, x: sx * toRoot.tx + cam.x, y: cam.scale * toRoot.ty + cam.y };
}

/** The camera that puts `p` (root px) at the viewport centre. */
export function centreCamera(p: { x: number; y: number }, scale: number, aspect: number, viewport: Size): SeamCamera {
  return { scale, aspect, x: viewport.width / 2 - p.x * scale * aspect, y: viewport.height / 2 - p.y * scale };
}

/** The root point under the viewport centre. */
export function cameraCentre(cam: SeamCamera, viewport: Size): { x: number; y: number } {
  return { x: (viewport.width / 2 - cam.x) / (cam.scale * cam.aspect), y: (viewport.height / 2 - cam.y) / cam.scale };
}

/** Zoom by `factor` about a screen point. */
export function zoomCameraAt(cam: SeamCamera, factor: number, at: { x: number; y: number }): SeamCamera {
  return { scale: cam.scale * factor, aspect: cam.aspect, x: at.x - (at.x - cam.x) * factor, y: at.y - (at.y - cam.y) * factor };
}

/** Screen px per map px (geometric mean of the two axes). */
export const screenPerPx = (p: ScreenPlacement) => Math.sqrt(p.sx * p.sy);

/** A child fades in from FADE_FROM to FADE_TO screen px per parent RENDER px (one zoom step). */
export const FADE_FROM = 0.5;
export const FADE_TO = 1;
export const PREFETCH_AT = 0.25;
export const RELEASE_AT = 0.125;

/** 0..1 smoothstep over the fade octave (log scale). */
export function fadeIn(parentDensity: number): number {
  if (!(parentDensity > 0)) return 0;
  const t = Math.max(0, Math.min(1, Math.log2(parentDensity / FADE_FROM) / Math.log2(FADE_TO / FADE_FROM)));
  return t * t * (3 - 2 * t);
}

/** A map's rect on screen intersects the viewport (with `margin` screen px). */
export function onScreen(world: Size, p: ScreenPlacement, viewport: Size, margin = 0): boolean {
  const x0 = p.x;
  const y0 = p.y;
  const x1 = p.x + world.width * p.sx;
  const y1 = p.y + world.height * p.sy;
  return x1 >= -margin && y1 >= -margin && x0 <= viewport.width + margin && y0 <= viewport.height + margin;
}

export function containsScreenPoint(world: Size, p: ScreenPlacement, sx: number, sy: number): boolean {
  return sx >= p.x && sy >= p.y && sx <= p.x + world.width * p.sx && sy <= p.y + world.height * p.sy;
}

// ------------------------------------------------------------------------------------- the tree

export interface SeamNode {
  id: string;
  name: string;
  parentId: string | null;
  /** Canvas size (the px pins and children are stored in). */
  world: Size;
  /** child -> parent; identity for the top. */
  toParent: Affine;
  /** The published render's size (its px are what "detail" is measured in); null = not published. */
  render: Size | null;
}

/** Ids from `id` up to the top (inclusive both ends). */
export function pathUp(nodes: ReadonlyMap<string, SeamNode>, id: string): string[] {
  const out: string[] = [];
  let cur = nodes.get(id);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.push(cur.id);
    cur = cur.parentId ? nodes.get(cur.parentId) : undefined;
  }
  return out;
}

/** Map px -> top px. */
export function toTop(nodes: ReadonlyMap<string, SeamNode>, id: string): Affine {
  let a = IDENTITY_AFFINE;
  for (const nid of pathUp(nodes, id)) a = compose(nodes.get(nid)!.toParent, a);
  return a;
}

/** `from` px -> `to` px (both in the tree). */
export function relative(nodes: ReadonlyMap<string, SeamNode>, from: string, to: string): Affine {
  return compose(invert(toTop(nodes, to)), toTop(nodes, from));
}

/** Screen px per RENDER px of a node (its world px when it has no render). */
export function renderDensity(node: SeamNode, p: ScreenPlacement): number {
  const k = node.render ? node.world.width / Math.max(1, node.render.width) : 1;
  return screenPerPx(p) * k;
}

export interface StackEntry {
  id: string;
  depth: number;
  placement: ScreenPlacement;
  /** The fade (0..1) - 1 for the root and its ancestors. Not yet gated by "tiles loaded". */
  alpha: number;
  /** Its parent's render density (screen px per parent render px); Infinity for the top. */
  parentDensity: number;
  onScreen: boolean;
}

/** Every node of the tree placed for this camera, parents first. */
export function evaluateStack(nodes: ReadonlyMap<string, SeamNode>, rootId: string, cam: SeamCamera, viewport: Size): StackEntry[] {
  const rootToTop = toTop(nodes, rootId);
  const topToRoot = invert(rootToTop);
  const kids = new Map<string | null, SeamNode[]>();
  for (const n of nodes.values()) {
    const k = n.parentId && nodes.has(n.parentId) ? n.parentId : null;
    const list = kids.get(k);
    if (list) list.push(n);
    else kids.set(k, [n]);
  }
  const ancestors = new Set(pathUp(nodes, rootId));
  const out: StackEntry[] = [];
  const visit = (n: SeamNode, depth: number, nodeToTop: Affine, parentDensity: number) => {
    const placement = screenOf(cam, compose(topToRoot, nodeToTop));
    const alpha = ancestors.has(n.id) || depth === 0 ? 1 : fadeIn(parentDensity);
    const vis = onScreen(n.world, placement, viewport);
    out.push({ id: n.id, depth, placement, alpha, parentDensity, onScreen: vis });
    const density = renderDensity(n, placement);
    for (const c of (kids.get(n.id) ?? []).slice().sort((a, b) => (a.id < b.id ? -1 : 1))) visit(c, depth + 1, compose(nodeToTop, c.toParent), density);
  };
  for (const top of kids.get(null) ?? []) visit(top, 0, IDENTITY_AFFINE, Infinity);
  return out;
}

/** Enter a child at this fade, leave it below LEAVE (hysteresis, so a zoom resting on the
 * threshold doesn't flip the pins back and forth). */
export const ENTER_AT = 0.6;
export const LEAVE_AT = 0.35;

/** The root: the deepest map under the viewport centre whose fade (and every ancestor's) is past
 * the threshold and whose tiles are on screen (`ready`). Keeps `current` while it still holds. */
export function pickRoot(nodes: ReadonlyMap<string, SeamNode>, stack: readonly StackEntry[], current: string, viewport: Size, ready: (id: string) => boolean): string {
  const byId = new Map(stack.map((e) => [e.id, e]));
  const cx = viewport.width / 2;
  const cy = viewport.height / 2;
  const holds = (id: string, at: number): boolean => {
    for (const nid of pathUp(nodes, id)) {
      const e = byId.get(nid);
      const n = nodes.get(nid);
      if (!e || !n) return false;
      if (e.depth > 0 && (fadeIn(e.parentDensity) < at || !ready(nid))) return false;
      if (!containsScreenPoint(n.world, e.placement, cx, cy)) return false;
    }
    return true;
  };
  let best = holds(current, LEAVE_AT) ? current : (stack.find((e) => e.depth === 0)?.id ?? current);
  let bestDepth = byId.get(best)?.depth ?? 0;
  if (best !== current && !holds(best, LEAVE_AT)) {
    // Fell out of the current branch: the deepest ancestor of it that still holds.
    for (const nid of pathUp(nodes, current)) {
      if (holds(nid, LEAVE_AT)) {
        best = nid;
        bestDepth = byId.get(nid)?.depth ?? 0;
        break;
      }
    }
  }
  for (const e of stack) if (e.depth > bestDepth && holds(e.id, ENTER_AT)) {
    best = e.id;
    bestDepth = e.depth;
  }
  return best;
}

// ------------------------------------------------------------------------------------- limits

/** Deepest zoom: `maxPerPx` screen px per px of the deepest published map on screen. */
export function maxScale(nodes: ReadonlyMap<string, SeamNode>, stack: readonly StackEntry[], rootId: string, maxPerPx = 4): number {
  let best = maxPerPx;
  const rootTop = toTop(nodes, rootId);
  for (const e of stack) {
    const n = nodes.get(e.id);
    if (!n || !e.onScreen || (!n.render && e.id !== rootId)) continue;
    // Screen px per node px = scale * (node -> root ay); keep it <= maxPerPx.
    const rel = compose(invert(rootTop), toTop(nodes, e.id));
    best = Math.max(best, maxPerPx / rel.ay);
  }
  return best;
}

/** Keep at least `keep` screen px of the TOP map on screen (in root camera terms). */
export function clampToTop(nodes: ReadonlyMap<string, SeamNode>, topId: string, rootId: string, cam: SeamCamera, viewport: Size, keep = 80): SeamCamera {
  const top = nodes.get(topId);
  if (!top) return cam;
  const p = screenOf(cam, relative(nodes, topId, rootId));
  const w = top.world.width * p.sx;
  const h = top.world.height * p.sy;
  const dx = Math.min(viewport.width - keep, Math.max(keep - w, p.x)) - p.x;
  const dy = Math.min(viewport.height - keep, Math.max(keep - h, p.y)) - p.y;
  return dx === 0 && dy === 0 ? cam : { ...cam, x: cam.x + dx, y: cam.y + dy };
}

/** The top-px camera that frames a node (its whole rect, `margin` screen px round it). */
export function frameNode(nodes: ReadonlyMap<string, SeamNode>, id: string, viewport: Size, margin = 24): { cx: number; cy: number; scale: number } | null {
  const n = nodes.get(id);
  if (!n) return null;
  const a = toTop(nodes, id);
  const w = n.world.width * a.ax;
  const h = n.world.height * a.ay;
  const scale = Math.min(Math.max(1, viewport.width - margin * 2) / w, Math.max(1, viewport.height - margin * 2) / h);
  return { cx: a.tx + w / 2, cy: a.ty + h / 2, scale };
}

// ------------------------------------------------------------------------------------- fly

export interface FlyEnd {
  /** Centre, top px. */
  cx: number;
  cy: number;
  /** Screen px per top px. */
  scale: number;
}

const RHO = 1.42;

/** van Wijk & Nuij: returns the path (t in 0..1 -> view) and its length `S` (seconds ~ S / V). */
export function flyPath(a: FlyEnd, b: FlyEnd, viewportWidth: number): { at: (t: number) => FlyEnd; S: number } {
  const W = Math.max(1, viewportWidth);
  const w0 = W / a.scale;
  const w1 = W / b.scale;
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const u1 = Math.hypot(dx, dy);
  const r2 = RHO * RHO;
  if (u1 < 1e-9 * Math.max(w0, w1)) {
    const S = Math.abs(Math.log(w1 / w0)) / RHO;
    return {
      S,
      at: (t) => {
        const w = w0 * Math.exp(Math.log(w1 / w0) * t);
        return { cx: a.cx + dx * t, cy: a.cy + dy * t, scale: W / w };
      },
    };
  }
  const b0 = (w1 * w1 - w0 * w0 + r2 * r2 * u1 * u1) / (2 * w0 * r2 * u1);
  const b1 = (w1 * w1 - w0 * w0 - r2 * r2 * u1 * u1) / (2 * w1 * r2 * u1);
  const r0 = Math.log(-b0 + Math.sqrt(b0 * b0 + 1));
  const r1 = Math.log(-b1 + Math.sqrt(b1 * b1 + 1));
  const S = (r1 - r0) / RHO;
  return {
    S,
    at: (t) => {
      if (t >= 1) return { ...b };
      const s = S * t;
      const u = (w0 / r2) * (Math.cosh(r0) * Math.tanh(RHO * s + r0) - Math.sinh(r0));
      const w = (w0 * Math.cosh(r0)) / Math.cosh(RHO * s + r0);
      const k = u / u1;
      return { cx: a.cx + dx * k, cy: a.cy + dy * k, scale: W / w };
    },
  };
}

/** Flight time: ~0.5 s for a short hop, up to 2.6 s for world-to-town. */
export const flyDurationMs = (S: number) => Math.max(450, Math.min(2600, 420 + S * 330));

/** A top-px view as the root camera (top cameras are square: aspect 1 in top px). */
export function topViewToCamera(nodes: ReadonlyMap<string, SeamNode>, topId: string, rootId: string, v: FlyEnd, viewport: Size): SeamCamera {
  const top = centreCamera({ x: v.cx, y: v.cy }, v.scale, 1, viewport);
  return rootId === topId ? top : rerootView(top, relative(nodes, rootId, topId));
}

/** The root camera as a top-px view. */
export function cameraToTopView(nodes: ReadonlyMap<string, SeamNode>, topId: string, rootId: string, cam: SeamCamera, viewport: Size): FlyEnd {
  const t = rootId === topId ? cam : rerootView(cam, relative(nodes, topId, rootId));
  const c = cameraCentre(t, viewport);
  return { cx: c.x, cy: c.y, scale: t.scale };
}

// ------------------------------------------------------------------------------------- ladder

export interface LadderRungData {
  id: string;
  name: string;
  state: 'above' | 'current' | 'fading' | 'below';
}

/** The zoom ladder: the chain top -> root, then the deeper map under the centre (fading in, or one
 * you could zoom into). `fade` is that map's fade (0 for 'below'). */
export function ladderRungs(nodes: ReadonlyMap<string, SeamNode>, stack: readonly StackEntry[], rootId: string, viewport: Size): { rungs: LadderRungData[]; fade: number } {
  const chain = pathUp(nodes, rootId).reverse();
  const rungs: LadderRungData[] = chain.map((id) => ({ id, name: nodes.get(id)?.name ?? '', state: id === rootId ? 'current' : 'above' }));
  const rootDepth = chain.length - 1;
  const cx = viewport.width / 2;
  const cy = viewport.height / 2;
  // The most faded-in detail map on screen (you may be zooming at the edge of the screen); with
  // none fading, the one under the centre.
  let next: StackEntry | null = null;
  let nextCentred = false;
  for (const e of stack) {
    const n = nodes.get(e.id);
    if (!n || e.depth !== rootDepth + 1 || n.parentId !== rootId || !n.render || !e.onScreen) continue;
    const centred = containsScreenPoint(n.world, e.placement, cx, cy);
    if (e.alpha <= 0.001 && !centred) continue;
    if (!next || e.alpha > next.alpha + 1e-6 || (Math.abs(e.alpha - next.alpha) <= 1e-6 && centred && !nextCentred)) {
      next = e;
      nextCentred = centred;
    }
  }
  let fade = 0;
  if (next) {
    const n = nodes.get(next.id)!;
    fade = next.alpha;
    rungs.push({ id: n.id, name: n.name, state: next.alpha > 0.001 ? 'fading' : 'below' });
  }
  return { rungs, fade };
}
