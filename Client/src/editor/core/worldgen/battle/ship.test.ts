import { describe, expect, it } from 'vitest';
import { battleMapSquares, SHIP_DEFAULTS, VESSELS } from './settings';
import { buildShip, SHIP_FLOOR_NAMES } from './ship';
import { SHIP_SURROUNDS, SHIP_VESSELS, type BattleFloorPlan, type BattleLayout, type ShipSettings } from './types';

function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

type Seg = [number, number, number, number];
const segsOf = (f: BattleFloorPlan): Seg[] => {
  const out: Seg[] = [];
  for (const w of f.walls) for (let i = 0; i + 3 < w.length; i += 2) out.push([w[i], w[i + 1], w[i + 2], w[i + 3]]);
  return out;
};
function distSeg(px: number, py: number, [ax, ay, bx, by]: Seg): number {
  const dx = bx - ax;
  const dy = by - ay;
  const L = dx * dx + dy * dy;
  const t = L > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
  return Math.sqrt((ax + t * dx - px) ** 2 + (ay + t * dy - py) ** 2);
}

/** Doors: both ends on a wall, the opening itself free of walls. */
function checkDoors(f: BattleFloorPlan) {
  const segs = segsOf(f);
  for (const d of f.doors) {
    const [x1, y1, x2, y2] = d.points;
    expect(segs.some((s) => distSeg(x1, y1, s) < 1e-6)).toBe(true);
    expect(segs.some((s) => distSeg(x2, y2, s) < 1e-6)).toBe(true);
    for (let k = 1; k < 8; k++) {
      const px = x1 + ((x2 - x1) * k) / 8;
      const py = y1 + ((y2 - y1) * k) / 8;
      expect(segs.some((s) => distSeg(px, py, s) < 1e-6)).toBe(false);
    }
  }
}

/** Flood at 1/4 square from (x, y) without crossing a wall; returns a "reached" test. */
function flood(L: BattleLayout, f: BattleFloorPlan, x: number, y: number) {
  const S = 4;
  const gw = L.mapW * S;
  const gh = L.mapH * S;
  const segs = segsOf(f);
  const cross = (ax: number, ay: number, bx: number, by: number) => segs.some(([cx, cy, dx, dy]) => {
    const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
    const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
    const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
    return d1 * d2 <= 0 && d3 * d4 <= 0 && !(d1 === 0 && d2 === 0);
  });
  const seen = new Uint8Array(gw * gh);
  const start = Math.min(gh - 1, Math.floor(y * S)) * gw + Math.min(gw - 1, Math.floor(x * S));
  const q = [start];
  seen[start] = 1;
  while (q.length) {
    const c = q.pop() as number;
    const cx = c % gw;
    const cy = (c - cx) / gw;
    for (const [nx, ny] of [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]]) {
      if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
      const n = ny * gw + nx;
      if (seen[n] || cross((cx + 0.5) / S, (cy + 0.5) / S, (nx + 0.5) / S, (ny + 0.5) / S)) continue;
      seen[n] = 1;
      q.push(n);
    }
  }
  return (px: number, py: number) => seen[Math.min(gh - 1, Math.floor(py * S)) * gw + Math.min(gw - 1, Math.floor(px * S))] === 1;
}

function check(L: BattleLayout) {
  const ok = (x: number, y: number) => x >= 0 && x <= L.mapW && y >= 0 && y <= L.mapH;
  for (const f of L.floors) {
    for (const a of f.areas) {
      if (a.points) for (let i = 0; i < a.points.length; i += 2) expect(ok(a.points[i], a.points[i + 1])).toBe(true);
      else expect(ok(a.x as number, a.y as number) && ok((a.x as number) + (a.w as number), (a.y as number) + (a.h as number))).toBe(true);
    }
    for (const w of [...f.walls, ...f.paths.map((p) => p.points)]) for (let i = 0; i < w.length; i += 2) expect(ok(w[i], w[i + 1])).toBe(true);
    for (const p of [...f.props, ...f.notes, ...f.lights, ...f.labels]) expect(ok(p.x, p.y)).toBe(true);
    checkDoors(f);
    // Every room (label) reachable from the ladder (or anywhere on the open main deck).
    const start = f.notes.find((n) => n.kind === 'stairs') ?? f.notes[0];
    if (start && f.labels.length > 0) {
      const reached = flood(L, f, start.x, start.y);
      for (const l of f.labels) expect(reached(l.x, l.y)).toBe(true);
      // A lower deck is sealed by the hull.
      if (f.id !== 'f1') expect(reached(0.1, 0.1)).toBe(false);
    }
  }
}

