/** Plan 12 S7 (F11): trade routes. Settlements form a graph whose edges are the laid road paths
 * (30 km a day) and the sea lanes (120 km a day). Each exporter finds the importers of its good by
 * Dijkstra in days and sends to the best one or two (towns and up; villages only feed their nearest
 * town). Pure and deterministic; with no roads and no lanes there are simply no routes. */
import { cellCx, cellCy, Heap, segmentOk, simplify } from './grid';
import { GOOD_INFO } from './economy';
import { appendUnwrapped, polyKm, TIER_RANK, type SocietyContext } from './societyContext';
import type { Good, SettlementEconomy, TradeBy, TradeRoute } from './societyTypes';

const ROAD_KM_DAY = 30;
const SEA_KM_DAY = 120;
const MAX_DAYS = 60;
const VILLAGE_MAX_DAYS = 10;

interface Edge {
  a: number;
  b: number;
  km: number;
  days: number;
  by: TradeBy;
  /** Image px, oriented a -> b, seam-unwrapped. */
  pts: number[];
}

export interface TradeGraph {
  edges: Edge[];
  adj: number[][];
}

export function tradeGraph(ctx: SocietyContext): TradeGraph {
  const { g, settlements, net } = ctx;
  const W = ctx.t.input.canvas.width;
  const n = settlements.length;
  const edges: Edge[] = [];
  // S6 always computes the net; trade follows only what the settings draw
  const paths = ctx.s.roads ? net.paths : [];
  const seaLanes = ctx.s.seaLanes ? ctx.seaLanes : [];
  for (const p of paths) {
    if (p.from === p.to || p.cells.length < 1) continue;
    const raw: number[] = [];
    for (const c of p.cells) raw.push(cellCx(g, c), cellCy(g, c));
    const pts: number[] = [];
    appendUnwrapped(pts, raw, W, g.wrapX);
    const km = Math.max(polyKm(g, pts), 0.001);
    edges.push({ a: p.from, b: p.to, km, days: km / ROAD_KM_DAY, by: 'road', pts });
  }
  const idx = new Map<string, number>(settlements.map((s, k) => [s.id, k]));
  const lanes = new Map<string, { a: number; b: number; pts: number[] }>();
  for (const l of seaLanes) {
    const base = /^l\d+/.exec(l.id)?.[0] ?? l.id;
    const a = idx.get(l.from);
    const b = idx.get(l.to);
    if (a === undefined || b === undefined || a === b) continue;
    let e = lanes.get(base);
    if (!e) {
      e = { a, b, pts: [] };
      lanes.set(base, e);
    }
    appendUnwrapped(e.pts, l.points, W, g.wrapX);
  }
  for (const e of lanes.values()) {
    // the lane starts at the sea next to the port: add the harbours themselves
    const pts: number[] = [];
    appendUnwrapped(pts, [settlements[e.a].x, settlements[e.a].y], W, g.wrapX);
    appendUnwrapped(pts, e.pts, W, g.wrapX);
    appendUnwrapped(pts, [settlements[e.b].x, settlements[e.b].y], W, g.wrapX);
    const km = Math.max(polyKm(g, pts), 0.001);
    edges.push({ a: e.a, b: e.b, km, days: km / SEA_KM_DAY, by: 'sea', pts });
  }
  const adj: number[][] = Array.from({ length: n }, () => []);
  edges.forEach((e, k) => {
    adj[e.a].push(k);
    adj[e.b].push(k);
  });
  return { edges, adj };
}

interface Paths {
  dist: Float64Array;
  prevEdge: Int32Array;
  label: Int32Array;
}

/** Dijkstra in days from one or several sources. */
function shortest(gr: TradeGraph, n: number, sources: number[]): Paths {
  const dist = new Float64Array(n).fill(Infinity);
  const prevEdge = new Int32Array(n).fill(-1);
  const label = new Int32Array(n).fill(-1);
  const heap = new Heap(64);
  for (const s of sources) {
    dist[s] = 0;
    label[s] = s;
    heap.push(s, 0);
  }
  while (heap.size) {
    const d = heap.topKey();
    const u = heap.pop();
    if (d > dist[u]) continue;
    for (const ei of gr.adj[u]) {
      const e = gr.edges[ei];
      const v = e.a === u ? e.b : e.a;
      const nd = d + e.days;
      if (nd < dist[v]) {
        dist[v] = nd;
        prevEdge[v] = ei;
        label[v] = label[u];
        heap.push(v, nd);
      }
    }
  }
  return { dist, prevEdge, label };
}

/** The edges from `src` to `dst` along a shortest-path tree, in order. */
function walk(gr: TradeGraph, p: Paths, src: number, dst: number): Array<{ e: Edge; fwd: boolean }> {
  const out: Array<{ e: Edge; fwd: boolean }> = [];
  let v = dst;
  for (let guard = 0; v !== src && guard < 100000; guard++) {
    const ei = p.prevEdge[v];
    if (ei < 0) return [];
    const e = gr.edges[ei];
    const u = e.a === v ? e.b : e.a;
    out.push({ e, fwd: e.a === u });
    v = u;
  }
  return out.reverse();
}

export interface TradeOutcome {
  routes: TradeRoute[];
  /** Route ends + village feeds per settlement (for wealth / inns). */
  links: number[];
  routesAt: number[];
}

