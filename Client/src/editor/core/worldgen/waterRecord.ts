/** Plan 12 S3: `doc.worldgen.water` - what the water stage made, in people's units.
 *
 * Like the rest of the record, NOT the cells: the per-river facts (order, flow, length, where it
 * ends, how far boats go), the lakes, falls and rapids, deltas, wetlands and karst - each with
 * image px - so a query, the chat or a later stage (S6 portage towns, F1 travel, F11 trade) reads
 * them without rerunning anything. Lengths and areas are km / km² (the map's own km per px, else
 * a nominal Earth-size world - `nominalScale` says which). The courses themselves are the
 * `doc.rivers` items with the same ids, which is what makes a generated river re-drawable.
 *
 * Pure; normalised field by field (an unknown kind drops the entry), so an older or hand-made
 * record never reaches the UI malformed. No imports from the engine (record.ts reads it). */

export const LAKE_KINDS = ['fresh', 'salt', 'salt-flat'] as const;
export const FALL_KINDS = ['waterfall', 'rapids'] as const;
export const WETLAND_KINDS = ['marsh', 'fen', 'mangrove'] as const;
export const CAVE_KINDS = ['limestone', 'lava-tube'] as const;
export const RIVER_MOUTHS = ['sea', 'lake', 'river', 'basin', 'edge'] as const;

export const LAKE_LABEL: Record<(typeof LAKE_KINDS)[number], string> = { fresh: 'Lake', salt: 'Salt lake', 'salt-flat': 'Salt flat' };
export const WETLAND_LABEL: Record<(typeof WETLAND_KINDS)[number], string> = { marsh: 'Marsh', fen: 'Fen', mangrove: 'Mangrove' };

export interface WaterPoint {
  x: number;
  y: number;
}

export interface WaterRiverInfo {
  id: string;
  order: number;
  /** Flow at the mouth, in multiples of the smallest river. */
  flow: number;
  lengthKm: number;
  /** km from its source to where its water finally ends (through the rivers it joins). */
  courseKm: number;
  mouth: (typeof RIVER_MOUTHS)[number];
  joins?: string;
  distributaryOf?: string;
  /** km boats can go up from the mouth; 0 = not navigable. */
  navigableKm: number;
  navigableTo?: WaterPoint;
  fromLake?: string;
}

export interface WaterLakeInfo extends WaterPoint {
  id: string;
  kind: (typeof LAKE_KINDS)[number];
  areaKm2: number;
  depthM: number;
  surfaceM: number;
  outlet?: string;
}

export interface WaterFallInfo extends WaterPoint {
  id: string;
  kind: (typeof FALL_KINDS)[number];
  riverId: string;
  dropM: number;
  below: WaterPoint;
}

export interface WaterDeltaInfo extends WaterPoint {
  id: string;
  riverId: string;
  branches: number;
}

export interface WaterWetlandInfo extends WaterPoint {
  id: string;
  kind: (typeof WETLAND_KINDS)[number];
  areaKm2: number;
}

export interface WaterCaveInfo extends WaterPoint {
  id: string;
  kind: (typeof CAVE_KINDS)[number];
  underdark: boolean;
}

export interface WaterSummary {
  rivers: number;
  lakes: number;
  saltLakes: number;
  saltFlats: number;
  deltas: number;
  waterfalls: number;
  rapids: number;
  wetlandKm2: number;
  caves: number;
  /** % of land that is karst. */
  karstPct: number;
  longestRiverKm: number;
  /** The longest navigable stretch, km. */
  longestNavigableKm: number;
  /** Erosion's deepest cut, metres. */
  deepestCutM: number;
}

export interface WaterRecordData {
  summary: WaterSummary;
  /** true when the km figures assume a nominal Earth-size world (the map has no km scale). */
  nominalScale: boolean;
  rivers: WaterRiverInfo[];
  lakes: WaterLakeInfo[];
  falls: WaterFallInfo[];
  deltas: WaterDeltaInfo[];
  wetlands: WaterWetlandInfo[];
  karst: { sinkholes: WaterPoint[]; springs: WaterPoint[]; caves: WaterCaveInfo[] };
}

