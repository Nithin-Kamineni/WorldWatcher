/** Plan 12 S13: a ship as a battle map, one floor per deck (contract: ./types.ts). PURE and
 * seeded: integer hashes only (`hash3`), no trig at all - the hull is a half-width profile
 * (parabolic bow, square / round / pointed stern) sampled every half square. Golden in
 * ship.test.ts.
 *
 * The map is exactly `battleMapSquares('ship', s)`: the hull (lengthSq x beamSq, bow to the EAST)
 * sits `m` squares in from the top-left (m = 3, or 4 at a quay, whose strip runs along the bottom).
 * Floors, top to bottom: 'f1' Main deck, 'f2' Lower deck, 'f3' Orlop deck, 'f4' Hold.
 * - The main deck: rails are PATHS (they don't block sight), masts, the wheel, the anchor, hatches
 *   over the ladders, and an aft cabin with real walls + a door on a sloop or bigger.
 * - A lower deck: the hull is a closed WALL loop, split by bulkheads (each with a door at the
 *   centre line) into compartments named stern to bow; ladders sit at the same squares on every
 *   deck and never on a bulkhead. */
import { hash3 } from '../../atlas/childDetail';
import { mergeWalls } from '../city/interior';
import { battleMapSquares, normalizeShipSettings, SURROUND_LABELS, VESSELS } from './settings';
import { emptyFloor, type BattleFloorPlan, type BattleLayout, type BattleLightKind, type ShipSettings, type ShipVessel } from './types';

const r2 = (v: number) => Math.round(v * 100) / 100;

export const SHIP_FLOOR_NAMES = ['Main deck', 'Lower deck', 'Orlop deck', 'Hold'] as const;

const CABIN_LEN: Partial<Record<ShipVessel, number>> = { sloop: 3, brig: 4, galleon: 6, airship: 4 };

/** Compartments per deck below the main deck (index 0 = the lower deck), stern to bow. */
const COMPARTMENTS: Record<ShipVessel, string[][]> = {
  rowboat: [],
  longship: [],
  keelboat: [['Stores', 'Crew bunks']],
  sloop: [["Captain's stores", 'Galley', 'Crew quarters']],
  brig: [["Officers' quarters", 'Galley', 'Crew quarters', 'Sail locker'], ["Captain's stores", 'Brig', 'Cargo hold']],
  galleon: [
    ["Officers' quarters", 'Gun deck', 'Galley', 'Crew quarters', 'Sail locker'],
    ["Captain's stores", 'Brig', 'Crew quarters', 'Cable tier'],
    ['Powder magazine', 'Cargo hold', 'Bilge stores'],
  ],
  airship: [['Engine room', 'Crew quarters', 'Galley'], ['Cargo hold', 'Ballast tanks']],
};

const RAIL = '#5a3b22';

