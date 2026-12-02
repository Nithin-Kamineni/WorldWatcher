/** Plan 12 S6 (NM7): run the people stage (worldgen/people/, a pure seeded engine) against an open
 * editor and write what it made into the map - "Settle the world" and the single generators
 * (`kingdoms.generate`, `settlements.generate`, ...).
 *
 *   - `peopleInputFor` builds the engine's coarse grid: from the world's climate fields when the
 *     map has a generated world with climate, else from the land / elevation / freshwater layers,
 *     plus the recorded rivers (`doc.rivers`) and the world record's ore deposits / volcanoes. It
 *     NEVER writes: "kingdoms without touching land".
 *   - `settleWorld` runs the engine (on a worker once `editor/workers/peopleRunner.ts` is installed)
 *     and writes ONLY the chosen parts as ONE undo step, joining an open automation batch:
 *
 *       kingdoms    -> "Kingdoms" regions layer (one territory per ring, level 'kingdom') and
 *                      "Provinces" (fill off, level 'province', parentId = the kingdom's first ring)
 *       cultures    -> "Cultures" regions layer (a domain layer, GM-only, hidden)
 *       settlements -> "Settlements" pin group; strongholds -> "Strongholds"; landmarks -> "Landmarks"
 *                      (GM-only, each pin with its tier). Pins never carry names (a link only).
 *       roads       -> "Roads" paths layer; seaLanes -> "Sea lanes"
 *       labels      -> labels layers by importance so R2 thinning works: "Realm names" (kingdoms,
 *                      provinces; no minZoom), "Town names" (capitals .. towns, strongholds),
 *                      "Local names" (villages; higher minZoom), and two GM-only ones: "Culture
 *                      names" (hidden, like the Cultures layer) and "Landmark names".
 *
 *     Every layer is found by `params.worldgenPeople` (made on first use). Every generated id is
 *     `pp<part letter><seed36>[a<area hash>].<ref>` (labels `ppL<letter>...`), so re-running a part
 *     REPLACES that part's previous generated items (inside the area, when one is given) and
 *     hand-made items stay. A locked target layer refuses the whole run (nothing half-written); a
 *     hidden one is shown for the write and hidden again in the same step.
 *   - Kingdoms create "generated" factions through an injected `FactionSink` (editor/io/
 *     peopleFactions.ts installs the API one); a re-run reuses the factions of the kingdoms it
 *     replaces, by index. Faction rows are server data: undo does not delete them.
 *   - `doc.people` (PeopleRecord) keeps the settings and the facts keyed by the document ids, so a
 *     pin card can say why a town is there (`peopleFactsForPin`).
 *
 * Pure apart from the `Editor` it is handed (no React, no DOM, no fetch). */
import type { Editor } from '../Editor';
import { allLayers } from '../document/createDocument';
import { findElevationLayer } from '../document/elevation';
import { FRESHWATER_LAYER_ID } from '../document/freshwater';
import type { LabelItem } from '../document/labels';
import { presetStyle } from '../document/labels';
import type { PinGlyph, PinItem, PinTier } from '../document/pins';
import type { Layer, LayerKind } from '../document/types';
import type { PathItem, PathStyle, RegionItem, VectorCollection, VectorDelta, VectorItem } from '../document/vector';
import { findLabelPreset } from '../theme/labelPresets';
import { climateFieldsFor } from './climateFieldsCache';
import { kmPerPxOf } from './applyWorld';
import { normalizeWorldgen } from './record';
import { finishProgress, startStagesProgress, stageProgress, type ProgressHandle } from './worldgenProgress';
import { buildPeople } from './people/build';
import { addFreshwater, addRiverCourses, peopleInputFromFields, peopleInputFromSamplers } from './people/peopleInput';
import { normalizePeopleRecord, PEOPLE_VERSION } from './people/record';
import { normalizePeopleSettings } from './people/settings';
import {
  PEOPLE_PARTS,
  type ChokeReason,
  type LandmarkKind,
  type PeopleInput,
  type PeopleLabelKind,
  type PeoplePart,
  type PeopleRecord,
  type PeopleResult,
  type PeopleSettings,
  type PlacedLabel,
  type SettlementTier,
  type SiteReason,
  type StrongholdKind,
} from './people/types';

// ------------------------------------------------------------------------------ runner

/** The engine's per-stage listener (whatever build.ts reports). */
export type PeopleStageListener = NonNullable<Parameters<typeof buildPeople>[2]>;

/** Where the engine runs: here (node tests, fallback) or a worker (editor/workers/peopleRunner.ts). */
export interface PeopleRunner {
  build(input: PeopleInput, settings: Partial<PeopleSettings>, opts?: { onStage?: PeopleStageListener; signal?: AbortSignal }): Promise<PeopleResult>;
}

export function peopleAbortError(): Error {
  const e = new Error('Settling the world was cancelled.');
  e.name = 'AbortError';
  return e;
}

export const syncPeopleRunner: PeopleRunner = {
  async build(input, settings, opts = {}) {
    if (opts.signal?.aborted) throw peopleAbortError();
    return buildPeople(input, settings, opts.onStage);
  },
};

let runner: PeopleRunner = syncPeopleRunner;
export const setPeopleRunner = (r: PeopleRunner): void => {
  runner = r;
};
export const getPeopleRunner = (): PeopleRunner => runner;

// ------------------------------------------------------------------------------ factions

export interface FactionDraft {
  name: string;
  /** '#rrggbb' */
  colour: string;
  description: string;
}

/** Creates the "generated" factions a kingdoms run asks for (the editor core never fetches). */
export interface FactionSink {
  /** One new faction per draft, ids in the same order. */
  create(list: FactionDraft[]): Promise<string[]>;
  /** Refresh a reused faction (name / colour / description). Resolves false when it no longer
   * exists (a new one is then created). Optional: without it a reused id is kept as is. */
  update?(id: string, draft: FactionDraft): Promise<boolean>;
}

/** The sink for an editor (its project's campaign), or null (offline / no campaign). */
export type FactionSinkFactory = (editor: Editor) => FactionSink | null;
let defaultFactionSink: FactionSinkFactory | null = null;
/** editor/io/peopleFactions.ts installs the API sink. */
export const setDefaultFactionSink = (f: FactionSinkFactory | null): void => {
  defaultFactionSink = f;
};
export const getDefaultFactionSink = (editor: Editor): FactionSink | null => defaultFactionSink?.(editor) ?? null;

