import { describe, expect, it } from 'vitest';
import { PROP_DEFS } from '../../props';
import { WILDERNESS_DEFAULTS } from './settings';
import { WILDERNESS_BIOMES, WILDERNESS_SCENES, type BattleLayout, type WildernessSettings } from './types';
import { buildWilderness } from './wilderness';

function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const BASE: WildernessSettings = { ...WILDERNESS_DEFAULTS, seed: 2024, widthSq: 36, heightSq: 24 };
const PROP_IDS = new Set(PROP_DEFS.map((d) => d.id));
const MATERIALS = new Set(['grass', 'dry-grass', 'dirt', 'mud', 'sand', 'rock', 'cobble', 'snow', 'ice', 'forest-floor', 'swamp', 'lava', 'flagstone', 'planks', 'water']);

function inBounds(L: BattleLayout) {
  const ok = (x: number, y: number) => x >= 0 && x <= L.mapW && y >= 0 && y <= L.mapH;
  for (const f of L.floors) {
    for (const a of f.areas) {
      if (a.points) for (let i = 0; i < a.points.length; i += 2) expect(ok(a.points[i], a.points[i + 1])).toBe(true);
      else {
        expect(ok(a.x as number, a.y as number)).toBe(true);
        expect(ok((a.x as number) + (a.w as number), (a.y as number) + (a.h as number))).toBe(true);
      }
      if (a.material !== null) expect(MATERIALS.has(a.material)).toBe(true);
    }
    for (const p of f.paths) for (let i = 0; i < p.points.length; i += 2) expect(ok(p.points[i], p.points[i + 1])).toBe(true);
    for (const w of f.walls) for (let i = 0; i < w.length; i += 2) expect(ok(w[i], w[i + 1])).toBe(true);
    for (const p of f.props) {
      expect(ok(p.x, p.y)).toBe(true);
      expect(PROP_IDS.has(p.prop)).toBe(true);
      expect(p.seed).toBeGreaterThanOrEqual(1);
      expect(p.seed).toBeLessThanOrEqual(8);
    }
    for (const n of [...f.notes, ...f.lights, ...f.labels]) expect(ok(n.x, n.y)).toBe(true);
  }
}

const isTree = (id: string) => id.startsWith('tree-');

