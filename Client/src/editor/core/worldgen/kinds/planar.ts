/** Plan 12 S13: the planar diagram generator - a cosmology drawn as a diagram, with no distances
 * (the New map "Planar" kind: a square canvas, nominal units). Pure and seeded: integer hashes
 * (`hash3`), polynomial trig (`sinT` / `cosT` in turns), sqrt - no Math.random / sin / cos / pow.
 *
 * Layouts:
 *   great-wheel  the Material Plane with the Feywild and Shadowfell at the centre, the Ethereal ring,
 *                the four Inner Planes and the Outlands (with Sigil) around it, the Astral Sea ring,
 *                and the 16 Outer Planes on the wheel, Mount Celestia at the top. Seeded: which outer
 *                planes have a gate-town link to the Outlands, and the portals.
 *   world-tree   a trunk with the Material Plane on it, realms on the branches above and the roots
 *                below, the Feywild and Shadowfell beside the middle.
 *   astral-sea   the Material Plane cluster in the middle of the Astral Sea, divine dominions as
 *                islands around it, linked by currents (a spanning tree + extra).
 *   custom       N (3..20) generated homebrew planes with themes and alignments, placed without
 *                overlap, linked by a seeded connected graph (spanning tree + extra).
 *
 * Everything is placed relative to the canvas: S = the short side, centred. ONE golden
 * (`planar.test.ts`). */
import { hash3 } from '../../atlas/childDetail';
import { cosT, sinT } from '../../props/math';

// ------------------------------------------------------------------------------ settings

export const PLANAR_LAYOUTS = ['great-wheel', 'world-tree', 'astral-sea', 'custom'] as const;
export type PlanarLayout = (typeof PLANAR_LAYOUTS)[number];

export const PLANE_THEMES = ['material', 'fey', 'shadow', 'good', 'evil', 'law', 'chaos', 'neutral', 'air', 'earth', 'fire', 'water', 'ethereal', 'astral'] as const;
export type PlaneTheme = (typeof PLANE_THEMES)[number];

export const PLANE_THEME_COLOURS: Record<PlaneTheme, string> = {
  material: '#6f9a5a',
  fey: '#5fbf8a',
  shadow: '#4b4560',
  good: '#d9a93a',
  evil: '#8e1f24',
  law: '#6d7f99',
  chaos: '#7d4fa6',
  neutral: '#8a9384',
  air: '#a9d3ea',
  earth: '#8a6a3a',
  fire: '#e2572b',
  water: '#2f6fb8',
  ethereal: '#b8c4d6',
  astral: '#8fa3d9',
};

export const PLANE_THEME_LABELS: Record<PlaneTheme, string> = {
  material: 'Material',
  fey: 'Fey echo',
  shadow: 'Shadow echo',
  good: 'Good',
  evil: 'Evil',
  law: 'Law',
  chaos: 'Chaos',
  neutral: 'Neutral',
  air: 'Air',
  earth: 'Earth',
  fire: 'Fire',
  water: 'Water',
  ethereal: 'Ethereal',
  astral: 'Astral',
};

export interface PlanarSettings {
  seed: number;
  layout: PlanarLayout;
  /** Custom layout only: how many planes, 3..20. */
  planes: number;
  /** 0..1 extra links / currents / gates beyond the ones that hold the diagram together. */
  links: number;
  /** 0..1 how many links get a portal. */
  portals: number;
  /** Name the planes and add a legend. */
  labels: boolean;
}

export const PLANAR_DEFAULTS: PlanarSettings = { seed: 1, layout: 'great-wheel', planes: 8, links: 0.4, portals: 0.4, labels: true };

export function normalizePlanar(raw: unknown): PlanarSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const D = PLANAR_DEFAULTS;
  const unit = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d);
  return {
    seed: typeof r.seed === 'number' && Number.isFinite(r.seed) ? Math.min(2147483647, Math.max(0, Math.floor(r.seed))) : D.seed,
    layout: (PLANAR_LAYOUTS as readonly string[]).includes(r.layout as string) ? (r.layout as PlanarLayout) : D.layout,
    planes: typeof r.planes === 'number' && Number.isFinite(r.planes) ? Math.min(20, Math.max(3, Math.round(r.planes))) : D.planes,
    links: unit(r.links, D.links),
    portals: unit(r.portals, D.portals),
    labels: typeof r.labels === 'boolean' ? r.labels : D.labels,
  };
}