/** Fills `economy[k].trade` for both ends and returns the routes. */
export function buildTrade(ctx: SocietyContext, economy: SettlementEconomy[]): TradeOutcome {
  const { settlements, g } = ctx;
  const n = settlements.length;
  const links = new Array<number>(n).fill(0);
  const routesAt = new Array<number>(n).fill(0);
  const routes: TradeRoute[] = [];
  if (!ctx.s.trade || n < 2) return { routes, links, routesAt };
  const W = ctx.t.input.canvas.width;
  const gr = tradeGraph(ctx);
  if (!gr.edges.length) return { routes, links, routesAt };

  const majors: number[] = [];
  for (let k = 0; k < n; k++) if (settlements[k].tier !== 'village') majors.push(k);
  const importers = new Map<Good, number[]>();
  for (const k of majors)
    economy[k].imports.forEach((gd) => {
      let l = importers.get(gd);
      if (!l) importers.set(gd, (l = []));
      l.push(k);
    });

  // candidates: exporter -> importer of its good, by need and days
  interface Cand {
    e: number;
    i: number;
    days: number;
    score: number;
    paths: Paths;
  }
  const cands: Cand[] = [];
  for (const e of majors) {
    const good = economy[e].export;
    const want = importers.get(good);
    if (!want) continue;
    let paths: Paths | null = null;
    for (const i of want) {
      if (i === e) continue;
      paths ??= shortest(gr, n, [e]);
      const d = paths.dist[i];
      if (!(d <= MAX_DAYS)) continue;
      const rank = economy[i].imports.indexOf(good);
      const need = (3 - rank) / 3;
      const score = (need * (1 + 0.15 * (TIER_RANK[settlements[i].tier] + TIER_RANK[settlements[e].tier]))) / (1 + d / 6);
      cands.push({ e, i, days: d, score, paths });
    }
  }
  cands.sort((a, b) => b.score - a.score || a.e - b.e || a.i - b.i);
  const cap = 3 * majors.length;
  const out = new Array<number>(n).fill(0);
  const supplied = new Set<string>();
  const pairs = new Set<number>();
  for (const c of cands) {
    if (routes.length >= cap) break;
    if (out[c.e] >= 2) continue;
    const good = economy[c.e].export;
    const sk = `${c.i}:${good}`;
    const pk = Math.min(c.e, c.i) * n + Math.max(c.e, c.i);
    if (supplied.has(sk) || pairs.has(pk)) continue;
    const steps = walk(gr, c.paths, c.e, c.i);
    if (!steps.length) continue;
    supplied.add(sk);
    pairs.add(pk);
    out[c.e]++;
    let roadKm = 0;
    let seaKm = 0;
    const pts: number[] = [];
    for (const st of steps) {
      if (st.e.by === 'sea') seaKm += st.e.km;
      else roadKm += st.e.km;
      if (st.fwd) appendUnwrapped(pts, st.e.pts, W, g.wrapX);
      else {
        const rev: number[] = [];
        for (let k = st.e.pts.length - 2; k >= 0; k -= 2) rev.push(st.e.pts[k], st.e.pts[k + 1]);
        appendUnwrapped(pts, rev, W, g.wrapX);
      }
    }
    // a road-only route must not be straightened across a bay
    const onLand = seaKm === 0 ? (x0: number, y0: number, x1: number, y1: number): boolean => segmentOk(g, x0, y0, x1, y1, (c) => ctx.t.input.land[c] === 1) : undefined;
    const simple = simplify(pts, 0.8 * Math.min(g.sx, g.sy), onLand).map((v) => Math.round(v * 100) / 100);
    const by: TradeBy = seaKm > roadKm ? 'sea' : 'road';
    const days = Math.max(1, Math.round(roadKm / ROAD_KM_DAY + seaKm / SEA_KM_DAY));
    const partner = economy[c.i].export;
    const back = economy[c.e].imports.includes(partner) && partner !== good ? partner : null;
    const v = GOOD_INFO[good].value;
    const x = (v >= 30 ? 1 : v >= 10 ? 0.5 : 0) + (TIER_RANK[settlements[c.e].tier] + TIER_RANK[settlements[c.i].tier]) / 3 + (back ? 0.3 : 0);
    const volume = (x >= 2.2 ? 3 : x >= 1.3 ? 2 : 1) as 1 | 2 | 3;
    const from = settlements[c.e].id;
    const to = settlements[c.i].id;
    routes.push({ id: `t${routes.length}`, from, to, good, back, by, km: Math.round(roadKm + seaKm), days, volume, points: simple });
    economy[c.e].trade.push({ with: to, good, dir: 'out', days, by });
    economy[c.i].trade.push({ with: from, good, dir: 'in', days, by });
    if (back) {
      economy[c.i].trade.push({ with: from, good: back, dir: 'out', days, by });
      economy[c.e].trade.push({ with: to, good: back, dir: 'in', days, by });
    }
    links[c.e]++;
    links[c.i]++;
    routesAt[c.e]++;
    routesAt[c.i]++;
  }

  // villages feed their nearest town (no route drawn)
  if (majors.length) {
    const near = shortest(gr, n, majors);
    for (let k = 0; k < n; k++) {
      if (settlements[k].tier !== 'village') continue;
      const d = near.dist[k];
      const m = near.label[k];
      if (!(d <= VILLAGE_MAX_DAYS) || m < 0) continue;
      const steps = walk(gr, near, m, k);
      const by: TradeBy = steps.some((s) => s.e.by === 'sea') && steps.every((s) => s.e.by === 'sea') ? 'sea' : 'road';
      const days = Math.max(1, Math.round(d));
      const good = economy[k].export;
      economy[k].trade.push({ with: settlements[m].id, good, dir: 'out', days, by });
      economy[m].trade.push({ with: settlements[k].id, good, dir: 'in', days, by });
      links[k] += 1;
      links[m] += 0.25;
    }
  }
  return { routes, links, routesAt };
}
