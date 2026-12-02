import { describe, expect, it } from 'vitest';
import { makeGlobeFrame, frameChildToParent } from '../../editor/core/atlas/geoFrame';
import {
  applyAffine,
  cameraToTopView,
  centreCamera,
  compose,
  evaluateStack,
  fadeIn,
  flyPath,
  frameNode,
  invert,
  ladderRungs,
  maxScale,
  pickRoot,
  placementOf,
  relative,
  rerootView,
  screenOf,
  topViewToCamera,
  type SeamCamera,
  type SeamNode,
} from './seamless';

const VP = { width: 1600, height: 900 };

/** World 8192x4096 -> kingdom (crop 512x512 at (4000, 2000), 8192² canvas) -> town (crop 256² at
 * (4000, 4000) of the kingdom, 4096² canvas). World to town = 1:512 per px. */
function tree(): Map<string, SeamNode> {
  const world: SeamNode = { id: 'w', name: 'World', parentId: null, world: { width: 8192, height: 4096 }, toParent: { ax: 1, ay: 1, tx: 0, ty: 0 }, render: { width: 8192, height: 4096 } };
  const kingdom: SeamNode = { id: 'k', name: 'Varn', parentId: 'w', world: { width: 8192, height: 8192 }, toParent: placementOf({ width: 8192, height: 8192 }, { x: 4000, y: 2000, width: 512, height: 512 })!, render: { width: 8192, height: 8192 } };
  const town: SeamNode = { id: 't', name: 'Saltmere', parentId: 'k', world: { width: 4096, height: 4096 }, toParent: placementOf({ width: 4096, height: 4096 }, { x: 4000, y: 4000, width: 256, height: 256 })!, render: { width: 4096, height: 4096 } };
  return new Map([world, kingdom, town].map((n) => [n.id, n]));
}

describe('affines', () => {
  it('compose / invert round-trip', () => {
    const a = { ax: 2, ay: 3, tx: 5, ty: -7 };
    const b = { ax: 0.5, ay: 0.25, tx: 1, ty: 2 };
    const p = applyAffine(compose(a, b), 3, 4);
    const q = applyAffine(a, ...(Object.values(applyAffine(b, 3, 4)) as [number, number]));
    expect(p.x).toBeCloseTo(q.x, 12);
    expect(p.y).toBeCloseTo(q.y, 12);
    const r = applyAffine(compose(invert(a), a), 9, -2);
    expect(r.x).toBeCloseTo(9, 12);
    expect(r.y).toBeCloseTo(-2, 12);
  });

  it('a town on a kingdom on a world places through the chain', () => {
    const n = tree();
    const townToWorld = relative(n, 't', 'w');
    // Town centre -> kingdom (4000 + 128, 4000 + 128) -> world (4000 + 4128/16, 2000 + 4128/16).
    const c = applyAffine(townToWorld, 2048, 2048);
    expect(c.x).toBeCloseTo(4000 + 4128 / 16, 9);
    expect(c.y).toBeCloseTo(2000 + 4128 / 16, 9);
    expect(townToWorld.ax).toBeCloseTo(1 / 256, 12);
  });

  it('a globe child is placed by its frame: centre exact, x stretched by 1 / cos(lat)', () => {
    const parent = { width: 8192, height: 4096, projection: 'equirect' as const };
    const f = makeGlobeFrame(parent as never, { x: 4096, y: 1024 }, 1200, 800, { width: 3000, height: 2000 });
    const a = placementOf({ width: 3000, height: 2000 }, null, f)!;
    const c = frameChildToParent(f, 1500, 1000);
    const p = applyAffine(a, 1500, 1000);
    expect(p.x).toBeCloseTo(c.x, 6);
    expect(p.y).toBeCloseTo(c.y, 6);
    // lat 45: the parent's equirect is ~1.41x wider than the child's true shape.
    expect(a.ax / a.ay).toBeCloseTo(1 / Math.cos((f.lat0 * Math.PI) / 180), 2);
  });
});

describe('re-rooting', () => {
  it('changes the numbers, never the picture', () => {
    const n = tree();
    const cam: SeamCamera = { scale: 3.7, aspect: 1, x: -15000, y: -7000 };
    const reroot = rerootView(cam, relative(n, 't', 'w'));
    for (const [u, v] of [[0, 0], [100, 2000], [4096, 4096]]) {
      const world = applyAffine(relative(n, 't', 'w'), u, v);
      const before = { x: world.x * cam.scale * cam.aspect + cam.x, y: world.y * cam.scale + cam.y };
      const after = { x: u * reroot.scale * reroot.aspect + reroot.x, y: v * reroot.scale + reroot.y };
      expect(after.x).toBeCloseTo(before.x, 6);
      expect(after.y).toBeCloseTo(before.y, 6);
    }
    // ...and the root numbers stay small at town zoom (precision is why we re-root).
    const deep = topViewToCamera(n, 'w', 't', { cx: 4258, cy: 2258, scale: 1024 }, VP);
    expect(Math.abs(deep.x)).toBeLessThan(1e7);
    expect(deep.scale).toBeCloseTo(4, 9);
  });

  it('top view <-> camera round-trips', () => {
    const n = tree();
    const v = { cx: 4100.25, cy: 2100.5, scale: 300 };
    const cam = topViewToCamera(n, 'w', 'k', v, VP);
    const back = cameraToTopView(n, 'w', 'k', cam, VP);
    expect(back.cx).toBeCloseTo(v.cx, 6);
    expect(back.cy).toBeCloseTo(v.cy, 6);
    expect(back.scale).toBeCloseTo(v.scale, 6);
  });
});