// ------------------------------------------------------------------------------ result

export interface Plane {
  id: string;
  name: string;
  theme: PlaneTheme;
  /** Centre and radius, image px. */
  x: number;
  y: number;
  r: number;
  /** A ring (Ethereal, Astral): drawn as a closed outline around the centre, not a disc. */
  ring?: boolean;
  /** A short alignment / theme note ("Lawful good", "Elemental fire"). */
  alignment?: string;
}

export type PlanarLinkKind = 'link' | 'gate' | 'current' | 'branch' | 'root';

export interface PlanarLink {
  a: string;
  b: string;
  kind: PlanarLinkKind;
  /** Image px polyline (centre to centre; branch / root / current links bend). */
  points: number[];
}

export interface Portal {
  ref: string;
  a: string;
  b: string;
  x: number;
  y: number;
  name: string;
  why: string;
}

export interface PlanarResult {
  settings: PlanarSettings;
  width: number;
  height: number;
  planes: Plane[];
  links: PlanarLink[];
  portals: Portal[];
  /** Decorative strokes that are not plane-to-plane links (the world tree's trunk). */
  strokes: Array<{ ref: string; kind: 'trunk'; points: number[] }>;
  /** A hub pin (the great wheel's Sigil, in the Outlands). */
  hub: { name: string; x: number; y: number; plane: string } | null;
  /** Legend entries (swatch centre, image px) - only the themes in use. */
  legend: { title: string; x: number; y: number; size: number; entries: Array<{ theme: PlaneTheme; label: string; x: number; y: number }> };
}

/** What the writer keeps in the Planes layer's `params.planar`. */
export interface PlanarRecord {
  layout: PlanarLayout;
  settings: PlanarSettings;
  planes: Array<{ id: string; name: string; theme: PlaneTheme; x: number; y: number; r: number; ring?: boolean }>;
  links: Array<[string, string]>;
  portals?: Array<{ name: string; a: string; b: string; x: number; y: number; why: string; pinId?: string }>;
}

export interface PlanarInput {
  width: number;
  height: number;
}

// ------------------------------------------------------------------------------ data

/** The 16 Outer Planes clockwise from the top (generic / SRD-safe names). */
const OUTER: Array<[string, PlaneTheme, string]> = [
  ['Mount Celestia', 'good', 'Lawful good'],
  ['Bytopia', 'good', 'Lawful / neutral good'],
  ['Elysium', 'good', 'Neutral good'],
  ['The Beastlands', 'good', 'Neutral / chaotic good'],
  ['Arborea', 'good', 'Chaotic good'],
  ['Ysgard', 'chaos', 'Chaotic neutral / good'],
  ['Limbo', 'chaos', 'Chaotic neutral'],
  ['Pandemonium', 'chaos', 'Chaotic neutral / evil'],
  ['The Abyss', 'evil', 'Chaotic evil'],
  ['Carceri', 'evil', 'Chaotic / neutral evil'],
  ['Hades (Gray Waste)', 'evil', 'Neutral evil'],
  ['Gehenna', 'evil', 'Neutral / lawful evil'],
  ['The Nine Hells', 'evil', 'Lawful evil'],
  ['Acheron', 'law', 'Lawful neutral / evil'],
  ['Mechanus', 'law', 'Lawful neutral'],
  ['Arcadia', 'law', 'Lawful neutral / good'],
];

const TREE_CANOPY: Array<[string, PlaneTheme]> = [
  ['Hall of Valor', 'chaos'],
  ['Sky Halls', 'good'],
  ['Bright Fields', 'good'],
  ['Realm of the High Gods', 'law'],
  ["Eagle's Eyrie", 'neutral'],
  ['Golden Grove', 'good'],
  ['Halls of Light', 'law'],
  ['Storm Crown', 'air'],
];
const TREE_ROOTS: Array<[string, PlaneTheme]> = [
  ['Realm of the Dead', 'evil'],
  ['Frost Deeps', 'water'],
  ['Fire Roots', 'fire'],
  ['Serpent Hollow', 'evil'],
  ['Mist Realm', 'neutral'],
  ['Stone Underworld', 'earth'],
];

