/** Plan 12 S13: a multi-storey building as a battle map (contract: ./types.ts). PURE and seeded
 * (golden in building.test.ts).
 *
 * The GROUND floor is exactly S12's `buildInterior` (city/interior.ts) for the same use /
 * footprint / seed / door side / margin, so "Make battle map" from a city building and this
 * generator agree. Upper storeys and the cellar reuse the SAME room rectangles and the same
 * interior doors (so stairs line up and every room stays reachable), renamed for the storey, with
 * no exterior doors; walls are rebuilt from the room edges minus those doors.
 *
 * Floors, in array AND id order: 'f1' Ground floor, 'f2' First floor, ... up to the top storey,
 * then the cellar LAST ('f<storeys + 1>', "Cellar"). The roof is not a floor. The street / yard
 * margin is an area on the ground floor only (`ground` is null). */
import { mergeWalls, buildInterior } from '../city/interior';
import { USE_LABELS } from '../city/record';
import type { BuildingUse, InteriorResult } from '../city/types';
import { normalizeBuildingSettings } from './settings';
import { emptyFloor, type BattleFloorPlan, type BattleLayout, type BattleLightKind, type BuildingSettings } from './types';

export const STOREY_NAMES = ['Ground floor', 'First floor', 'Second floor', 'Third floor'] as const;
export const CELLAR_NAME = 'Cellar';

const MATERIAL_COLOURS: Record<string, string> = { planks: '#8a6a44', flagstone: '#8a8378', cobble: '#7d776c', dirt: '#7a6045', grass: '#5f7d3a' };
const colourOf = (m: string) => MATERIAL_COLOURS[m] ?? '#8a8378';

interface NameSpec {
  /** Names for the largest rooms, in order. */
  named: string[];
  /** Every other room (numbered when more than one). */
  rest: string;
}

const STONE_USES: ReadonlySet<BuildingUse> = new Set(['temple', 'keep', 'tower', 'hall']);

function upperNames(use: BuildingUse, top: boolean): NameSpec {
  switch (use) {
    case 'inn': return { named: top ? ["Landlord's room"] : [], rest: 'Guest room' };
    case 'shop': return { named: ['Parlour'], rest: 'Bedroom' };
    case 'house': return { named: [], rest: 'Bedroom' };
    case 'temple': return { named: ['Library'], rest: 'Clergy cell' };
    case 'hall': return { named: ['Council chamber'], rest: 'Office' };
    case 'keep': return top ? { named: ["Lord's chamber", 'Solar'], rest: 'Chamber' } : { named: ['Mess hall'], rest: 'Barracks' };
    case 'tower': return top ? { named: ['Observatory'], rest: 'Study' } : { named: ['Library'], rest: 'Study' };
    case 'manor': return { named: ['Master bedchamber', 'Gallery'], rest: 'Bedchamber' };
    default: return { named: [], rest: 'Loft' };
  }
}

function cellarNames(use: BuildingUse): NameSpec {
  switch (use) {
    case 'inn':
    case 'manor': return { named: ['Cellar', 'Wine cellar'], rest: 'Storeroom' };
    case 'temple': return { named: ['Crypt', 'Ossuary'], rest: 'Crypt' };
    case 'keep': return { named: ['Dungeon', 'Storeroom'], rest: 'Cell' };
    case 'tower': return { named: ['Vault'], rest: 'Store' };
    default: return { named: ['Cellar'], rest: 'Store' };
  }
}

function upperLight(use: BuildingUse, name: string): BattleLightKind {
  if (use === 'keep' || use === 'tower') return 'torch';
  if (/^(Guest|Bed|Master|Clergy|Study|Library|Lord|Landlord|Solar|Loft)/.test(name)) return 'candle';
  return 'lantern';
}

const half = (v: number) => Math.round(v * 2) / 2;