describe('crossfade and root', () => {
  it('fades over one zoom step', () => {
    expect(fadeIn(0.25)).toBe(0);
    expect(fadeIn(0.5)).toBe(0);
    expect(fadeIn(1)).toBe(1);
    expect(fadeIn(Math.SQRT1_2)).toBeCloseTo(0.5, 9);
  });

  it('the root follows the zoom into a child under the centre, with hysteresis', () => {
    const n = tree();
    const ready = () => true;
    // Kingdom centre in world px.
    const kc = applyAffine(relative(n, 'k', 'w'), 4096, 4096);
    const at = (scale: number, root: string) => {
      const cam = topViewToCamera(n, 'w', root, { cx: kc.x, cy: kc.y, scale }, VP);
      return evaluateStack(n, root, cam, VP);
    };
    // Whole world: the world.
    expect(pickRoot(n, at(0.2, 'w'), 'w', VP, ready)).toBe('w');
    // 1 screen px per world render px: kingdom fully in.
    expect(pickRoot(n, at(1, 'w'), 'w', VP, ready)).toBe('k');
    // Halfway (fade ~0.5): stay where you are, either way.
    const mid = Math.SQRT1_2;
    expect(pickRoot(n, at(mid, 'w'), 'w', VP, ready)).toBe('w');
    expect(pickRoot(n, at(mid, 'k'), 'k', VP, ready)).toBe('k');
    // Not loaded = never entered.
    expect(pickRoot(n, at(1, 'w'), 'w', VP, () => false)).toBe('w');
    // Out of the kingdom's box: back to the world.
    const cam = topViewToCamera(n, 'w', 'k', { cx: 100, cy: 100, scale: 2 }, VP);
    expect(pickRoot(n, evaluateStack(n, 'k', cam, VP), 'k', VP, ready)).toBe('w');
  });

  it('max zoom reaches the deepest map on screen', () => {
    const n = tree();
    const tc = applyAffine(relative(n, 't', 'w'), 2048, 2048);
    const cam = topViewToCamera(n, 'w', 'w', { cx: tc.x, cy: tc.y, scale: 4 }, VP);
    const stack = evaluateStack(n, 'w', cam, VP);
    // 4 screen px per town px = 4 * 4096 / 16 per world px.
    expect(maxScale(n, stack, 'w')).toBeCloseTo(4 * 16 * 256 / 16, 6);
  });

  it('the ladder is the chain plus the map fading in', () => {
    const n = tree();
    const kc = applyAffine(relative(n, 'k', 'w'), 4096, 4096);
    const cam = topViewToCamera(n, 'w', 'w', { cx: kc.x, cy: kc.y, scale: 0.8 }, VP);
    const l = ladderRungs(n, evaluateStack(n, 'w', cam, VP), 'w', VP);
    expect(l.rungs.map((r) => `${r.name}:${r.state}`)).toEqual(['World:current', 'Varn:fading']);
    expect(l.fade).toBeGreaterThan(0.3);
  });
});

describe('fly', () => {
  it('starts and ends on the ends, zooming out between far points', () => {
    const a = { cx: 100, cy: 100, scale: 2 };
    const b = { cx: 7000, cy: 3000, scale: 2 };
    const p = flyPath(a, b, 1600);
    expect(p.at(0).cx).toBeCloseTo(100, 6);
    expect(p.at(1)).toEqual(b);
    expect(p.at(0.5).scale).toBeLessThan(0.5);
    expect(p.S).toBeGreaterThan(0);
  });

  it('a pure zoom stays put and is monotonic', () => {
    const p = flyPath({ cx: 5, cy: 5, scale: 1 }, { cx: 5, cy: 5, scale: 512 }, 1600);
    let prev = 0;
    for (let t = 0; t <= 1; t += 0.1) {
      const v = p.at(t);
      expect(v.cx).toBeCloseTo(5, 9);
      expect(v.scale).toBeGreaterThanOrEqual(prev);
      prev = v.scale;
    }
  });

  it('frames a node in top px', () => {
    const n = tree();
    const f = frameNode(n, 'k', VP)!;
    expect(f.cx).toBeCloseTo(4256, 6);
    expect(f.scale).toBeCloseTo((900 - 48) / 512, 9);
    const cam = centreCamera({ x: f.cx, y: f.cy }, f.scale, 1, VP);
    const p = screenOf(cam, relative(n, 'k', 'w'));
    expect(p.y).toBeCloseTo(24, 6);
  });
});