const SLOOP: ShipSettings = { ...SHIP_DEFAULTS, seed: 99 };

describe('buildShip', () => {
  it('golden', () => {
    const L = buildShip({ seed: 4242, vessel: 'brig', decks: 2, surround: 'dock' });
    check(L);
    expect(fnv(JSON.stringify(L))).toBe('4baa3673');
  });

  it('is deterministic', () => {
    expect(JSON.stringify(buildShip(SLOOP))).toBe(JSON.stringify(buildShip({ ...SLOOP })));
  });

  it('every vessel x surround x decks: map size, floors, walls, doors, reachability, speed', () => {
    for (const vessel of SHIP_VESSELS)
      for (const surround of SHIP_SURROUNDS)
        for (let decks = 0; decks <= 3; decks++)
          for (const seed of [1, 31]) {
            const t0 = performance.now();
            const L = buildShip({ seed, vessel, decks, surround });
            expect(performance.now() - t0).toBeLessThan(100);
            const want = Math.min(decks, VESSELS[vessel].maxDecks);
            expect([L.mapW, L.mapH]).toEqual(battleMapSquares('ship', { seed, vessel, decks, surround }));
            expect(L.floors.length).toBe(want + 1);
            expect(L.floors.map((f) => f.id)).toEqual(L.floors.map((_, i) => `f${i + 1}`));
            expect(L.floors.map((f) => f.name)).toEqual(SHIP_FLOOR_NAMES.slice(0, want + 1));
            check(L);
            const main = L.floors[0];
            expect(main.paths.some((p) => p.closed)).toBe(true);
            expect(main.props.some((p) => p.prop === 'anchor')).toBe(vessel !== 'airship');
            expect(main.props.some((p) => p.prop === 'ship-wheel')).toBe(vessel !== 'rowboat' && vessel !== 'longship');
            expect(main.labels.some((l) => l.text === "Captain's cabin")).toBe(['sloop', 'brig', 'galleon', 'airship'].includes(vessel));
            expect(main.areas.filter((a) => a.ref.startsWith('mast')).length).toBe(VESSELS[vessel].masts);
            if (surround === 'sky') expect(L.ground).toEqual({ material: null, colour: '#9cc3e6' });
            else expect(L.ground?.material).toBe('water');
            expect(main.areas.some((a) => a.ref === 'quay')).toBe(surround === 'dock');
            // Ladders line up on every deck; lower decks have a closed hull wall and bulkhead doors.
            const hatches = (f: BattleFloorPlan) => f.areas.filter((a) => a.ref.startsWith('hatch')).map((a) => [a.x, a.y]);
            for (const f of L.floors.slice(1)) {
              expect(hatches(f)).toEqual(hatches(main));
              expect(hatches(f).length).toBeGreaterThan(0);
              const hull = f.walls[0];
              expect([hull[0], hull[1]]).toEqual([hull[hull.length - 2], hull[hull.length - 1]]);
              expect(f.doors.length).toBe(f.labels.length - 1);
              expect(f.notes.filter((n) => n.kind === 'stairs').length).toBe(hatches(f).length);
            }
          }
  });

  it('decks follow the settings', () => {
    expect(buildShip({ ...SLOOP, decks: 0 }).floors.length).toBe(1);
    expect(buildShip({ seed: 1, vessel: 'galleon', decks: 3, surround: 'sea' }).floors.length).toBe(4);
    const g = buildShip({ seed: 1, vessel: 'galleon', decks: 3, surround: 'sea' });
    expect(g.floors[2].labels.some((l) => l.text === 'Brig')).toBe(true);
    expect(g.floors[3].notes.some((n) => n.text.startsWith('Powder magazine'))).toBe(true);
    const air = buildShip({ seed: 1, vessel: 'airship', decks: 1, surround: 'sky' });
    expect(air.floors[0].lights.some((l) => l.kind === 'magic')).toBe(true);
  });
});