export function buildBuilding(input: BuildingSettings): BattleLayout {
  const s = normalizeBuildingSettings(input);
  const it: InteriorResult = buildInterior({ seed: s.seed, use: s.use, widthSq: s.widthSq, heightSq: s.heightSq, doorSide: s.doorSide, margin: s.margin });
  const rooms = it.rooms;
  const n = rooms.length;
  const inside = (i: number, x: number, y: number) => x > rooms[i].x && x < rooms[i].x + rooms[i].w && y > rooms[i].y && y < rooms[i].y + rooms[i].h;
  const roomAt = (x: number, y: number) => rooms.findIndex((_, i) => inside(i, x, y));
  const area = (i: number) => rooms[i].w * rooms[i].h;

  // The front room (behind the front door, doors[0]) and the stairs.
  const fd = it.doors[0].points;
  const fmx = (fd[0] + fd[2]) / 2;
  const fmy = (fd[1] + fd[3]) / 2;
  const frontIdx = Math.max(0, fd[1] === fd[3] ? Math.max(roomAt(fmx, fmy - 0.5), roomAt(fmx, fmy + 0.5)) : Math.max(roomAt(fmx - 0.5, fmy), roomAt(fmx + 0.5, fmy)));
  const namedStairs = rooms.findIndex((r) => r.name === 'Stairs');
  let stairsIdx = namedStairs;
  if (stairsIdx < 0) {
    stairsIdx = n === 1 ? 0 : -1;
    for (let i = 0; i < n; i++) if (i !== frontIdx && (stairsIdx < 0 || area(i) < area(stairsIdx))) stairsIdx = i;
  }
  const sr = rooms[stairsIdx];
  const stairX = namedStairs >= 0 ? sr.x + sr.w / 2 : sr.x + 1.5;
  const stairY = namedStairs >= 0 ? sr.y + sr.h / 2 : sr.y + 1.5;
  const multi = s.storeys > 1 || s.cellar;

  const interiorDoors = it.doors.filter((d) => !d.exterior);
  const closedWalls = () => {
    const edges = new Set<string>();
    for (const r of rooms) {
      for (let x = r.x; x < r.x + r.w; x++) edges.add(`h${x},${r.y}`).add(`h${x},${r.y + r.h}`);
      for (let y = r.y; y < r.y + r.h; y++) edges.add(`v${r.x},${y}`).add(`v${r.x + r.w},${y}`);
    }
    for (const d of interiorDoors) {
      const [x1, y1, x2, y2] = d.points;
      edges.delete(y1 === y2 ? `h${Math.min(x1, x2)},${y1}` : `v${x1},${Math.min(y1, y2)}`);
    }
    return mergeWalls(edges, it.outline);
  };
  /** Names for an upper floor / the cellar: the stairs room keeps "Stairs" (when it had it). */
  const rename = (spec: NameSpec): string[] => {
    const names: string[] = new Array(n).fill('');
    const order = rooms.map((_, i) => i).filter((i) => !(i === stairsIdx && namedStairs >= 0));
    order.sort((a, b) => area(b) - area(a) || a - b);
    // The rest are numbered in reading order (rooms run top to bottom, left to right).
    const restIdx = order.slice(spec.named.length).sort((a, b) => a - b);
    order.slice(0, spec.named.length).forEach((i, k) => (names[i] = spec.named[k]));
    restIdx.forEach((i, k) => (names[i] = restIdx.length > 1 ? `${spec.rest} ${k + 1}` : spec.rest));
    if (namedStairs >= 0) names[stairsIdx] = 'Stairs';
    return names;
  };

  const floors: BattleFloorPlan[] = [];
  let doorCount = 0;

  // --- Ground floor = the S12 interior.
  const g = emptyFloor('f1', STOREY_NAMES[0]);
  if (s.margin > 0) {
    const yard: Partial<Record<BuildingUse, [string, string]>> = { farm: ['Yard', 'dirt'], keep: ['Bailey', 'dirt'], manor: ['Garden', 'grass'], temple: ['Square', 'cobble'] };
    const [name, material] = yard[s.use] ?? ['Street', 'cobble'];
    g.areas.push({ ref: 'street', name, shape: 'rect', x: 0, y: 0, w: it.mapW, h: it.mapH, material, colour: colourOf(material), z: 0 });
  }
  for (const r of rooms) g.areas.push({ ref: r.ref, name: r.name, shape: 'rect', x: r.x, y: r.y, w: r.w, h: r.h, material: r.floor, colour: colourOf(r.floor), z: 1 });
  g.walls = it.walls.map((w) => [...w]);
  g.doors = it.doors.map((d) => ({ points: [...d.points] as [number, number, number, number], ...(d.secret ? { secret: true } : {}) }));
  g.lights = it.lights.map((l) => ({ ...l }));
  g.labels = it.labels.map((l) => ({ ...l, size: 'room' as const }));
  const out: Record<string, [number, number]> = { n: [0, -0.5], s: [0, 0.5], w: [-0.5, 0], e: [0.5, 0] };
  it.doors.forEach((d, i) => {
    const [x1, y1, x2, y2] = d.points;
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    if (d.exterior) {
      const o = it.outline;
      const side = y1 === y2 ? (y1 === o.y ? 'n' : 's') : x1 === o.x ? 'w' : 'e';
      // On the street just outside the door; on the door line when there is no street.
      const k = s.margin > 0 ? 1 : 0;
      g.notes.push({ kind: 'entrance', x: mx + k * out[side][0], y: my + k * out[side][1], text: i === 0 ? 'Front door' : 'Back door' });
    } else if (d.secret) g.notes.push({ kind: 'secret', x: mx, y: my, text: 'Secret door' });
  });
  const common = rooms.find((r) => r.name === 'Common room');
  if (s.use === 'inn' && common) {
    const across = s.doorSide === 'n' || s.doorSide === 's';
    const size = Math.min(3, Math.max(1.5, (across ? common.w : common.h) * 0.4));
    const x = across ? common.x + common.w * 0.3 : s.doorSide === 'e' ? common.x + 1 : common.x + common.w - 1;
    const y = across ? (s.doorSide === 's' ? common.y + 1 : common.y + common.h - 1) : common.y + common.h * 0.3;
    g.props.push({ prop: 'bar-counter', seed: 1 + (s.seed % 8), x: half(x), y: half(y), sizeSq: size, ...(across ? {} : { rot: 90 }) });
  }
  if (multi) g.notes.push({ kind: 'stairs', x: stairX, y: stairY, text: s.storeys > 1 && s.cellar ? 'Stairs up and down to the cellar' : s.storeys > 1 ? 'Stairs up' : 'Stairs down to the cellar' });
  floors.push(g);
  doorCount += g.doors.length;

  // --- Upper storeys and the cellar: same rooms, same interior doors, closed outer walls.
  const derived = (id: string, name: string, names: string[], material: string, light: (i: number) => BattleLightKind | null, stairText: string) => {
    const f = emptyFloor(id, name);
    rooms.forEach((r, i) => f.areas.push({ ref: r.ref, name: names[i], shape: 'rect', x: r.x, y: r.y, w: r.w, h: r.h, material, colour: colourOf(material), z: 1 }));
    f.walls = closedWalls();
    f.doors = interiorDoors.map((d) => ({ points: [...d.points] as [number, number, number, number], ...(d.secret ? { secret: true } : {}) }));
    rooms.forEach((r, i) => {
      const k = light(i);
      if (k) f.lights.push({ x: half(r.x + r.w / 2), y: half(r.y + r.h / 2) - 0.5, kind: k });
      f.labels.push({ text: names[i], x: r.x + r.w / 2, y: r.y + r.h / 2, size: 'room' });
    });
    f.notes.push({ kind: 'stairs', x: stairX, y: stairY, text: stairText });
    for (const d of f.doors) if (d.secret) f.notes.push({ kind: 'secret', x: (d.points[0] + d.points[2]) / 2, y: (d.points[1] + d.points[3]) / 2, text: 'Secret door' });
    floors.push(f);
    doorCount += f.doors.length;
  };
  for (let k = 2; k <= s.storeys; k++) {
    const top = k === s.storeys;
    const names = rename(upperNames(s.use, top));
    derived(`f${k}`, STOREY_NAMES[k - 1], names, STONE_USES.has(s.use) ? 'flagstone' : 'planks', (i) => upperLight(s.use, names[i]), top ? 'Stairs down' : 'Stairs up and down');
  }
  if (s.cellar) {
    const names = rename(cellarNames(s.use));
    const lamp: BattleLightKind = s.use === 'temple' ? 'candle' : s.use === 'keep' || s.use === 'tower' ? 'torch' : 'lantern';
    // A cellar is dark: only the foot of the stairs is lit.
    derived(`f${s.storeys + 1}`, CELLAR_NAME, names, 'flagstone', (i) => (i === stairsIdx ? lamp : null), 'Stairs up');
  }

  const roomCount = n * floors.length;
  return {
    kind: 'building',
    settings: s,
    mapW: it.mapW,
    mapH: it.mapH,
    ground: null,
    floors,
    summary: `${USE_LABELS[s.use]} · ${s.storeys} ${s.storeys === 1 ? 'storey' : 'storeys'}${s.cellar ? ' + cellar' : ''} · ${roomCount} rooms, ${doorCount} doors`,
  };
}