/** The engine's water result, structurally (kept import-free). */
interface WaterLike {
  meta: Array<{ id: string; order: number; flow: number; length: number; toEnd: number; mouth: WaterRiverInfo['mouth']; joins?: string; distributaryOf?: string; navigable: number; navigableTo?: WaterPoint; fromLake?: string }>;
  lakes: Array<WaterPoint & { id: string; kind: WaterLakeInfo['kind']; area: number; depthM: number; surfaceM: number; outlet?: string }>;
  falls: WaterFallInfo[];
  deltas: WaterDeltaInfo[];
  wetlands: Array<WaterPoint & { id: string; kind: WaterWetlandInfo['kind']; area: number }>;
  karst: { share: number; sinkholes: WaterPoint[]; springs: WaterPoint[]; caves: WaterCaveInfo[] };
  nominalKmPerPx: number;
  maxCutM: number;
}

const round = (v: number, step: number) => Math.round(v / step) * step;
const km = (v: number) => (v >= 100 ? round(v, 10) : round(v, 1));
const km2 = (v: number) => (v >= 10000 ? round(v, 1000) : v >= 100 ? round(v, 10) : round(v, 1));

export function waterRecord(w: WaterLike, kmPerPx: number | null): WaterRecordData {
  const k = kmPerPx && kmPerPx > 0 ? kmPerPx : w.nominalKmPerPx;
  const rivers: WaterRiverInfo[] = w.meta.map((m) => ({
    id: m.id,
    order: m.order,
    flow: m.flow,
    lengthKm: km(m.length * k),
    courseKm: km(m.toEnd * k),
    mouth: m.mouth,
    ...(m.joins ? { joins: m.joins } : {}),
    ...(m.distributaryOf ? { distributaryOf: m.distributaryOf } : {}),
    navigableKm: km(m.navigable * k),
    ...(m.navigableTo ? { navigableTo: m.navigableTo } : {}),
    ...(m.fromLake ? { fromLake: m.fromLake } : {}),
  }));
  const lakes: WaterLakeInfo[] = w.lakes.map((l) => ({ id: l.id, kind: l.kind, x: l.x, y: l.y, areaKm2: km2(l.area * k * k), depthM: l.depthM, surfaceM: l.surfaceM, ...(l.outlet ? { outlet: l.outlet } : {}) }));
  const wetlands: WaterWetlandInfo[] = w.wetlands.map((x) => ({ id: x.id, kind: x.kind, x: x.x, y: x.y, areaKm2: km2(x.area * k * k) }));
  const main = rivers.filter((r) => !r.distributaryOf);
  return {
    summary: {
      rivers: main.length,
      lakes: lakes.filter((l) => l.kind === 'fresh').length,
      saltLakes: lakes.filter((l) => l.kind === 'salt').length,
      saltFlats: lakes.filter((l) => l.kind === 'salt-flat').length,
      deltas: w.deltas.length,
      waterfalls: w.falls.filter((f) => f.kind === 'waterfall').length,
      rapids: w.falls.filter((f) => f.kind === 'rapids').length,
      wetlandKm2: km2(wetlands.reduce((a, x) => a + x.areaKm2, 0)),
      caves: w.karst.caves.length,
      karstPct: Math.round(w.karst.share * 1000) / 10,
      longestRiverKm: rivers.reduce((a, r) => Math.max(a, r.courseKm), 0),
      longestNavigableKm: rivers.reduce((a, r) => Math.max(a, r.navigableKm), 0),
      deepestCutM: w.maxCutM,
    },
    nominalScale: !(kmPerPx && kmPerPx > 0),
    rivers,
    lakes,
    falls: w.falls.map((f) => ({ ...f, below: { ...f.below } })),
    deltas: w.deltas.map((d) => ({ ...d })),
    wetlands,
    karst: { sinkholes: w.karst.sinkholes.map((p) => ({ ...p })), springs: w.karst.springs.map((p) => ({ ...p })), caves: w.karst.caves.map((c) => ({ ...c })) },
  };
}

// ------------------------------------------------------------------------------ normalise

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const arr = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const pt = (v: unknown): WaterPoint | undefined => {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  return typeof o.x === 'number' && typeof o.y === 'number' ? { x: o.x, y: o.y } : undefined;
};
const inList = <T extends string>(v: unknown, list: readonly T[]): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);