const DOM_ADJ = ['Shining', 'Iron', 'Burning', 'Silver', 'Hidden', 'Shattered', 'Eternal', 'Brazen', 'Crimson', 'Starlit', 'Golden', 'Weeping'];
const DOM_NOUN = ['Citadel', 'Throne', 'Garden', 'Forge', 'Bastion', 'Court', 'Isle', 'Halls', 'Spire', 'Vault', 'Sanctum', 'Reach'];
const CUSTOM_A = ['Ar', 'Bel', 'Cyr', 'Dra', 'El', 'Fen', 'Gal', 'Hy', 'Is', 'Ka', 'Lor', 'Mor', 'Nex', 'Or', 'Py', 'Quel', 'Ry', 'Sha', 'Tor', 'Ul', 'Vex', 'Xi', 'Yr', 'Zan'];
const CUSTOM_B = ['ath', 'eon', 'ia', 'os', 'ar', 'une', 'ix', 'al', 'enor', 'ys', 'oth', 'ael'];
const CUSTOM_KIND = ['Reach', 'Expanse', 'Realm', 'Deep', 'Wilds', 'Heights', 'Mire', 'Spheres', 'Wastes', 'Gardens'];
const CUSTOM_THEMES: PlaneTheme[] = ['good', 'evil', 'law', 'chaos', 'neutral', 'air', 'earth', 'fire', 'water', 'fey', 'shadow'];
const THEME_ALIGN: Partial<Record<PlaneTheme, string>> = { good: 'Good', evil: 'Evil', law: 'Lawful', chaos: 'Chaotic', neutral: 'Neutral', air: 'Elemental air', earth: 'Elemental earth', fire: 'Elemental fire', water: 'Elemental water', fey: 'Wild and fey', shadow: 'Shadow and death', material: 'The mortal world' };
const PORTAL_ADJ = ['Silver', 'Shrouded', 'Burning', 'Whispering', 'Broken', 'Ever-open', 'Moonlit', 'Iron', 'Singing', 'Bone'];
const PORTAL_NOUN = ['Gate', 'Arch', 'Door', 'Mirror', 'Well', 'Stair', 'Vortex', 'Ring'];

const r01 = (a: number, b: number, seed: number) => hash3(a, b, seed) / 4294967296;
const sq = (v: number) => v * v;
const round1 = (v: number) => Math.round(v * 10) / 10;

// ------------------------------------------------------------------------------ build