// ------------------------------------------------------------------------------ naming

export const SETTLE_LABEL = 'Settle the world';
export const PART_LABELS: Record<PeoplePart, string> = {
  settlements: 'Generate settlements',
  roads: 'Generate roads',
  seaLanes: 'Generate sea lanes',
  strongholds: 'Generate strongholds',
  kingdoms: 'Generate kingdoms',
  cultures: 'Generate cultures',
  landmarks: 'Generate landmarks',
  labels: 'Place names',
};

/** `params.worldgenPeople` of each generated layer. */
export type PeopleLayerKey = 'kingdoms' | 'provinces' | 'cultures' | 'settlements' | 'strongholds' | 'landmarks' | 'roads' | 'seaLanes' | 'realmLabels' | 'townLabels' | 'localLabels' | 'cultureLabels' | 'landmarkLabels';

interface LayerSpec {
  kind: LayerKind;
  name: string;
  params: Record<string, unknown>;
  gmOnly?: boolean;
  hidden?: boolean;
}

/** The layers the people stage writes, by key. Label minZoom is filled in per canvas. */
export const PEOPLE_LAYERS: Record<PeopleLayerKey, LayerSpec> = {
  kingdoms: { kind: 'regions', name: 'Kingdoms', params: {} },
  provinces: { kind: 'regions', name: 'Provinces', params: { fill: false } },
  cultures: { kind: 'regions', name: 'Cultures', params: { domain: true }, gmOnly: true, hidden: true },
  settlements: { kind: 'pins', name: 'Settlements', params: { colour: '#7a2e1f', glyph: 'city' } },
  strongholds: { kind: 'pins', name: 'Strongholds', params: { colour: '#4a4a52', glyph: 'castle' } },
  landmarks: { kind: 'pins', name: 'Landmarks', params: { colour: '#5b3f7a', glyph: 'star' }, gmOnly: true },
  roads: { kind: 'paths', name: 'Roads', params: {} },
  seaLanes: { kind: 'paths', name: 'Sea lanes', params: {} },
  realmLabels: { kind: 'labels', name: 'Realm names', params: {} },
  townLabels: { kind: 'labels', name: 'Town names', params: {} },
  localLabels: { kind: 'labels', name: 'Local names', params: {} },
  cultureLabels: { kind: 'labels', name: 'Culture names', params: {}, gmOnly: true, hidden: true },
  landmarkLabels: { kind: 'labels', name: 'Landmark names', params: {}, gmOnly: true },
};

/** Id prefix per thing (labels: `ppL` + the letter of the part they name). */
const PREFIX = {
  kingdom: 'ppk',
  province: 'ppv',
  culture: 'ppc',
  settlement: 'pps',
  stronghold: 'pph',
  landmark: 'ppm',
  road: 'ppr',
  seaLane: 'ppl',
} as const;
const LABEL_LETTER: Record<PeopleLabelKind, string> = { kingdom: 'k', province: 'v', culture: 'c', capital: 's', city: 's', town: 's', village: 's', stronghold: 'h', landmark: 'm' };
const labelPrefix = (k: PeopleLabelKind) => `ppL${LABEL_LETTER[k]}`;

/** Is `id` a people-stage id with this prefix? Generated ids always contain a '.', random editor
 * ids never do - so a hand-drawn path whose random id happens to start "ppr" is safe. */
export const isPeopleId = (id: string, prefix: string): boolean => id.startsWith(prefix) && id.includes('.');

/** Which label kinds a run writes for its parts. */
function labelKindsFor(parts: ReadonlySet<PeoplePart>, labels: boolean): Set<PeopleLabelKind> {
  const out = new Set<PeopleLabelKind>();
  if (parts.has('labels')) return new Set(Object.keys(LABEL_LETTER) as PeopleLabelKind[]);
  if (!labels) return out;
  if (parts.has('kingdoms')) out.add('kingdom').add('province');
  if (parts.has('cultures')) out.add('culture');
  if (parts.has('settlements')) out.add('capital').add('city').add('town').add('village');
  if (parts.has('strongholds')) out.add('stronghold');
  if (parts.has('landmarks')) out.add('landmark');
  return out;
}

const LABEL_LAYER: Record<PeopleLabelKind, PeopleLayerKey> = {
  kingdom: 'realmLabels',
  province: 'realmLabels',
  culture: 'cultureLabels',
  capital: 'townLabels',
  city: 'townLabels',
  town: 'townLabels',
  stronghold: 'townLabels',
  village: 'localLabels',
  landmark: 'landmarkLabels',
};
const LABEL_PRESET: Record<PeopleLabelKind, string> = { kingdom: 'country', province: 'region', culture: 'region', capital: 'city', city: 'city', town: 'town', stronghold: 'town', village: 'town', landmark: 'town' };

/** R2: the camera zoom (screen px per image px) below which a label layer thins out. Town names
 * appear once the map's width spans ~2 screens, local names at ~4 (a 1600 px wide view). */
export function peopleLabelMinZoom(key: PeopleLayerKey, canvasWidth: number): number | null {
  const screens = key === 'townLabels' ? 2 : key === 'localLabels' || key === 'landmarkLabels' ? 4 : 0;
  if (!screens || !(canvasWidth > 0)) return null;
  return Math.round(((screens * 1600) / canvasWidth) * 1000) / 1000;
}

/** The Settlements group's default "show from tier" for a map this wide (pin tiers: capital 2,
 * city 3, town 4, village 5): a world map shows capitals, a continent capitals and cities, anything
 * smaller everything. The DM changes it in the layer card. */
export function settlementShowFromTier(widthKm: number | null): number | null {
  if (!(widthKm && widthKm > 0)) return null;
  if (widthKm > 8000) return 2;
  if (widthKm > 1500) return 3;
  return null;
}

