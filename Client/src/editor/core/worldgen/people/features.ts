/** Plan 12 S6 (RR23, section 8): strongholds at chokepoints - castles at passes, bridges, river
 * mouths and border crossings, tolls on highways, watchtowers on road-less borders - and rule-placed
 * landmarks with tiers by significance. Pure; names are given by the caller. */
import { cellDist, type Grid, hash, nb, rnd } from './grid';
import type { RoadNet } from './roads';
import type { Regions } from './regions';
import type { Terrain } from './sites';
import { LANDMARK_KINDS, type ChokeReason, type LandmarkKind, type LandmarkTier, type PeopleSettings, type Settlement, type StrongholdKind } from './types';

/** 8-neighbour BFS distance from source cells (capped), plus the nearest source's tag. */
function bfsTag(g: Grid, sources: Array<[number, number]>, cap: number): { dist: Uint8Array; tag: Int32Array } {
  const dist = new Uint8Array(g.n).fill(255);
  const tag = new Int32Array(g.n).fill(-1);
  const q = new Int32Array(g.n);
  let qh = 0;
  let qt = 0;
  for (const [c, k] of sources) {
    if (dist[c] === 0) continue;
    dist[c] = 0;
    tag[c] = k;
    q[qt++] = c;
  }
  while (qh < qt) {
    const i = q[qh++];
    if (dist[i] >= cap) continue;
    for (let d = 0; d < 8; d++) {
      const j = nb(g, i, d);
      if (j < 0 || dist[j] !== 255) continue;
      dist[j] = dist[i] + 1;
      tag[j] = tag[i];
      q[qt++] = j;
    }
  }
  return { dist, tag };
}

// ------------------------------------------------------------------------------ strongholds

export interface StrongholdDraft {
  cell: number;
  kind: StrongholdKind;
  reason: ChokeReason;
  kingdom: number;
}

export function findStrongholds(t: Terrain, reg: Regions, net: RoadNet, sites: Settlement[], cells: number[], nKingdoms: number): StrongholdDraft[] {
  const { g, input } = t;
  const cand: Array<{ cell: number; kind: StrongholdKind; reason: ChokeReason; prio: number }> = [];
  const push = (cell: number, kind: StrongholdKind, reason: ChokeReason, prio: number): void => {
    cand.push({ cell, kind, reason, prio: prio + 0.5 * rnd(cell, 0x5701, t.seed) });
  };
  for (const p of net.paths) {
    const hw = p.class === 'highway';
    const cs = p.cells;
    // pass: the top of a real climb
    let top = -1;
    for (const c of cs) if (top < 0 || input.elevM[c] > input.elevM[top]) top = c;
    const endE = Math.max(input.elevM[cs[0]], input.elevM[cs[cs.length - 1]]);
    if (top >= 0 && input.elevM[top] >= 800 && input.elevM[top] > endE + 300) push(top, hw ? 'toll' : 'castle', 'pass', 5);
    let lastRiver = -10;
    for (let k = 1; k < cs.length - 1; k++) {
      const c = cs[k];
      const r = input.river[c];
      if (r >= 60 && k - lastRiver > 3) {
        lastRiver = k;
        if (r >= 120) push(c, hw ? 'toll' : 'castle', 'bridge', 4);
        else push(c, hw ? 'toll' : 'watchtower', 'ford', 2);
      }
      const ka = reg.kingdom[cs[k - 1]];
      const kb = reg.kingdom[c];
      if (ka >= 0 && kb >= 0 && ka !== kb) push(c, hw ? 'toll' : 'castle', 'border', hw ? 4 : 3);
    }
  }
  for (let k = 0; k < sites.length; k++) {
    const s = sites[k];
    if (!s.port || s.reason !== 'river-mouth' || s.tier === 'village') continue;
    for (let d = 0; d < 8; d++) {
      const j = nb(g, cells[k], d);
      if (j >= 0 && t.coast[j] && t.isLand[j]) {
        push(j, 'castle', 'river-mouth', 3);
        break;
      }
    }
  }
  if (nKingdoms > 1) {
    const src: Array<[number, number]> = [];
    for (let i = 0; i < g.n; i++) if (net.roadCls[i] > 0) src.push([i, 0]);
    const roadNear = bfsTag(g, src, 4).dist;
    const border: number[] = [];
    for (let i = 0; i < g.n; i++) {
      const k = reg.kingdom[i];
      if (k < 0 || !t.isLand[i] || roadNear[i] <= 3) continue;
      for (let d = 0; d < 4; d++) {
        const j = nb(g, i, d);
        if (j >= 0 && t.isLand[j] && reg.kingdom[j] >= 0 && reg.kingdom[j] !== k) {
          border.push(i);
          break;
        }
      }
    }
    border.sort((a, b) => input.elevM[b] - input.elevM[a] || a - b);
    for (const c of border.slice(0, 400)) push(c, 'watchtower', 'border', 1 + Math.min(0.4, input.elevM[c] / 5000));
  }
  cand.sort((a, b) => b.prio - a.prio || a.cell - b.cell);

  const kCells = new Array<number>(Math.max(1, nKingdoms)).fill(0);
  for (let i = 0; i < g.n; i++) if (reg.kingdom[i] >= 0 && input.land[i] === 1) kCells[reg.kingdom[i]]++;
  const capOf = (k: number): number => (k < 0 ? 12 : Math.min(8, 2 + Math.round(Math.sqrt(kCells[k]) / 8)));
  const spacing = Math.max(3, 0.25 * Math.sqrt(t.landCells / Math.max(1, nKingdoms)));
  const per = new Map<number, number>();
  const out: StrongholdDraft[] = [];
  const chosen: number[] = [];
  for (const c of cand) {
    const k = reg.kingdom[c.cell];
    if (nKingdoms > 0 && k < 0) continue;
    if ((per.get(k) ?? 0) >= capOf(k)) continue;
    if (!t.isLand[c.cell]) continue;
    let ok = true;
    for (const o of chosen)
      if (cellDist(g, o, c.cell) < spacing) {
        ok = false;
        break;
      }
    if (!ok) continue;
    for (const sc of cells)
      if (cellDist(g, sc, c.cell) < 1) {
        ok = false;
        break;
      }
    if (!ok) continue;
    chosen.push(c.cell);
    per.set(k, (per.get(k) ?? 0) + 1);
    out.push({ cell: c.cell, kind: c.kind, reason: c.reason, kingdom: k });
  }
  return out;
}