export function normalizeWaterRecord(raw: unknown): WaterRecordData | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const s = (r.summary ?? {}) as Record<string, unknown>;
  const karst = (r.karst ?? {}) as Record<string, unknown>;
  const pts = (v: unknown) => (Array.isArray(v) ? v.map(pt).filter((p): p is WaterPoint => !!p) : []);
  return {
    summary: {
      rivers: num(s.rivers),
      lakes: num(s.lakes),
      saltLakes: num(s.saltLakes),
      saltFlats: num(s.saltFlats),
      deltas: num(s.deltas),
      waterfalls: num(s.waterfalls),
      rapids: num(s.rapids),
      wetlandKm2: num(s.wetlandKm2),
      caves: num(s.caves),
      karstPct: num(s.karstPct),
      longestRiverKm: num(s.longestRiverKm),
      longestNavigableKm: num(s.longestNavigableKm),
      deepestCutM: num(s.deepestCutM),
    },
    nominalScale: r.nominalScale !== false,
    rivers: arr(r.rivers)
      .filter((x) => isStr(x.id) && inList(x.mouth, RIVER_MOUTHS))
      .map((x) => {
        const to = pt(x.navigableTo);
        return {
          id: x.id as string,
          order: num(x.order, 1),
          flow: num(x.flow, 1),
          lengthKm: num(x.lengthKm),
          courseKm: num(x.courseKm, num(x.lengthKm)),
          mouth: x.mouth as WaterRiverInfo['mouth'],
          ...(isStr(x.joins) ? { joins: x.joins } : {}),
          ...(isStr(x.distributaryOf) ? { distributaryOf: x.distributaryOf } : {}),
          navigableKm: num(x.navigableKm),
          ...(to ? { navigableTo: to } : {}),
          ...(isStr(x.fromLake) ? { fromLake: x.fromLake } : {}),
        };
      }),
    lakes: arr(r.lakes)
      .filter((x) => isStr(x.id) && inList(x.kind, LAKE_KINDS))
      .map((x) => ({ id: x.id as string, kind: x.kind as WaterLakeInfo['kind'], x: num(x.x), y: num(x.y), areaKm2: num(x.areaKm2), depthM: num(x.depthM), surfaceM: num(x.surfaceM), ...(isStr(x.outlet) ? { outlet: x.outlet } : {}) })),
    falls: arr(r.falls)
      .filter((x) => isStr(x.id) && inList(x.kind, FALL_KINDS) && isStr(x.riverId))
      .map((x) => ({ id: x.id as string, kind: x.kind as WaterFallInfo['kind'], riverId: x.riverId as string, dropM: num(x.dropM), x: num(x.x), y: num(x.y), below: pt(x.below) ?? { x: num(x.x), y: num(x.y) } })),
    deltas: arr(r.deltas)
      .filter((x) => isStr(x.id) && isStr(x.riverId))
      .map((x) => ({ id: x.id as string, riverId: x.riverId as string, branches: num(x.branches), x: num(x.x), y: num(x.y) })),
    wetlands: arr(r.wetlands)
      .filter((x) => isStr(x.id) && inList(x.kind, WETLAND_KINDS))
      .map((x) => ({ id: x.id as string, kind: x.kind as WaterWetlandInfo['kind'], x: num(x.x), y: num(x.y), areaKm2: num(x.areaKm2) })),
    karst: {
      sinkholes: pts(karst.sinkholes),
      springs: pts(karst.springs),
      caves: arr(karst.caves)
        .filter((x) => isStr(x.id) && inList(x.kind, CAVE_KINDS))
        .map((x) => ({ id: x.id as string, kind: x.kind as WaterCaveInfo['kind'], underdark: !!x.underdark, x: num(x.x), y: num(x.y) })),
    },
  };
}

/** One line for the Map menu / progress card / chat: "38 rivers · 12 lakes · 3 deltas · ...". */
export function waterSummaryLine(s: WaterSummary): string {
  const parts = [`${s.rivers} river${s.rivers === 1 ? '' : 's'}`];
  if (s.lakes) parts.push(`${s.lakes} lake${s.lakes === 1 ? '' : 's'}`);
  if (s.saltLakes + s.saltFlats) parts.push(`${s.saltLakes + s.saltFlats} salt`);
  if (s.deltas) parts.push(`${s.deltas} delta${s.deltas === 1 ? '' : 's'}`);
  if (s.waterfalls) parts.push(`${s.waterfalls} waterfall${s.waterfalls === 1 ? '' : 's'}`);
  if (s.caves) parts.push(`${s.caves} cave${s.caves === 1 ? '' : 's'}`);
  return parts.join(' · ');
}