const LANDMARK_GLYPH: Record<LandmarkKind, PinGlyph> = {
  lair: 'skull',
  mine: 'treasure',
  ruins: 'ruins',
  grove: 'star',
  lighthouse: 'tower',
  battlefield: 'battle',
  holy: 'temple',
  portal: 'star',
  camp: 'camp',
  tower: 'tower',
};
const SETTLEMENT_GLYPH: Record<SettlementTier, PinGlyph> = { capital: 'city', city: 'city', town: 'town', village: 'town' };
/** Pin tiers for settlements (1 world .. 5 street, like landmarks). */
const SETTLEMENT_PIN_TIER: Record<SettlementTier, PinTier> = { capital: 2, city: 3, town: 4, village: 5 };
const STRONGHOLD_GLYPH: Record<StrongholdKind, PinGlyph> = { castle: 'castle', toll: 'tower', watchtower: 'tower' };

// ------------------------------------------------------------------------------ input

const NOMINAL_PEAK_M = 3000;

/** km per canvas px: the map's units, else a nominal Earth-size world on a globe, else null. */
export function peopleKmPerPx(editor: Editor): number | null {
  const k = kmPerPxOf(editor);
  if (k) return k;
  return editor.doc.canvas.projection === 'equirect' ? 40030 / editor.doc.canvas.width : null;
}

/** The engine's input grid for this map (never writes). `area` = an image-px polygon, flat. */
export async function peopleInputFor(editor: Editor, area?: number[] | null): Promise<PeopleInput> {
  const doc = editor.doc;
  const kmPerPx = peopleKmPerPx(editor);
  const rec = normalizeWorldgen(doc.worldgen);
  const layers = allLayers(doc);
  const freshStore = layers.some((l) => l.id === FRESHWATER_LAYER_ID) ? editor.rasterFor(FRESHWATER_LAYER_ID) : null;
  const fresh = freshStore && freshStore.tileCount > 0 ? (x: number, y: number) => freshStore.sample(x, y) : undefined;
  let input: PeopleInput | null = null;
  const fields = rec?.climate ? await climateFieldsFor(editor) : null;
  if (fields) {
    input = peopleInputFromFields(fields, {
      kmPerPx,
      deposits: rec?.deposits.map((d) => ({ x: d.x, y: d.y, ore: d.ore, richness: d.richness })),
      volcanoes: rec?.volcanoes.map((v) => ({ x: v.x, y: v.y, active: v.activity !== 'extinct' })),
    });
    if (fresh) addFreshwater(input, fresh);
  } else {
    const landLayer = layers.find((l) => l.kind === 'land');
    const land = landLayer ? editor.rasterFor(landLayer.id) : null;
    const elevLayer = findElevationLayer(doc);
    const elev = elevLayer ? editor.rasterFor(elevLayer.id) : null;
    const peak = rec?.elevationPeakM && rec.elevationPeakM > 1 ? rec.elevationPeakM : NOMINAL_PEAK_M;
    input = peopleInputFromSamplers({
      canvas: { width: doc.canvas.width, height: doc.canvas.height },
      projection: doc.canvas.projection === 'equirect' ? 'sphere' : 'flat',
      kmPerPx,
      // lakes and rivers come from `fresh` (addFreshwater: 3x3 samples per cell)
      land: (x, y) => (!land || land.sample(x, y) < 128 ? 0 : 1),
      elevM: (x, y) => (elev && elev.tileCount > 0 ? (elev.sample(x, y) / 255) * peak : 0),
      fresh,
    });
    if (rec && !input.deposits.length && !input.volcanoes.length) {
      input.deposits = rec.deposits.map((d) => ({ x: d.x, y: d.y, ore: d.ore, richness: d.richness }));
      input.volcanoes = rec.volcanoes.map((v) => ({ x: v.x, y: v.y, active: v.activity !== 'extinct' }));
    }
  }
  const rivers = (doc.rivers ?? []).filter((r) => r.points.length >= 4).map((r) => ({ points: r.points, width: r.width }));
  if (rivers.length) addRiverCourses(input, rivers);
  input.area = area && area.length >= 6 ? area : null;
  return input;
}

/** Any land cell (inside the area, when one is given)? */
function inputHasLand(input: PeopleInput): boolean {
  const sx = input.canvas.width / input.w;
  const sy = input.canvas.height / input.h;
  for (let y = 0; y < input.h; y++)
    for (let x = 0; x < input.w; x++) {
      if (input.land[y * input.w + x] !== 1) continue;
      if (!input.area || pointInPolygon(input.area, (x + 0.5) * sx, (y + 0.5) * sy)) return true;
    }
  return false;
}

// ------------------------------------------------------------------------------ record

/** `doc.people`, or null when the map was never settled. */
export function peopleRecordOf(editor: Editor): PeopleRecord | null {
  return normalizePeopleRecord(editor.doc.people);
}

const fmt = (n: number) => n.toLocaleString('en-US');
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const REASON_TEXT: Record<SiteReason, string> = {
  harbour: 'harbour',
  'river-mouth': 'river mouth',
  confluence: 'where rivers meet',
  ford: 'ford',
  pass: 'mountain pass',
  mine: 'mines',
  crossroads: 'crossroads',
  holy: 'holy site',
  oasis: 'oasis',
  farmland: 'farmland',
  lake: 'lakeshore',
  hill: 'hilltop',
};
const CHOKE_TEXT: Record<ChokeReason, string> = { pass: 'guards a pass', bridge: 'holds a bridge', 'river-mouth': 'watches a river mouth', border: 'on the border', ford: 'holds a ford', strait: 'watches a strait' };

/** Rounded people count: ≈ 4,200 / ≈ 38,000 / ≈ 1.2 million. */
function roughPopulation(n: number): string {
  if (n >= 1e6) return `≈ ${Math.round(n / 1e5) / 10} million`;
  const step = n >= 100000 ? 10000 : n >= 10000 ? 1000 : n >= 1000 ? 100 : 10;
  return `≈ ${fmt(Math.max(step, Math.round(n / step) * step))}`;
}