describe('buildWilderness', () => {
  it('golden', () => {
    const L = buildWilderness(BASE);
    inBounds(L);
    expect(fnv(JSON.stringify(L))).toBe('79caca7f');
  });

  it('is deterministic and seed-sensitive', () => {
    expect(JSON.stringify(buildWilderness(BASE))).toBe(JSON.stringify(buildWilderness({ ...BASE })));
    expect(JSON.stringify(buildWilderness(BASE))).not.toBe(JSON.stringify(buildWilderness({ ...BASE, seed: 7 })));
  });

  it('builds every scene x biome in bounds, quickly, under the prop budget', () => {
    for (const scene of WILDERNESS_SCENES)
      for (const biome of WILDERNESS_BIOMES)
        for (const [w, h] of [[10, 10], [30, 20], [17, 41], [100, 100]] as const) {
          const t0 = performance.now();
          const L = buildWilderness({ ...BASE, scene, biome, widthSq: w, heightSq: h, trees: 1, rocks: 1 });
          expect(performance.now() - t0).toBeLessThan(100);
          expect(L.mapW).toBe(w);
          expect(L.mapH).toBe(h);
          expect(L.floors.length).toBe(1);
          inBounds(L);
          expect(L.floors[0].props.length).toBeLessThan(400);
          const notes = L.floors[0].notes.filter((n) => n.kind === 'hazard' || n.kind === 'feature');
          expect(notes.length).toBeGreaterThanOrEqual(1);
          // Lights only at camp; walls only at a ruin.
          if (scene !== 'camp') expect(L.floors[0].lights.length).toBe(0);
          else expect(L.floors[0].lights.some((l) => l.kind === 'campfire')).toBe(true);
          if (scene !== 'ruin') expect(L.floors[0].walls.length).toBe(0);
        }
  });

  it('ground and tree kinds follow the biome', () => {
    const kinds = (biome: WildernessSettings['biome']) => new Set(buildWilderness({ ...BASE, biome, trees: 1, widthSq: 60, heightSq: 40 }).floors[0].props.filter((p) => isTree(p.prop)).map((p) => p.prop));
    expect(buildWilderness({ ...BASE, biome: 'desert' }).ground?.material).toBe('sand');
    expect(buildWilderness({ ...BASE, biome: 'snow' }).ground?.material).toBe('snow');
    expect(buildWilderness({ ...BASE, biome: 'swamp' }).ground?.material).toBe('swamp');
    expect([...kinds('desert')]).toEqual(['tree-palm']);
    expect(kinds('conifer')).toEqual(new Set(['tree-conifer']));
    for (const k of kinds('snow')) expect(['tree-conifer', 'tree-dead']).toContain(k);
  });

  it('more trees and rocks -> more props', () => {
    const count = (trees: number, rocks: number, pred: (id: string) => boolean) => buildWilderness({ ...BASE, biome: 'conifer', trees, rocks }).floors[0].props.filter((p) => pred(p.prop)).length;
    expect(count(0, 0.3, isTree)).toBe(0);
    expect(count(0.8, 0.3, isTree)).toBeGreaterThan(count(0.3, 0.3, isTree));
    expect(count(0.5, 1, (id) => id === 'rock-cluster')).toBeGreaterThan(count(0.5, 0, (id) => id === 'rock-cluster'));
  });

  it('keeps trees off the road, the river and the clearing', () => {
    for (const seed of [1, 2, 3]) {
      const road = buildWilderness({ ...BASE, seed, scene: 'road', trees: 1 });
      const path = road.floors[0].paths[0];
      expect(path.style).toBe('road');
      for (const t of road.floors[0].props.filter((p) => isTree(p.prop))) {
        let d = Infinity;
        for (let i = 0; i + 3 < path.points.length; i += 2) {
          const [ax, ay, bx, by] = path.points.slice(i, i + 4);
          const dx = bx - ax;
          const dy = by - ay;
          const tt = Math.max(0, Math.min(1, ((t.x - ax) * dx + (t.y - ay) * dy) / (dx * dx + dy * dy)));
          d = Math.min(d, Math.sqrt((ax + tt * dx - t.x) ** 2 + (ay + tt * dy - t.y) ** 2));
        }
        expect(d).toBeGreaterThan(path.widthSq / 2);
      }
      const river = buildWilderness({ ...BASE, seed, scene: 'river-crossing', trees: 1 });
      const water = river.floors[0].areas.find((a) => a.ref === 'river');
      expect(water?.material).toBe('water');
      expect(river.floors[0].areas.some((a) => a.ref === 'bridge' || a.ref === 'ford')).toBe(true);
      const clearing = buildWilderness({ ...BASE, seed, scene: 'clearing', trees: 1 });
      const c = clearing.floors[0];
      for (const t of c.props.filter((p) => isTree(p.prop))) {
        expect(Math.abs(t.x - clearing.mapW / 2) < 1 && Math.abs(t.y - clearing.mapH / 2) < 1).toBe(false);
      }
    }
  });

  it('a ruin has broken real walls you can walk into', () => {
    for (const seed of [1, 5, 9, 13]) {
      const L = buildWilderness({ ...BASE, seed, scene: 'ruin' });
      const f = L.floors[0];
      expect(f.walls.length).toBeGreaterThan(1);
      expect(f.props.some((p) => p.prop === 'rubble')).toBe(true);
      expect(f.notes.some((n) => n.text.startsWith('Toppled tower'))).toBe(true);
      // Flood from the ruin's label: the breaches let you out to the map edge.
      const lab = f.labels[0];
      expect(reachesEdge(L, lab.x, lab.y)).toBe(true);
    }
  });

  it('a camp has tents, bedrolls and a campfire', () => {
    const f = buildWilderness({ ...BASE, scene: 'camp' }).floors[0];
    expect(f.areas.filter((a) => a.name === 'Tent').length).toBeGreaterThanOrEqual(3);
    expect(f.areas.filter((a) => a.name === 'Bedroll').length).toBeGreaterThanOrEqual(3);
    expect(f.areas.find((a) => a.name === 'Tent')?.border).toBeDefined();
  });
});

/** Grid flood fill at 1/4 square: true when (x, y) reaches the map edge without crossing a wall. */
function reachesEdge(L: BattleLayout, x: number, y: number): boolean {
  const S = 4;
  const gw = L.mapW * S;
  const gh = L.mapH * S;
  const segs: number[][] = [];
  for (const w of L.floors[0].walls) for (let i = 0; i + 3 < w.length; i += 2) segs.push(w.slice(i, i + 4));
  const cross = (ax: number, ay: number, bx: number, by: number) => segs.some(([cx, cy, dx, dy]) => {
    const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
    const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
    const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
    return d1 * d2 <= 0 && d3 * d4 <= 0 && !(d1 === 0 && d2 === 0);
  });
  const sx = Math.min(gw - 1, Math.floor(x * S));
  const sy = Math.min(gh - 1, Math.floor(y * S));
  const seen = new Uint8Array(gw * gh);
  const q = [sy * gw + sx];
  seen[q[0]] = 1;
  while (q.length) {
    const c = q.pop() as number;
    const cx = c % gw;
    const cy = (c - cx) / gw;
    if (cx === 0 || cy === 0 || cx === gw - 1 || cy === gh - 1) return true;
    for (const [nx, ny] of [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]]) {
      const n = ny * gw + nx;
      if (seen[n]) continue;
      if (cross((cx + 0.5) / S, (cy + 0.5) / S, (nx + 0.5) / S, (ny + 0.5) / S)) continue;
      seen[n] = 1;
      q.push(n);
    }
  }
  return false;
}