// ------------------------------------------------------------------------------ landmarks

export interface LandmarkDraft {
  cell: number;
  kind: LandmarkKind;
  tier: LandmarkTier;
  why: string;
}

const KIND_WEIGHT: Record<LandmarkKind, number> = { lair: 1, mine: 1.2, ruins: 1.5, grove: 0.8, lighthouse: 0.6, battlefield: 0.8, holy: 0.8, portal: 0.15, camp: 1, tower: 0.8 };

export interface LandmarkNames {
  settlement: (k: number) => string;
  kingdom: (k: number) => string;
}

export function placeLandmarks(t: Terrain, s: PeopleSettings, reg: Regions, net: RoadNet, sites: Settlement[], cells: number[], names: LandmarkNames): LandmarkDraft[] {
  const { g, input } = t;
  const kinds = LANDMARK_KINDS.filter((k) => s.landmarkKinds.includes(k));
  if (s.landmarks <= 0 || !kinds.length || !t.landCells) return [];
  const total = Math.min(300, Math.round(g.kmKnown ? (s.landmarks * t.landArea) / 1e6 : (s.landmarks * (t.landCells / g.n)) / 0.1));
  if (total <= 0) return [];

  const settle = bfsTag(g, cells.map((c, k) => [c, k] as [number, number]), 10).dist;
  const ports = bfsTag(
    g,
    cells.map((c, k) => [c, k] as [number, number]).filter(([, k]) => sites[k].port),
    4,
  );
  const roadSrc: Array<[number, number]> = [];
  for (let i = 0; i < g.n; i++) if (net.roadCls[i] > 0) roadSrc.push([i, 0]);
  const road = bfsTag(g, roadSrc, 4).dist;
  const volc = new Map<number, boolean>();
  for (const v of input.volcanoes) {
    const gx = Math.floor(v.x / g.sx);
    const gy = Math.floor(v.y / g.sy);
    if (gx >= 0 && gx < g.w && gy >= 0 && gy < g.h) volc.set(gy * g.w + gx, v.active);
  }
  const depo = new Map<number, { ore: string; richness: number }>();
  for (const d of input.deposits) {
    const gx = Math.floor(d.x / g.sx);
    const gy = Math.floor(d.y / g.sy);
    if (gx >= 0 && gx < g.w && gy >= 0 && gy < g.h) depo.set(gy * g.w + gx, d);
  }
  const top = (i: number): boolean => {
    for (let d = 0; d < 8; d++) {
      const j = nb(g, i, d);
      if (j >= 0 && input.elevM[j] > input.elevM[i]) return false;
    }
    return true;
  };
  const borderPair = (i: number): [number, number] | null => {
    const k = reg.kingdom[i];
    if (k < 0) return null;
    for (let d = 0; d < 4; d++) {
      const j = nb(g, i, d);
      if (j >= 0 && t.isLand[j] && reg.kingdom[j] >= 0 && reg.kingdom[j] !== k) return [k, reg.kingdom[j]];
    }
    return null;
  };

  const cand: Record<LandmarkKind, Array<{ cell: number; score: number; why: string }>> = { lair: [], mine: [], ruins: [], grove: [], lighthouse: [], battlefield: [], holy: [], portal: [], camp: [], tower: [] };
  const want = new Set(kinds);
  for (let i = 0; i < g.n; i++) {
    if (!t.isLand[i] || settle[i] === 0) continue;
    const e = input.elevM[i];
    const h = rnd(i, 0x1a4d, t.seed);
    const sd = settle[i];
    if (want.has('lair')) {
      if (volc.has(i)) cand.lair.push({ cell: i, score: 1 + h * 0.2, why: volc.get(i) ? 'in the crater of a smoking volcano' : 'in the cold crater of an old volcano' });
      else if (e >= 1500 && top(i)) cand.lair.push({ cell: i, score: e / 4000 + h * 0.2, why: 'on the highest peak for leagues around' });
    }
    if (want.has('mine')) {
      const dp = depo.get(i);
      if (dp) cand.mine.push({ cell: i, score: 0.6 + Math.min(1, dp.richness / 3) * 0.4 + h * 0.1, why: `on a rich seam of ${dp.ore}` });
      else if (e >= 500 && e <= 2200 && t.slope[i] > 20 && h < 0.15) cand.mine.push({ cell: i, score: 0.3 + h, why: 'dug into the old hills' });
    }
    if (want.has('ruins') && sd >= 3) {
      if (road[i] <= 2) cand.ruins.push({ cell: i, score: 0.4 + t.hab[i] * 0.5 + h * 0.2, why: 'beside the old road, far from any town now' });
      else if (sd >= 4 && t.hab[i] > 0.5) cand.ruins.push({ cell: i, score: 0.2 + t.hab[i] * 0.4 + h * 0.2, why: 'where a town stood before the roads moved' });
    }
    if (want.has('grove') && input.forest[i] >= 200 && sd >= 3) cand.grove.push({ cell: i, score: input.forest[i] / 255 + h * 0.2, why: 'deep in old forest' });
    if (want.has('lighthouse') && t.coast[i] && t.seaNear[i] >= 30 && ports.dist[i] <= 4 && ports.tag[i] >= 0) cand.lighthouse.push({ cell: i, score: t.seaNear[i] / 48 + h * 0.1, why: `on a headland near ${names.settlement(ports.tag[i])}` });
    if (want.has('battlefield') && t.slope[i] < 15) {
      const bp = borderPair(i);
      if (bp) cand.battlefield.push({ cell: i, score: 0.5 + t.hab[i] * 0.3 + h * 0.3, why: `on the border between ${names.kingdom(bp[0])} and ${names.kingdom(bp[1])}` });
    }
    if (want.has('holy')) {
      let lake = false;
      for (let d = 0; d < 8 && !lake; d++) {
        const j = nb(g, i, d);
        if (j >= 0 && input.land[j] === 2) lake = true;
      }
      if (lake && h < 0.3) cand.holy.push({ cell: i, score: 0.5 + h, why: 'on the shore of a still lake' });
      else if (t.freshDist[i] === 0 && e > 800 && h < 0.3) cand.holy.push({ cell: i, score: 0.6 + h, why: 'at a spring high in the hills' });
      else if (e >= 1200 && top(i) && h < 0.5) cand.holy.push({ cell: i, score: 0.4 + h, why: 'on a lonely summit' });
    }
    if (want.has('portal') && sd >= 5 && h < 0.02) cand.portal.push({ cell: i, score: h * 10, why: 'where the old stories say the veil is thin' });
    if (want.has('camp') && input.forest[i] >= 120 && road[i] <= 3 && sd >= 3) cand.camp.push({ cell: i, score: input.forest[i] / 255 + h * 0.3, why: 'in the woods by the road' });
    if (want.has('tower') && e >= 1000 && sd >= 5) cand.tower.push({ cell: i, score: e / 3000 + h * 0.3, why: 'alone in the high wilds' });
  }

  let wsum = 0;
  for (const k of kinds) wsum += KIND_WEIGHT[k];
  const spacing = Math.max(2, Math.sqrt(t.landCells / total) * 0.5);
  const chosen: Array<{ cell: number; kind: LandmarkKind; score: number; why: string }> = [];
  const tooClose = (c: number): boolean => {
    for (const o of chosen) if (cellDist(g, o.cell, c) < spacing) return true;
    return false;
  };
  for (const k of kinds) {
    const quota = Math.max(k === 'portal' ? 0 : 1, Math.round((total * KIND_WEIGHT[k]) / wsum));
    const list = cand[k].sort((a, b) => b.score - a.score || a.cell - b.cell);
    let n = 0;
    for (const c of list) {
      if (n >= quota) break;
      if (tooClose(c.cell)) continue;
      chosen.push({ cell: c.cell, kind: k, score: c.score, why: c.why });
      n++;
    }
  }
  // tiers by significance: very few tier 1
  const ranked = chosen.map((c) => ({ ...c, sig: c.score * 0.7 + 0.3 * (hash(c.cell, 0x7e1, t.seed) / 4294967296) }));
  ranked.sort((a, b) => b.sig - a.sig || a.cell - b.cell);
  const out: LandmarkDraft[] = [];
  ranked.forEach((c, r) => {
    const q = r / ranked.length;
    const tier = (q < 0.03 ? 1 : q < 0.13 ? 2 : q < 0.38 ? 3 : q < 0.7 ? 4 : 5) as LandmarkTier;
    if (tier <= s.landmarkTier) out.push({ cell: c.cell, kind: c.kind, tier, why: c.why });
  });
  return out;
}