/** What the pin card shows for a generated pin, or null (not a people pin / no record). */
export function peopleFactsForPin(editor: Editor, pinId: string): { title: string; lines: string[] } | null {
  const rec = peopleRecordOf(editor);
  if (!rec) return null;
  const kingdomName = (k: number) => (k >= 0 && k < rec.kingdoms.length ? rec.kingdoms[k].name : '');
  const s = rec.settlements.find((e) => e.pinId === pinId);
  if (s) {
    const lines = [`${cap(s.tier)} · ${REASON_TEXT[s.reason] ?? s.reason}${s.port && s.reason !== 'harbour' ? ' · port' : ''}`];
    const lang = s.culture >= 0 && s.culture < rec.cultures.length ? rec.cultures[s.culture].language : '';
    const realm = kingdomName(s.kingdom);
    const province = realm && s.province >= 0 ? (rec.kingdoms[s.kingdom].provinces[s.province]?.name ?? '') : '';
    const where = [lang, province && province !== realm ? `${province}, ${realm}` : realm].filter(Boolean).join(' · ');
    if (where) lines.push(where);
    if (s.population > 0) lines.push(`${roughPopulation(s.population)} people`);
    return { title: s.name, lines };
  }
  const h = rec.strongholds.find((e) => e.pinId === pinId);
  if (h) {
    const lines = [`${cap(h.kind)} · ${CHOKE_TEXT[h.reason] ?? h.reason}`];
    if (kingdomName(h.kingdom)) lines.push(kingdomName(h.kingdom));
    return { title: h.name, lines };
  }
  const m = rec.landmarks.find((e) => e.pinId === pinId);
  if (m) {
    const lines = [`${cap(m.kind === 'holy' ? 'holy site' : m.kind)} · tier ${m.tier}`];
    if (m.why) lines.push(m.why);
    return { title: m.name, lines };
  }
  return null;
}

// ------------------------------------------------------------------------------ geometry helpers

export function pointInPolygon(poly: readonly number[], x: number, y: number): boolean {
  let inside = false;
  const n = poly.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[2 * i];
    const yi = poly[2 * i + 1];
    const xj = poly[2 * j];
    const yj = poly[2 * j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi) inside = !inside;
  }
  return inside;
}

/** Where an item sits, for "is it inside the area". */
function anchorOf(coll: VectorCollection, it: VectorItem): [number, number] | null {
  if (coll === 'pins' || coll === 'labels') return [(it as PinItem).x, (it as PinItem).y];
  const pts = (it as RegionItem | PathItem).points;
  if (!pts || pts.length < 2) return null;
  if (coll === 'paths') {
    const m = Math.floor(pts.length / 4) * 2;
    return [pts[m], pts[m + 1]];
  }
  let sx = 0;
  let sy = 0;
  for (let i = 0; i + 1 < pts.length; i += 2) {
    sx += pts[i];
    sy += pts[i + 1];
  }
  const n = pts.length / 2;
  return [sx / n, sy / n];
}

/** Split a polyline wherever it jumps across a globe's seam (|dx| > half the width). */
export function splitAtSeam(points: readonly number[], width: number, wrap: boolean): number[][] {
  if (!wrap) return [points.slice()];
  const out: number[][] = [];
  let cur: number[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) {
    if (cur.length >= 2 && Math.abs(points[i] - cur[cur.length - 2]) > width / 2) {
      out.push(cur);
      cur = [];
    }
    cur.push(points[i], points[i + 1]);
  }
  out.push(cur);
  return out.filter((p) => p.length >= 4);
}

function hash36(nums: readonly number[]): string {
  let h = 0x811c9dc5;
  for (const v of nums) {
    h ^= Math.round(v) & 0xffff;
    h = Math.imul(h, 0x01000193) >>> 0;
    h ^= (Math.round(v) >>> 16) & 0xffff;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h >>> 0).toString(36);
}

// ------------------------------------------------------------------------------ settle

export interface PeopleCounts {
  settlements: number;
  roads: number;
  seaLanes: number;
  strongholds: number;
  kingdoms: number;
  provinces: number;
  cultures: number;
  landmarks: number;
  labels: number;
  factions: number;
}

export interface PeopleOutcome {
  applied: boolean;
  /** The line the Map menu shows ("Settled 5 kingdoms, 63 settlements, ..."), or why nothing happened. */
  message: string;
  counts: PeopleCounts;
  ms: number;
  cancelled?: boolean;
}

export interface SettleOptions {
  settings?: Partial<PeopleSettings>;
  /** What to (re)write; default every part. */
  parts?: PeoplePart[];
  /** Image-px polygon, flat [x0, y0, ...]: settle / claim only inside it. */
  area?: number[] | null;
  signal?: AbortSignal;
  label?: string;
  /** Default: `getDefaultFactionSink(editor)`; null = no factions. */
  factionSink?: FactionSink | null;
}

const zeroCounts = (): PeopleCounts => ({ settlements: 0, roads: 0, seaLanes: 0, strongholds: 0, kingdoms: 0, provinces: 0, cultures: 0, landmarks: 0, labels: 0, factions: 0 });

/** Run `body` as ONE undo step, joining an open group (an automation batch). */
function asOneStep<T>(editor: Editor, label: string, body: () => Promise<T>): Promise<T> {
  const own = !editor.history.grouping;
  if (own) editor.history.beginGroup({ label });
  const done = (async () => {
    try {
      return await body();
    } finally {
      if (own) await editor.history.endGroup();
    }
  })();
  if (own) editor.track(done);
  return done;
}

/** The generated layer with this key (by `params.worldgenPeople`), or undefined. */
export function peopleLayer(editor: Editor, key: PeopleLayerKey): Layer | undefined {
  const spec = PEOPLE_LAYERS[key];
  return allLayers(editor.doc).find((l) => l.kind === spec.kind && l.params.worldgenPeople === key);
}

/** The engine's stage ids, mapped onto the card's rows (by name, so any engine naming works). */
const STAGE_ROWS: Array<{ id: string; label: string; weight: number; match: RegExp }> = [
  { id: 'settlements', label: 'Settlements', weight: 0.3, match: /habit|settle|site|town/i },
  { id: 'roads', label: 'Roads', weight: 0.2, match: /road|lane|strong|castle|choke/i },
  { id: 'kingdoms', label: 'Kingdoms', weight: 0.2, match: /king|prov|border|realm/i },
  { id: 'cultures', label: 'Cultures', weight: 0.08, match: /cult|lang|name/i },
  { id: 'landmarks', label: 'Landmarks', weight: 0.07, match: /landmark/i },
  { id: 'labels', label: 'Labels', weight: 0.05, match: /label/i },
  { id: 'write', label: 'Writing to the map', weight: 0.1, match: /^$/ },
];