export function buildPlanar(input: PlanarInput, raw: Partial<PlanarSettings> | PlanarSettings = {}): PlanarResult {
  const settings = normalizePlanar({ ...PLANAR_DEFAULTS, ...raw });
  const width = Math.max(64, input.width);
  const height = Math.max(64, input.height);
  const S = Math.min(width, height);
  const cx = width / 2;
  const cy = height / 2;
  const seed = settings.seed;
  const planes: Plane[] = [];
  const links: PlanarLink[] = [];
  const strokes: PlanarResult['strokes'] = [];
  let hub: PlanarResult['hub'] = null;
  const P = (id: string, name: string, theme: PlaneTheme, x: number, y: number, r: number, extra: Partial<Plane> = {}): Plane => {
    const p: Plane = { id, name, theme, x: round1(x), y: round1(y), r: round1(r), ...(THEME_ALIGN[theme] && !extra.ring ? { alignment: THEME_ALIGN[theme] } : {}), ...extra };
    planes.push(p);
    return p;
  };
  const byId = (id: string) => planes.find((p) => p.id === id)!;
  const straight = (a: string, b: string, kind: PlanarLinkKind) => {
    const A = byId(a);
    const B = byId(b);
    links.push({ a, b, kind, points: [A.x, A.y, B.x, B.y] });
  };
  /** A bent link: the midpoint pushed sideways by a hashed amount (currents). */
  const bent = (a: string, b: string, kind: PlanarLinkKind, salt: number, amt: number) => {
    const A = byId(a);
    const B = byId(b);
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    const off = (r01(salt, 3, seed ^ 0x7e1) * 2 - 1) * amt;
    links.push({ a, b, kind, points: [A.x, A.y, round1((A.x + B.x) / 2 - dy * off), round1((A.y + B.y) / 2 + dx * off), B.x, B.y] });
  };
  const at = (turn: number, rad: number): [number, number] => [cx + cosT(turn) * rad, cy + sinT(turn) * rad];

  if (settings.layout === 'great-wheel') {
    // 0.9: leaves the top-left corner clear for the legend
    const K = 0.9;
    P('material', 'Material Plane', 'material', cx, cy, K * 0.05 * S, { alignment: 'The mortal world' });
    P('feywild', 'Feywild', 'fey', cx - K * 0.1 * S, cy, K * 0.032 * S);
    P('shadowfell', 'Shadowfell', 'shadow', cx + K * 0.1 * S, cy, K * 0.032 * S);
    P('ethereal', 'Ethereal Plane', 'ethereal', cx, cy, K * 0.165 * S, { ring: true });
    const inner: Array<[string, string, PlaneTheme, number]> = [
      ['air', 'Elemental Plane of Air', 'air', 0.625],
      ['fire', 'Elemental Plane of Fire', 'fire', 0.875],
      ['earth', 'Elemental Plane of Earth', 'earth', 0.125],
      ['water', 'Elemental Plane of Water', 'water', 0.375],
    ];
    for (const [id, name, theme, turn] of inner) {
      const [x, y] = at(turn, K * 0.235 * S);
      P(id, name, theme, x, y, K * 0.04 * S);
    }
    const [ox, oy] = at(0.25, K * 0.235 * S);
    P('outlands', 'The Outlands', 'neutral', ox, oy, K * 0.045 * S, { alignment: 'True neutral' });
    hub = { name: 'Sigil, City of Doors', x: round1(ox), y: round1(oy + K * 0.012 * S), plane: 'outlands' };
    P('astral', 'Astral Sea', 'astral', cx, cy, K * 0.305 * S, { ring: true });
    OUTER.forEach(([name, theme, align], i) => {
      const [x, y] = at(i / 16 - 0.25, K * 0.405 * S);
      P(`outer${i}`, name, theme, x, y, K * 0.072 * S, { alignment: align });
    });
    straight('material', 'feywild', 'link');
    straight('material', 'shadowfell', 'link');
    for (const [id] of inner) straight('material', id, 'link');
    straight('material', 'outlands', 'link');
    for (let i = 0; i < 16; i++) straight(`outer${i}`, `outer${(i + 1) % 16}`, 'link');
    const gates = Math.round(settings.links * 16);
    const order = Array.from({ length: 16 }, (_, i) => i).sort((a, b) => hash3(a, 9, seed) - hash3(b, 9, seed) || a - b);
    for (const i of order.slice(0, gates).sort((a, b) => a - b)) straight('outlands', `outer${i}`, 'gate');
  } else if (settings.layout === 'world-tree') {
    const nC = 4 + (hash3(1, 1, seed) % 3);
    const nR = 3 + (hash3(2, 2, seed) % 2);
    const pickN = <T>(list: T[], k: number, salt: number): T[] =>
      list
        .map((v, i) => [v, hash3(i, salt, seed)] as const)
        .sort((a, b) => a[1] - b[1])
        .slice(0, k)
        .map((e) => e[0]);
    const trunkTop = cy - 0.24 * S;
    const trunkBase = cy + 0.3 * S;
    strokes.push({ ref: 'trunk', kind: 'trunk', points: [round1(cx), round1(trunkBase), round1(cx + 0.01 * S), round1(cy), round1(cx), round1(trunkTop)] });
    P('material', 'Midworld (Material Plane)', 'material', cx, cy + 0.02 * S, 0.06 * S, { alignment: 'The mortal world' });
    P('feywild', 'Feywild', 'fey', cx - 0.17 * S, cy + 0.04 * S, 0.045 * S);
    P('shadowfell', 'Shadowfell', 'shadow', cx + 0.17 * S, cy + 0.04 * S, 0.045 * S);
    pickN(TREE_CANOPY, nC, 5).forEach(([name, theme], i) => {
      const t = (i + 0.5) / nC;
      const lift = 1 - 4 * sq(t - 0.5);
      const x = cx + (t - 0.5) * 0.82 * S + (r01(i, 6, seed) - 0.5) * 0.02 * S;
      const y = cy - 0.3 * S - 0.12 * S * lift + (r01(i, 7, seed) - 0.5) * 0.02 * S;
      P(`canopy${i}`, name, theme, x, y, 0.055 * S);
    });
    pickN(TREE_ROOTS, nR, 8).forEach(([name, theme], i) => {
      const t = (i + 0.5) / nR;
      const drop = 1 - 4 * sq(t - 0.5);
      const x = cx + (t - 0.5) * 0.72 * S + (r01(i, 9, seed) - 0.5) * 0.02 * S;
      const y = cy + 0.33 * S + 0.06 * S * drop;
      P(`root${i}`, name, theme, x, y, 0.05 * S);
    });
    straight('material', 'feywild', 'link');
    straight('material', 'shadowfell', 'link');
    const branch = (id: string, kind: 'branch' | 'root') => {
      const p = byId(id);
      const ay = kind === 'branch' ? trunkTop + 0.06 * S * (1 - Math.abs(p.x - cx) / (0.45 * S)) : trunkBase - 0.04 * S;
      const mx = (cx + p.x) / 2;
      const my = kind === 'branch' ? Math.min(ay, p.y) + (Math.abs(ay - p.y) * 0.25) : Math.max(ay, p.y) - Math.abs(ay - p.y) * 0.25;
      links.push({ a: 'material', b: id, kind, points: [round1(cx), round1(ay), round1(mx), round1(my), p.x, p.y] });
    };
    for (let i = 0; i < nC; i++) branch(`canopy${i}`, 'branch');
    for (let i = 0; i < nR; i++) branch(`root${i}`, 'root');
    // bridges between neighbouring realms (rainbow bridges, rivers of the dead)
    const pairs: Array<[string, string]> = [];
    for (let i = 0; i + 1 < nC; i++) pairs.push([`canopy${i}`, `canopy${i + 1}`]);
    for (let i = 0; i + 1 < nR; i++) pairs.push([`root${i}`, `root${i + 1}`]);
    const extra = Math.round(settings.links * pairs.length);
    pairs
      .map((p, i) => [p, hash3(i, 10, seed)] as const)
      .sort((a, b) => a[1] - b[1])
      .slice(0, extra)
      .map((e) => e[0])
      .sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]))
      .forEach(([a, b], i) => bent(a, b, 'link', 100 + i, 0.15));
  } else {
    // astral-sea / custom: a centre plus N islands placed without overlap, then a connected graph
    const custom = settings.layout === 'custom';
    const ids: string[] = [];
    if (custom) {
      ids.push(P('prime', 'The Prime', 'material', cx, cy, 0.06 * S, { alignment: 'The mortal world' }).id);
    } else {
      P('astral', 'Astral Sea', 'astral', cx, cy, 0.47 * S, { ring: true });
      ids.push(P('material', 'Material Plane', 'material', cx, cy, 0.055 * S, { alignment: 'The mortal world' }).id);
      P('feywild', 'Feywild', 'fey', cx - 0.085 * S, cy + 0.045 * S, 0.028 * S);
      P('shadowfell', 'Shadowfell', 'shadow', cx + 0.085 * S, cy + 0.045 * S, 0.028 * S);
      straight('material', 'feywild', 'link');
      straight('material', 'shadowfell', 'link');
    }
    const N = custom ? settings.planes - 1 : 7 + (hash3(3, 3, seed) % 4);
    const usedNames = new Set(planes.map((p) => p.name));
    const k = Math.min(1, Math.sqrt(8 / Math.max(1, N)));
    for (let i = 0; i < N; i++) {
      let placed = false;
      let rr = S * (0.04 + 0.03 * r01(i, 11, seed)) * (custom ? Math.max(0.6, k) : 1);
      for (let t = 0; t < 600 && !placed; t++) {
        if (t && t % 150 === 0) rr *= 0.85;
        let x: number;
        let y: number;
        if (custom) {
          x = cx + (r01(i * 997 + t, 12, seed) - 0.5) * (S - 2 * rr - 0.06 * S);
          y = cy + (r01(i * 997 + t, 13, seed) - 0.5) * (S - 2 * rr - 0.06 * S);
        } else {
          const turn = r01(i * 997 + t, 12, seed);
          const rad = (0.2 + 0.2 * r01(i * 997 + t, 13, seed)) * S;
          [x, y] = at(turn, rad);
        }
        let ok = true;
        for (const p of planes) {
          if (p.ring) continue;
          if (sq(p.x - x) + sq(p.y - y) < sq(p.r + rr + 0.025 * S)) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        placed = true;
        let name = '';
        let theme: PlaneTheme;
        if (custom) {
          theme = CUSTOM_THEMES[hash3(i, 14, seed) % CUSTOM_THEMES.length];
          for (let q = 0; q < 20 && (!name || usedNames.has(name)); q++) {
            const a = CUSTOM_A[hash3(i, 15 + q, seed) % CUSTOM_A.length];
            const b = CUSTOM_B[hash3(i, 40 + q, seed) % CUSTOM_B.length];
            const kk = CUSTOM_KIND[hash3(i, 70 + q, seed) % CUSTOM_KIND.length];
            name = `The ${a}${b} ${kk}`;
          }
        } else {
          theme = (['good', 'evil', 'law', 'chaos', 'neutral'] as const)[hash3(i, 14, seed) % 5];
          for (let q = 0; q < 20 && (!name || usedNames.has(name)); q++) name = `The ${DOM_ADJ[hash3(i, 15 + q, seed) % DOM_ADJ.length]} ${DOM_NOUN[hash3(i, 40 + q, seed) % DOM_NOUN.length]}`;
        }
        usedNames.add(name);
        ids.push(P(`${custom ? 'plane' : 'dominion'}${i}`, name, theme, x, y, rr).id);
      }
    }
    // spanning tree (Prim) over ids + extra shortest edges
    const pts = ids.map(byId);
    const M = pts.length;
    const inT = new Uint8Array(M);
    const best = new Float64Array(M).fill(Infinity);
    const from = new Int32Array(M).fill(0);
    inT[0] = 1;
    for (let j = 1; j < M; j++) best[j] = sq(pts[j].x - pts[0].x) + sq(pts[j].y - pts[0].y);
    const have = new Set<string>();
    const kind: PlanarLinkKind = custom ? 'link' : 'current';
    const add = (a: number, b: number, salt: number) => {
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      if (have.has(key)) return;
      have.add(key);
      if (custom) straight(pts[a].id, pts[b].id, kind);
      else bent(pts[a].id, pts[b].id, kind, salt, 0.18);
    };
    for (let s = 1; s < M; s++) {
      let m = -1;
      for (let j = 0; j < M; j++) if (!inT[j] && (m < 0 || best[j] < best[m])) m = j;
      inT[m] = 1;
      add(from[m], m, s);
      for (let j = 0; j < M; j++) {
        if (inT[j]) continue;
        const d = sq(pts[j].x - pts[m].x) + sq(pts[j].y - pts[m].y);
        if (d < best[j]) {
          best[j] = d;
          from[j] = m;
        }
      }
    }
    const cand: Array<[number, number, number]> = [];
    for (let a = 0; a < M; a++) for (let b = a + 1; b < M; b++) cand.push([sq(pts[a].x - pts[b].x) + sq(pts[a].y - pts[b].y), a, b]);
    cand.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
    const extra = Math.round(settings.links * M * 0.6);
    for (let i = 0, added = 0; i < cand.length && added < extra; i++) {
      const [, a, b] = cand[i];
      const key = `${a}-${b}`;
      if (have.has(key)) continue;
      add(a, b, 500 + i);
      added++;
    }
  }

  // portals on a hashed choice of links
  const portals: Portal[] = [];
  const nP = Math.min(links.length, Math.round(settings.portals * 6));
  const chosen = links
    .map((_l, i) => [i, hash3(i, 21, seed)] as const)
    .sort((a, b) => a[1] - b[1] || a[0] - b[0])
    .slice(0, nP)
    .map((e) => e[0])
    .sort((a, b) => a - b);
  const pNames = new Set<string>();
  for (const li of chosen) {
    const l = links[li];
    const A = byId(l.a);
    const B = byId(l.b);
    // the point on the link half way between the two rims
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const t = (A.r + (len - A.r - B.r) / 2) / len;
    let x = A.x + dx * t;
    let y = A.y + dy * t;
    if (l.points.length === 6) {
      // bent link: its middle control point
      x = l.points[2];
      y = l.points[3];
    }
    let name = '';
    for (let q = 0; q < 20 && (!name || pNames.has(name)); q++) name = `The ${PORTAL_ADJ[hash3(li, 22 + q, seed) % PORTAL_ADJ.length]} ${PORTAL_NOUN[hash3(li, 50 + q, seed) % PORTAL_NOUN.length]}`;
    pNames.add(name);
    portals.push({ ref: `p${portals.length}`, a: l.a, b: l.b, x: round1(x), y: round1(y), name, why: `A standing portal on the way between ${A.name} and ${B.name}.` });
  }

  // legend: the themes in use (discs only), top-left corner
  const used: PlaneTheme[] = [];
  for (const t of PLANE_THEMES) if (planes.some((p) => !p.ring && p.theme === t)) used.push(t);
  // two columns once there are more than six, so the block stays in the corner
  const lx = cx - S / 2 + 0.03 * S;
  const ly = cy - S / 2 + 0.055 * S;
  const step = 0.022 * S;
  const rows = used.length > 6 ? Math.ceil(used.length / 2) : used.length;
  const legend = { title: 'Planes', x: round1(lx), y: round1(ly - step), size: round1(0.013 * S), entries: used.map((t, i) => ({ theme: t, label: PLANE_THEME_LABELS[t], x: round1(lx + Math.floor(i / rows) * 0.085 * S), y: round1(ly + (i % rows) * step) })) };

  return { settings, width, height, planes, links, portals, strokes, hub, legend };
}