export function buildShip(input: ShipSettings): BattleLayout {
  const s = normalizeShipSettings(input);
  const v = VESSELS[s.vessel];
  const [mapW, mapH] = battleMapSquares('ship', s);
  const seed = s.seed | 0;
  const hs = (a: number, b: number, salt: number) => hash3(a, b, (seed ^ Math.imul(salt, 0x5bd1e995)) | 0);
  const dock = s.surround === 'dock';
  const m = dock ? 4 : 3;
  const L = v.lengthSq;
  const B = v.beamSq;
  const x0 = m;
  const y0 = m;
  const cy = y0 + B / 2;
  const stern: 'square' | 'round' | 'pointed' = s.vessel === 'longship' ? 'pointed' : s.vessel === 'rowboat' || s.vessel === 'keelboat' || s.vessel === 'airship' ? 'round' : 'square';
  const bowLen = Math.min(L * 0.35, B * 1.3);
  const sternLen = stern === 'square' ? Math.min(L * 0.2, B * 0.6) : stern === 'round' ? Math.min(L * 0.3, B / 2) : bowLen;
  /** Half the hull's width at map x. */
  const hw = (x: number): number => {
    const t = x - x0;
    if (t <= 0) return stern === 'square' ? (B / 2) * 0.85 : 0;
    if (t >= L) return 0;
    if (t > L - bowLen) {
      const q = (t - (L - bowLen)) / bowLen;
      return (B / 2) * (1 - q * q);
    }
    if (t < sternLen) {
      const q = (sternLen - t) / sternLen;
      if (stern === 'square') return (B / 2) * (1 - 0.15 * q * q);
      if (stern === 'round') return (B / 2) * Math.sqrt(Math.max(0, 1 - q * q));
      return (B / 2) * (1 - q * q);
    }
    return B / 2;
  };

  // --- Hull outline: top side stern -> bow, bottom side back; a point where hw = 0 once.
  const hull: number[] = [];
  const xs: number[] = [];
  for (let i = 0; i <= 2 * L; i++) xs.push(x0 + i / 2);
  for (const x of xs) hull.push(r2(x), r2(cy - hw(x)));
  for (let i = xs.length - 1; i >= 0; i--) if (hw(xs[i]) > 0) hull.push(r2(xs[i]), r2(cy + hw(xs[i])));
  const hullLoop = [...hull, hull[0], hull[1]];

  const floors: BattleFloorPlan[] = [];
  const main = emptyFloor('f1', SHIP_FLOOR_NAMES[0]);
  floors.push(main);
  const lit = (f: BattleFloorPlan, x: number, y: number, kind: BattleLightKind) => f.lights.push({ x: r2(x), y: r2(y), kind });

  // --- Surround (main deck only; the ground under every deck is the water / sky).
  if (dock) {
    const quayY = y0 + B + 1;
    main.areas.push({ ref: 'quay', name: 'Quay', shape: 'rect', x: 0, y: quayY, w: mapW, h: mapH - quayY, material: 'cobble', colour: '#8a8378', z: 0 });
    main.areas.push({ ref: 'wharf', name: 'Wharf edge', shape: 'rect', x: 0, y: quayY, w: mapW, h: 1, material: 'planks', colour: '#8a6a44', z: 1 });
    const lines: [number, number][] = [[x0 + 1.5, x0 + 0.5], [x0 + L - bowLen, x0 + L + 1]];
    lines.forEach(([hx, qx], i) => {
      main.areas.push({ ref: `bollard${i + 1}`, name: 'Bollard', shape: 'ellipse', x: r2(qx - 0.3), y: r2(quayY + 0.2), w: 0.6, h: 0.6, material: null, colour: '#3a3a3a', z: 2 });
      main.paths.push({ points: [r2(hx), r2(cy + hw(hx)), r2(qx), r2(quayY + 0.5)], style: 'solid', widthSq: 0.08, colour: '#c8b48a', overObjects: true });
    });
    main.notes.push({ kind: 'feature', x: r2(x0 + 0.5), y: r2(quayY + 0.5), text: 'Mooring lines - cut them to cast off' });
    const gx = x0 + Math.round(L * 0.55);
    const top = r2(cy + hw(gx + 0.5) - 0.4);
    main.areas.push({ ref: 'gangplank', name: 'Gangplank', shape: 'rect', x: gx, y: top, w: 1, h: r2(quayY + 0.5 - top), material: 'planks', colour: '#9a7650', z: 4 });
    main.notes.push({ kind: 'entrance', x: gx + 0.5, y: r2(quayY - 0.5), text: 'Gangplank' });
  } else if (s.surround === 'sky') {
    for (let i = 0; i < 3; i++) {
      const w = 3 + (hs(i, 1, 0x11) % 4);
      const h = 1 + (hs(i, 2, 0x11) % 2);
      const top = (hs(i, 3, 0x11) & 1) === 0;
      const x = Math.min(mapW - w, (hs(i, 4, 0x11) % Math.max(1, mapW - w + 1)));
      main.areas.push({ ref: `cloud${i + 1}`, name: 'Cloud', shape: 'ellipse', x, y: top ? 0.3 : mapH - h - 0.3, w, h, material: null, colour: '#ffffff', opacity: 0.45, z: 0 });
    }
  }

  // --- Main deck.
  main.areas.push({ ref: 'deck', name: SHIP_FLOOR_NAMES[0], shape: 'polygon', points: hull, material: 'planks', colour: '#9a7650', z: 1 });
  main.paths.push({ points: hull, style: 'solid', widthSq: 0.25, colour: RAIL, closed: true, sharp: true });

  // Aft cabin (sloop and bigger).
  const cabLen = CABIN_LEN[s.vessel];
  let cabinEnd = x0;
  if (cabLen) {
    let cx0 = x0 + 1;
    while (hw(cx0) < 1.6 && cx0 < x0 + L / 3) cx0++;
    const ya = Math.ceil(cy - hw(cx0) + 0.3);
    const yb = Math.floor(cy + hw(cx0) - 0.3);
    if (yb - ya >= 2) {
      const cx1 = cx0 + cabLen;
      cabinEnd = cx1;
      const dy = Math.floor((ya + yb) / 2);
      const edges = new Set<string>();
      for (let x = cx0; x < cx1; x++) edges.add(`h${x},${ya}`).add(`h${x},${yb}`);
      for (let y = ya; y < yb; y++) {
        edges.add(`v${cx0},${y}`);
        if (y !== dy) edges.add(`v${cx1},${y}`);
      }
      main.walls.push(...mergeWalls(edges, { x: 0, y: 0, w: mapW, h: mapH }));
      main.doors.push({ points: [cx1, dy, cx1, dy + 1] });
      main.areas.push({ ref: 'cabin', name: "Captain's cabin", shape: 'rect', x: cx0, y: ya, w: cabLen, h: yb - ya, material: 'planks', colour: '#7a5a3a', z: 2 });
      main.labels.push({ text: "Captain's cabin", x: r2(cx0 + cabLen / 2), y: r2((ya + yb) / 2), size: 'room' });
      lit(main, cx0 + cabLen / 2, ya + 0.5, 'lantern');
    }
  }

  // Masts, stern to bow.
  const mastNames = v.masts === 1 ? ['Mast'] : v.masts === 2 ? ['Mainmast', 'Foremast'] : ['Mizzenmast', 'Mainmast', 'Foremast'];
  const masts: number[] = [];
  for (let i = 0; i < v.masts; i++) {
    const mx = x0 + Math.round(L * (v.masts === 1 ? 0.5 : 0.3 + (0.42 * i) / (v.masts - 1)));
    masts.push(mx);
    main.areas.push({ ref: `mast${i + 1}`, name: mastNames[i], shape: 'ellipse', x: r2(mx - 0.5), y: r2(cy - 0.5), w: 1, h: 1, material: null, colour: '#4a3220', z: 3 });
    main.notes.push({ kind: 'feature', x: mx, y: r2(cy), text: s.vessel === 'airship' ? `${mastNames[i]} - the gasbag's rigging, climb DC 10` : `${mastNames[i]} - climb DC 10 to the yard` });
  }

  // Ladders (hatches): the same squares on every deck, clear of masts.
  const decks = s.decks;
  const ladders: [number, number][] = [];
  if (decks > 0) {
    const ly = B >= 5 ? Math.floor(cy) + 1 : y0 + 1;
    for (const share of L >= 20 ? [0.42, 0.68] : [0.5]) {
      let lx = x0 + Math.round(L * share);
      for (let k = 0; k < 6 && (masts.some((mx) => mx >= lx - 1 && mx <= lx + 2) || lx < cabinEnd + 1); k++) lx += 2;
      ladders.push([lx, ly]);
    }
  }
  const ladderArea = (f: BattleFloorPlan, i: number, name: string) => {
    const [lx, ly] = ladders[i];
    f.areas.push({ ref: `hatch${i + 1}`, name, shape: 'rect', x: lx, y: ly, w: 1, h: 1, material: null, colour: '#2e2216', z: 4, border: { style: 'solid', colour: RAIL, widthSq: 0.1 } });
  };
  ladders.forEach(([lx, ly], i) => {
    ladderArea(main, i, 'Hatch');
    main.notes.push({ kind: 'stairs', x: lx + 0.5, y: ly + 0.5, text: `Hatch - ladder down to the ${SHIP_FLOOR_NAMES[1].toLowerCase()}` });
  });

  // Fittings.
  if (s.vessel === 'rowboat') {
    for (const tx of [x0 + 1.3, x0 + 2.5]) main.areas.push({ ref: `thwart${tx}`, name: 'Thwart', shape: 'rect', x: r2(tx), y: r2(cy - hw(tx) + 0.2), w: 0.3, h: r2(2 * hw(tx) - 0.4), material: 'planks', colour: '#6a4a2e', z: 3 });
    main.notes.push({ kind: 'feature', x: r2(x0 + 2), y: r2(cy), text: 'Oars - two pairs' });
  } else if (s.vessel === 'longship') {
    for (let x = x0 + 4; x <= x0 + L - 5; x += 2) main.areas.push({ ref: `bench${x}`, name: 'Rowing bench', shape: 'rect', x, y: r2(cy - B / 2 + 0.7), w: 0.35, h: r2(B - 1.4), material: 'planks', colour: '#6a4a2e', z: 3 });
    main.notes.push({ kind: 'feature', x: r2(x0 + L / 2 + 1), y: r2(cy + 1), text: 'Rowing benches - half cover' });
  } else {
    const wx = cabinEnd > x0 ? cabinEnd + 1 : x0 + 2;
    main.props.push({ prop: 'ship-wheel', seed: 1 + (hs(1, 1, 0x21) % 8), x: wx, y: r2(cy), sizeSq: 1 });
    main.notes.push({ kind: 'feature', x: wx, y: r2(cy + 0.6), text: 'Helm' });
  }
  if (s.vessel !== 'airship') {
    const ax = x0 + L - bowLen * 0.6;
    main.props.push({ prop: 'anchor', seed: 1 + (hs(2, 2, 0x22) % 8), x: r2(ax), y: r2(cy - hw(ax) * 0.45), sizeSq: s.vessel === 'rowboat' ? 0.6 : 1.2, rot: 90 });
  } else {
    lit(main, x0 + 0.6, cy - 1, 'magic');
    lit(main, x0 + 0.6, cy + 1, 'magic');
    main.notes.push({ kind: 'feature', x: r2(x0 + 0.6), y: r2(cy), text: 'Elemental engine - a ring of bound fire at the stern' });
    main.notes.push({ kind: 'hazard', x: r2(x0 + L * 0.5), y: r2(cy - B / 2 + 0.6), text: 'Over the rail is a long fall' });
  }
  if (s.vessel !== 'rowboat') {
    // Lanterns along the port rail and at the bow.
    for (const share of L >= 20 ? [0.4, 0.75] : [0.6]) {
      const lx = x0 + L * share;
      lit(main, lx, cy - hw(lx) + 0.6, 'lantern');
    }
  }

  // --- Lower decks.
  let rooms = cabinEnd > x0 ? 1 : 0;
  const plans = COMPARTMENTS[s.vessel];
  for (let k = 1; k <= decks; k++) {
    const f = emptyFloor(`f${k + 1}`, SHIP_FLOOR_NAMES[k]);
    floors.push(f);
    f.areas.push({ ref: 'deck', name: SHIP_FLOOR_NAMES[k], shape: 'polygon', points: hull, material: 'planks', colour: k === 1 ? '#7d5f40' : '#6a5038', z: 1 });
    f.walls.push(hullLoop);
    const names = plans[k - 1] ?? ['Hold'];
    // Bulkheads near the even splits, jittered, never on a ladder, each compartment >= 2 long.
    const cuts: number[] = [];
    const n = names.length;
    for (let i = 1; i < n; i++) {
      let bx = x0 + Math.round((L * i) / n) + ((hs(i, k, 0x31) % 3) - 1);
      for (let t = 0; t < 4 && ladders.some(([lx]) => bx >= lx && bx <= lx + 1); t++) bx += t % 2 === 0 ? -2 : 4;
      const prev = cuts.length > 0 ? cuts[cuts.length - 1] : x0;
      if (bx - prev < 2 || x0 + L - bx < 2 || ladders.some(([lx]) => bx >= lx && bx <= lx + 1)) continue;
      cuts.push(bx);
    }
    const dy = Math.round(cy - 0.5);
    for (const bx of cuts) {
      const top = r2(cy - hw(bx));
      const bot = r2(cy + hw(bx));
      f.walls.push([bx, top, bx, dy], [bx, dy + 1, bx, bot]);
      f.doors.push({ points: [bx, dy, bx, dy + 1] });
    }
    const bounds = [x0, ...cuts, x0 + L];
    for (let i = 0; i + 1 < bounds.length; i++) {
      const name = names[Math.min(i, names.length - 1)];
      const xa = bounds[i];
      const xb = bounds[i + 1];
      const mx = (xa + xb) / 2;
      f.labels.push({ text: name, x: r2(mx), y: r2(cy), size: 'room' });
      rooms++;
      if (name === 'Powder magazine') {
        f.notes.push({ kind: 'hazard', x: r2(mx), y: r2(cy + 1), text: 'Powder magazine - no open flame' });
        continue;
      }
      if (name === 'Brig') f.notes.push({ kind: 'feature', x: r2(mx), y: r2(cy + 1), text: "Brig - a locked cell (DC 15 thieves' tools)" });
      const kind: BattleLightKind = name === 'Galley' ? 'hearth' : name === 'Engine room' ? 'magic' : 'lantern';
      // Off the label, inside the hull at this compartment's middle.
      lit(f, mx, cy - Math.min(hw(mx) - 0.5, 1), kind);
      if (name === 'Engine room') f.notes.push({ kind: 'hazard', x: r2(mx), y: r2(cy + 1), text: 'Engine room - fire damage to anyone touching the core' });
    }
    ladders.forEach(([lx, ly], i) => {
      ladderArea(f, i, 'Ladder');
      const below = k < decks ? ` and down to the ${SHIP_FLOOR_NAMES[k + 1].toLowerCase()}` : '';
      f.notes.push({ kind: 'stairs', x: lx + 0.5, y: ly + 0.5, text: `Ladder up to the ${SHIP_FLOOR_NAMES[k - 1].toLowerCase()}${below}` });
    });
  }

  const doors = floors.reduce((a, f) => a + f.doors.length, 0);
  return {
    kind: 'ship',
    settings: s,
    mapW,
    mapH,
    ground: s.surround === 'sky' ? { material: null, colour: '#9cc3e6' } : { material: 'water', colour: '#2f5f7a' },
    floors,
    summary: `${v.label} · ${floors.length} ${floors.length === 1 ? 'deck' : 'decks'} · ${rooms} ${rooms === 1 ? 'room' : 'rooms'}, ${doors} ${doors === 1 ? 'door' : 'doors'} · ${SURROUND_LABELS[s.surround].toLowerCase()}`,
  };
}