function engineStageListener(progress: ProgressHandle): (...args: unknown[]) => void {
  const started = new Set<string>();
  return (...args: unknown[]) => {
    const id = typeof args[0] === 'string' ? args[0] : '';
    const phase = args.find((a) => a === 'start' || a === 'done') as string | undefined;
    const row = STAGE_ROWS.find((r) => r.match.test(id) && r.id !== 'write');
    if (!row) return;
    // rows before this one are finished
    for (const r of STAGE_ROWS) {
      if (r === row) break;
      if (r.id !== 'write' && !started.has(`${r.id}:done`)) {
        started.add(`${r.id}:done`);
        stageProgress(progress, r.id, 'done', 0);
      }
    }
    const ms = typeof args[args.length - 1] === 'number' ? (args[args.length - 1] as number) : 0;
    if (phase === 'done') {
      started.add(`${row.id}:done`);
      stageProgress(progress, row.id, 'done', ms);
    } else if (!started.has(row.id)) {
      started.add(row.id);
      stageProgress(progress, row.id, 'start', 0);
    }
  };
}

function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(peopleAbortError());
  return new Promise<T>((resolve, reject) => {
    const on = () => reject(peopleAbortError());
    signal.addEventListener('abort', on, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', on);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', on);
        reject(e);
      },
    );
  });
}