// ------------------------------------------------------------------------------ helpers

/** Is the link graph connected over every disc plane? */
export function planarConnected(r: Pick<PlanarResult, 'planes' | 'links'>): boolean {
  const ids = r.planes.filter((p) => !p.ring).map((p) => p.id);
  if (!ids.length) return true;
  const adj = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const l of r.links) {
    adj.get(l.a)?.push(l.b);
    adj.get(l.b)?.push(l.a);
  }
  const seen = new Set([ids[0]]);
  const q = [ids[0]];
  while (q.length)
    for (const nb of adj.get(q.pop()!) ?? [])
      if (!seen.has(nb)) {
        seen.add(nb);
        q.push(nb);
      }
  return ids.every((id) => seen.has(id));
}

/** Pairs of disc planes that overlap (should be none). */
export function planarOverlaps(r: Pick<PlanarResult, 'planes'>): Array<[string, string]> {
  const discs = r.planes.filter((p) => !p.ring);
  const out: Array<[string, string]> = [];
  for (let i = 0; i < discs.length; i++)
    for (let j = i + 1; j < discs.length; j++) {
      const a = discs[i];
      const b = discs[j];
      if (sq(a.x - b.x) + sq(a.y - b.y) < sq(a.r + b.r)) out.push([a.id, b.id]);
    }
  return out;
}

/** A closed ring's outline (flat image px), `n` vertices. */
export function ringPoints(x: number, y: number, r: number, n = 48): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(round1(x + cosT(i / n) * r), round1(y + sinT(i / n) * r));
  return out;
}

export function planarSummary(r: { layout?: PlanarLayout; settings?: PlanarSettings; planes: ReadonlyArray<{ ring?: boolean }>; links: ReadonlyArray<unknown>; portals?: ReadonlyArray<unknown> }): string {
  const layout = r.layout ?? r.settings?.layout ?? 'custom';
  const discs = r.planes.filter((p) => !p.ring).length;
  const rings = r.planes.length - discs;
  const parts = [`${discs} planes`, `${r.links.length} links`];
  if (rings) parts.push(`${rings} ring${rings === 1 ? '' : 's'}`);
  if (r.portals?.length) parts.push(`${r.portals.length} portal${r.portals.length === 1 ? '' : 's'}`);
  return `${layout.replace('-', ' ')}: ${parts.join(', ')}`;
}

export function planarFingerprint(r: PlanarResult): string {
  const text = JSON.stringify({ p: r.planes, l: r.links, o: r.portals, s: r.strokes, h: r.hub, g: r.legend });
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, '0');
}