/** Run the people stage and write the chosen parts: ONE undo step. See the header. */
export async function settleWorld(editor: Editor, opts: SettleOptions = {}): Promise<PeopleOutcome> {
  const t0 = performance.now();
  const counts = zeroCounts();
  const fail = (message: string, severity: 'info' | 'warning' = 'warning'): PeopleOutcome => {
    editor.notify(message, severity);
    return { applied: false, message, counts, ms: performance.now() - t0 };
  };
  if (editor.doc.mode !== 'atlas') return fail('Settlements and kingdoms are an atlas map feature.');
  const parts = new Set<PeoplePart>(opts.parts?.length ? opts.parts : PEOPLE_PARTS);
  const prev = peopleRecordOf(editor);
  const worldSeed = normalizeWorldgen(editor.doc.worldgen)?.settings.seed;
  const given = Object.fromEntries(Object.entries(opts.settings ?? {}).filter(([, v]) => v !== undefined)) as Partial<PeopleSettings>;
  const settings = normalizePeopleSettings({ ...(prev?.settings ?? {}), ...(worldSeed !== undefined && !prev ? { seed: worldSeed } : {}), ...given });
  const labelKinds = labelKindsFor(parts, settings.labels !== false);

  // The layers this run writes, and the ones it would make.
  const keys = new Set<PeopleLayerKey>();
  if (parts.has('kingdoms')) keys.add('kingdoms').add('provinces');
  if (parts.has('cultures')) keys.add('cultures');
  if (parts.has('settlements')) keys.add('settlements');
  if (parts.has('strongholds')) keys.add('strongholds');
  if (parts.has('landmarks')) keys.add('landmarks');
  if (parts.has('roads')) keys.add('roads');
  if (parts.has('seaLanes')) keys.add('seaLanes');
  for (const k of labelKinds) keys.add(LABEL_LAYER[k]);
  const locked = [...keys].map((k) => peopleLayer(editor, k)).filter((l): l is Layer => !!l && l.locked);
  if (locked.length) return fail(`${locked.map((l) => `"${l.name}"`).join(', ')} ${locked.length === 1 ? 'is' : 'are'} locked - unlock ${locked.length === 1 ? 'it' : 'them'} to regenerate.`);

  const area = opts.area && opts.area.length >= 6 ? opts.area : null;
  const input = await peopleInputFor(editor, area);
  if (!inputHasLand(input)) return fail(area ? 'There is no land inside that area to settle.' : 'This map has no land to settle yet - make some land first.');

  const abort = new AbortController();
  opts.signal?.addEventListener('abort', () => abort.abort(), { once: true });
  if (opts.signal?.aborted) abort.abort();
  const rows = STAGE_ROWS.map(({ id, label, weight }) => ({ id, label, weight }));
  const progress = startStagesProgress(editor, rows, abort, { running: 'Settling the world', done: 'World settled' });
  let result: PeopleResult;
  try {
    result = await raceAbort(runner.build(input, settings, { onStage: engineStageListener(progress) as PeopleStageListener, signal: abort.signal }), abort.signal);
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') {
      finishProgress(progress, 'cancelled');
      return { applied: false, cancelled: true, message: 'Stopped.', counts, ms: performance.now() - t0 };
    }
    finishProgress(progress, e instanceof Error ? e.message : String(e));
    throw e;
  }
  for (const r of STAGE_ROWS) if (r.id !== 'write') stageProgress(progress, r.id, 'done', result.timings.filter((t) => r.match.test(t.id)).reduce((s, t) => s + t.ms, 0));

  const label = opts.label ?? (parts.size === PEOPLE_PARTS.length || parts.size > 2 ? SETTLE_LABEL : PART_LABELS[[...parts][0]]);
  const tag = `${(result.settings.seed >>> 0).toString(36)}${area ? `a${hash36(area)}` : ''}`;
  const canvas = editor.doc.canvas;
  const longEdge = Math.max(canvas.width, canvas.height);
  const s = Math.max(1, longEdge / 4096);
  const wrap = canvas.projection === 'equirect';
  const inArea = (coll: VectorCollection, it: VectorItem) => {
    if (!area) return true;
    const a = anchorOf(coll, it);
    return !!a && pointInPolygon(area, a[0], a[1]);
  };

  // --- what gets removed (previous generated items of the parts this run makes, inside the area)
  const prefixes: Partial<Record<VectorCollection, string[]>> = {};
  const addPrefix = (c: VectorCollection, p: string) => (prefixes[c] ??= []).push(p);
  if (parts.has('kingdoms')) {
    addPrefix('regions', PREFIX.kingdom);
    addPrefix('regions', PREFIX.province);
  }
  if (parts.has('cultures')) addPrefix('regions', PREFIX.culture);
  if (parts.has('settlements')) addPrefix('pins', PREFIX.settlement);
  if (parts.has('strongholds')) addPrefix('pins', PREFIX.stronghold);
  if (parts.has('landmarks')) addPrefix('pins', PREFIX.landmark);
  if (parts.has('roads')) addPrefix('paths', PREFIX.road);
  if (parts.has('seaLanes')) addPrefix('paths', PREFIX.seaLane);
  for (const k of new Set([...labelKinds].map(labelPrefix))) addPrefix('labels', k);
  const removed: Partial<Record<VectorCollection, VectorItem[]>> = {};
  for (const [coll, ps] of Object.entries(prefixes) as Array<[VectorCollection, string[]]>) {
    removed[coll] = (editor.doc[coll] as readonly VectorItem[]).filter((it) => ps.some((p) => isPeopleId(it.id, p)) && inArea(coll, it));
  }

  // --- factions (network: before the undo step opens; server rows are not undone)
  let factionIds: Array<string | undefined> = [];
  let factionNote = '';
  if (parts.has('kingdoms') && settings.factions && result.kingdoms.length) {
    const sink = opts.factionSink === undefined ? getDefaultFactionSink(editor) : opts.factionSink;
    if (!sink) factionNote = 'factions skipped (offline)';
    else {
      const removedK = (removed.regions ?? []) as RegionItem[];
      const oldIds = (prev?.kingdoms ?? []).filter((k) => k.factionId && k.regionIds.some((id) => removedK.some((r) => r.id === id))).map((k) => k.factionId!);
      const drafts = result.kingdoms.map((k): FactionDraft => {
        const capital = result.settlements.find((x) => x.id === k.capital)?.name;
        const towns = result.settlements.filter((x) => x.kingdom === result.kingdoms.indexOf(k)).length;
        return {
          name: k.name,
          colour: k.colour,
          description: `${k.name}${capital ? `, ruled from ${capital}` : ''}: ${towns} settlement${towns === 1 ? '' : 's'}${k.provinces.length ? ` in ${k.provinces.length} provinces` : ''}. Generated by the world builder.`,
        };
      });
      try {
        factionIds = new Array(drafts.length).fill(undefined);
        const toCreate: number[] = [];
        for (let i = 0; i < drafts.length; i++) {
          const reuse = oldIds[i];
          if (reuse && (!sink.update || (await sink.update(reuse, drafts[i])))) factionIds[i] = reuse;
          else toCreate.push(i);
        }
        if (toCreate.length) {
          const made = await sink.create(toCreate.map((i) => drafts[i]));
          toCreate.forEach((i, j) => (factionIds[i] = made[j]));
        }
        counts.factions = factionIds.filter(Boolean).length;
      } catch (e) {
        factionIds = [];
        factionNote = `factions skipped (${e instanceof Error ? e.message : 'the server refused'})`;
      }
    }
  }

  // --- build the new items
  type Puts = { regions: RegionItem[]; pins: PinItem[]; paths: PathItem[]; labels: LabelItem[] };
  const put: Puts = { regions: [], pins: [], paths: [], labels: [] };
  const layerIds = new Map<PeopleLayerKey, string>();
  const layerFor = (k: PeopleLayerKey) => layerIds.get(k)!;
  const kingdomRegionIds: string[][] = [];
  const provinceRegionIds: string[][][] = [];
  const cultureRegionIds: string[][] = [];

  const write = async () => {
    const prevActive = editor.activeLayer?.id ?? null;
    const reHide: string[] = [];
    // layers: reuse by key, else make; show hidden ones for the write
    for (const key of keys) {
      const spec = PEOPLE_LAYERS[key];
      let layer = peopleLayer(editor, key);
      if (!layer) {
        const params: Record<string, unknown> = { ...spec.params, worldgenPeople: key };
        const mz = peopleLabelMinZoom(key, canvas.width);
        if (spec.kind === 'labels' && mz) params.minZoom = mz;
        if (key === 'settlements') {
          const kpp = peopleKmPerPx(editor);
          const tier = settlementShowFromTier(kpp ? kpp * canvas.width : null);
          if (tier) params.showFromTier = tier;
        }
        const id = await editor.addLayer(spec.kind, spec.name, params);
        if (spec.gmOnly) await editor.setLayer(id, { gmOnly: true }, label);
        layer = allLayers(editor.doc).find((l) => l.id === id)!;
        if (spec.hidden) reHide.push(id);
      } else if (!layer.visible) {
        await editor.setLayer(layer.id, { visible: true }, label);
        reHide.push(layer.id);
      }
      layerIds.set(key, layer.id);
    }

    const lw = (v: number) => Math.round(v * s * 10) / 10;
    if (parts.has('kingdoms')) {
      result.kingdoms.forEach((k, i) => {
        const ids = k.rings.map((_, r) => `${PREFIX.kingdom}${tag}.${i}.${r}`);
        kingdomRegionIds.push(ids);
        k.rings.forEach((ring, r) => {
          const item: RegionItem = { id: ids[r], layer: layerFor('kingdoms'), points: ring, name: k.name, colour: k.colour, borderWidth: lw(5), borderStyle: 'solid', innerOpacity: 0.25, smoothing: 0.5, level: 'kingdom' };
          if (factionIds[i]) item.factionId = factionIds[i];
          put.regions.push(item);
        });
        provinceRegionIds.push(
          k.provinces.map((p, j) => {
            const pids = p.rings.map((_, r) => `${PREFIX.province}${tag}.${i}.${j}.${r}`);
            p.rings.forEach((ring, r) =>
              put.regions.push({ id: pids[r], layer: layerFor('provinces'), points: ring, name: p.name, colour: k.colour, borderWidth: lw(4), borderStyle: 'dash', innerOpacity: 0, smoothing: 0.5, level: 'province', parentId: ids[0] }),
            );
            return pids;
          }),
        );
      });
      counts.kingdoms = result.kingdoms.length;
      counts.provinces = result.kingdoms.reduce((n, k) => n + k.provinces.length, 0);
    }
    if (parts.has('cultures')) {
      result.cultures.forEach((c, i) => {
        const ids = c.rings.map((_, r) => `${PREFIX.culture}${tag}.${i}.${r}`);
        cultureRegionIds.push(ids);
        c.rings.forEach((ring, r) => put.regions.push({ id: ids[r], layer: layerFor('cultures'), points: ring, name: c.name, colour: c.colour, borderWidth: lw(2), borderStyle: 'gradient', innerOpacity: 0.3, smoothing: 0.6 }));
      });
      counts.cultures = result.cultures.length;
    }
    if (parts.has('settlements')) {
      for (const st of result.settlements)
        put.pins.push({ id: `${PREFIX.settlement}${tag}.${st.id}`, layer: layerFor('settlements'), x: st.x, y: st.y, glyph: SETTLEMENT_GLYPH[st.tier], tier: SETTLEMENT_PIN_TIER[st.tier] });
      counts.settlements = result.settlements.length;
    }
    if (parts.has('strongholds')) {
      for (const h of result.strongholds) put.pins.push({ id: `${PREFIX.stronghold}${tag}.${h.id}`, layer: layerFor('strongholds'), x: h.x, y: h.y, glyph: STRONGHOLD_GLYPH[h.kind] });
      counts.strongholds = result.strongholds.length;
    }
    if (parts.has('landmarks')) {
      for (const m of result.landmarks) put.pins.push({ id: `${PREFIX.landmark}${tag}.${m.id}`, layer: layerFor('landmarks'), x: m.x, y: m.y, glyph: LANDMARK_GLYPH[m.kind] ?? 'star', tier: m.tier });
      counts.landmarks = result.landmarks.length;
    }
    const ROAD: Record<string, { style: PathStyle; width: number; colour: string }> = {
      highway: { style: 'solid', width: lw(3.5), colour: '#5a3d22' },
      road: { style: 'dashed', width: lw(3), colour: '#6b4a2b' },
      track: { style: 'dotted', width: lw(2.5), colour: '#7a5a3a' },
    };
    if (parts.has('roads')) {
      for (const rd of result.roads) {
        const st = ROAD[rd.class] ?? ROAD.road;
        splitAtSeam(rd.points, canvas.width, wrap).forEach((pts, k, all) =>
          put.paths.push({ id: `${PREFIX.road}${tag}.${rd.id}${all.length > 1 ? `.${k}` : ''}`, layer: layerFor('roads'), points: pts, style: st.style, colour: st.colour, width: st.width, roughness: 0.15, seed: k + 1 }),
        );
      }
      counts.roads = result.roads.length;
    }
    if (parts.has('seaLanes')) {
      for (const ln of result.seaLanes)
        splitAtSeam(ln.points, canvas.width, wrap).forEach((pts, k, all) =>
          put.paths.push({ id: `${PREFIX.seaLane}${tag}.${ln.id}${all.length > 1 ? `.${k}` : ''}`, layer: layerFor('seaLanes'), points: pts, style: 'dotted', colour: '#5d7180', width: lw(2.5), opacity: 0.85 }),
        );
      counts.seaLanes = result.seaLanes.length;
    }
    for (const pl of result.labels) {
      if (!labelKinds.has(pl.kind)) continue;
      put.labels.push(labelItem(editor, pl, layerFor(LABEL_LAYER[pl.kind]), `${labelPrefix(pl.kind)}${tag}.${pl.ref}`));
    }
    counts.labels = put.labels.length;

    // --- the writes: one delta per collection, all inside this step
    const ours = new Set(layerIds.values());
    for (const coll of ['regions', 'pins', 'paths', 'labels'] as const) {
      const items = put[coll] as VectorItem[];
      const keep = new Set(items.map((it) => it.id));
      // an old generated item the DM moved onto a locked / hidden layer of their own stays put
      const remove = (removed[coll] ?? [])
        .filter((it) => !keep.has(it.id) && (ours.has(it.layer) || !editor.vectorEditBlocker(coll, it.layer)))
        .map((it) => it.id);
      if (!items.length && !remove.length) continue;
      const delta: VectorDelta = { put: items, remove };
      const ok = await editor.editVector(coll, label, delta);
      if (!ok) throw new Error(`Could not write the ${coll}.`);
    }

    // --- the record
    await editor.patch(label, [{ path: ['people'], value: nextRecord() }]);

    for (const id of reHide) await editor.setLayer(id, { visible: false }, label);
    if (prevActive && allLayers(editor.doc).some((l) => l.id === prevActive)) editor.setActiveLayer(prevActive);
  };

  /** The new `doc.people`: entries of what this run wrote, plus the old entries whose items still
   * exist (parts not re-made, things outside the area). */
  const nextRecord = (): PeopleRecord => {
    const exists = (coll: VectorCollection) => {
      const ids = new Set((editor.doc[coll] as readonly VectorItem[]).map((it) => it.id));
      return (id: string | undefined) => !!id && ids.has(id);
    };
    const pinLive = exists('pins');
    const regionLive = exists('regions');
    const old = prev ?? null;
    const newPinIds = new Set(put.pins.map((p) => p.id));
    // kingdoms / cultures: record index by run index (for the settlements' kingdom / culture)
    let kingdoms = (old?.kingdoms ?? []).filter((k) => !parts.has('kingdoms') || k.regionIds.some((id) => regionLive(id) && !kingdomRegionIds.flat().includes(id)));
    const kingdomIndexOfRun: number[] = [];
    if (parts.has('kingdoms')) {
      const base = kingdoms.length;
      kingdoms = [
        ...kingdoms,
        ...result.kingdoms.map((k, i) => ({
          regionIds: kingdomRegionIds[i],
          name: k.name,
          ...(factionIds[i] ? { factionId: factionIds[i] } : {}),
          ...(result.settlements.find((x) => x.id === k.capital) ? { capital: `${PREFIX.settlement}${tag}.${k.capital}` } : {}),
          culture: k.culture,
          areaKm2: Math.round(k.area),
          provinces: k.provinces.map((p, j) => ({ regionIds: provinceRegionIds[i][j], name: p.name })),
        })),
      ];
      result.kingdoms.forEach((_, i) => (kingdomIndexOfRun[i] = base + i));
    } else {
      // same seed and settings: the run's kingdom i is the one whose first ring id matches
      result.kingdoms.forEach((_, i) => (kingdomIndexOfRun[i] = kingdoms.findIndex((k) => k.regionIds[0] === `${PREFIX.kingdom}${tag}.${i}.0`)));
    }
    let cultures = (old?.cultures ?? []).filter((c) => !parts.has('cultures') || (c.regionIds.length > 0 && c.regionIds.some((id) => regionLive(id) && !cultureRegionIds.flat().includes(id))));
    const cultureIndexOfRun: number[] = [];
    if (parts.has('cultures') || !cultures.length) {
      // facts only (no regions) when the cultures were never drawn: the pin card still names the language
      const base = cultures.length;
      cultures = [...cultures, ...result.cultures.map((c, i) => ({ name: c.name, language: c.language, regionIds: parts.has('cultures') ? cultureRegionIds[i] : [] }))];
      result.cultures.forEach((_, i) => (cultureIndexOfRun[i] = base + i));
    } else result.cultures.forEach((_, i) => (cultureIndexOfRun[i] = i < cultures.length ? i : -1));
    const kIdx = (k: number) => (k >= 0 ? (kingdomIndexOfRun[k] ?? -1) : -1);
    const cIdx = (c: number) => (c >= 0 ? (cultureIndexOfRun[c] ?? -1) : -1);
    // kingdoms' culture indices are run indices too
    if (parts.has('kingdoms')) for (let i = 0; i < result.kingdoms.length; i++) kingdoms[kingdomIndexOfRun[i]].culture = cIdx(result.kingdoms[i].culture);

    const runSettlement = new Map(result.settlements.map((x) => [`${PREFIX.settlement}${tag}.${x.id}`, x]));
    const settlements = [
      ...(old?.settlements ?? [])
        .filter((e) => pinLive(e.pinId) && !newPinIds.has(e.pinId))
        .map((e) => {
          // a kept settlement the run also computed (same seed): refresh which realm it is in
          const r = runSettlement.get(e.pinId);
          return r && parts.has('kingdoms') ? { ...e, kingdom: kIdx(r.kingdom), province: r.province } : e;
        }),
      ...(parts.has('settlements')
        ? result.settlements.map((x) => ({ pinId: `${PREFIX.settlement}${tag}.${x.id}`, name: x.name, tier: x.tier, reason: x.reason, population: Math.round(x.population), port: x.port, culture: cIdx(x.culture), kingdom: kIdx(x.kingdom), province: x.province }))
        : []),
    ];
    const strongholds = [
      ...(old?.strongholds ?? []).filter((e) => pinLive(e.pinId) && !newPinIds.has(e.pinId)),
      ...(parts.has('strongholds') ? result.strongholds.map((h) => ({ pinId: `${PREFIX.stronghold}${tag}.${h.id}`, name: h.name, kind: h.kind, reason: h.reason, kingdom: kIdx(h.kingdom) })) : []),
    ];
    const landmarks = [
      ...(old?.landmarks ?? []).filter((e) => pinLive(e.pinId) && !newPinIds.has(e.pinId)),
      ...(parts.has('landmarks') ? result.landmarks.map((m) => ({ pinId: `${PREFIX.landmark}${tag}.${m.id}`, name: m.name, kind: m.kind, tier: m.tier, why: m.why })) : []),
    ];
    const pathCount = (prefix: string) => {
      const seen = new Set<string>();
      for (const p of editor.doc.paths) if (isPeopleId(p.id, prefix)) seen.add(p.id.split('.').slice(0, 2).join('.'));
      return seen.size;
    };
    return {
      version: PEOPLE_VERSION,
      settings: result.settings,
      settlements,
      kingdoms,
      cultures,
      strongholds,
      landmarks,
      roads: pathCount(PREFIX.road),
      seaLanes: pathCount(PREFIX.seaLane),
      generatedAt: new Date().toISOString(),
    };
  };

  stageProgress(progress, 'write', 'start', 0);
  const tw = performance.now();
  const inBatch = editor.history.grouping;
  try {
    await asOneStep(editor, label, write);
  } catch (e) {
    finishProgress(progress, e instanceof Error ? e.message : String(e));
    // inside an automation batch: let the batch roll its step back
    if (inBatch) throw e;
    const message = e instanceof Error ? e.message : String(e);
    editor.notify(message, 'warning');
    return { applied: false, message, counts: zeroCounts(), ms: performance.now() - t0 };
  }
  stageProgress(progress, 'write', 'done', performance.now() - tw);
  finishProgress(progress, null);

  const bits: string[] = [];
  const say = (n: number, one: string, many: string) => n && bits.push(`${fmt(n)} ${n === 1 ? one : many}`);
  say(counts.kingdoms, 'kingdom', 'kingdoms');
  say(counts.provinces, 'province', 'provinces');
  say(counts.settlements, 'settlement', 'settlements');
  say(counts.roads, 'road', 'roads');
  say(counts.seaLanes, 'sea lane', 'sea lanes');
  say(counts.strongholds, 'stronghold', 'strongholds');
  say(counts.cultures, 'culture', 'cultures');
  say(counts.landmarks, 'landmark', 'landmarks');
  say(counts.labels, 'name', 'names');
  say(counts.factions, 'faction', 'factions');
  const message = `${bits.length ? `Made ${bits.join(', ')}` : 'Nothing new to place'}${factionNote ? ` (${factionNote})` : ''}`;
  return { applied: true, message, counts, ms: performance.now() - t0 };
}

/** A placed label as a document label: the theme's preset for its kind, then the engine's size /
 * curve / rotation / spacing. */
function labelItem(editor: Editor, pl: PlacedLabel, layer: string, id: string): LabelItem {
  const canvas = editor.doc.canvas;
  const preset = findLabelPreset(editor.doc, LABEL_PRESET[pl.kind]);
  const base = preset ? presetStyle(preset, canvas) : { font: 'IM FELL DW Pica', size: pl.size, colour: '#3e351f' };
  const item: LabelItem = { ...base, id, layer, text: pl.text, x: pl.x, y: pl.y, size: Math.max(4, Math.round(pl.size * 10) / 10) };
  delete item.curve;
  if (pl.spline && pl.spline.length >= 4) item.spline = pl.spline;
  if (pl.rotation) item.rotation = pl.rotation;
  if (pl.letterSpacing !== undefined) {
    if (pl.letterSpacing) item.letterSpacing = pl.letterSpacing;
    else delete item.letterSpacing;
  }
  if (pl.kind === 'culture') item.opacity = 0.8;
  return item;
}
