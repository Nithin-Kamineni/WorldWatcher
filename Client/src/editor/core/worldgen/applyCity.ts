/** Plan 12 S12: the city / town generator on a map. Reads the site (the land and freshwater layers,
 * doc.rivers and - on a "Make city map" child - the From-context record), runs `buildCity`, and
 * writes everything as ONE undo step "Generate city", on the editor's own vectors so it all stays
 * editable:
 *
 *   Districts       regions  visible    a faint tint + dashed edge per district
 *   Fields          paths    visible    farmland strips outside the walls (shapes)
 *   Streets         paths    visible    main streets, streets, lanes; plazas, bridges and piers (shapes)
 *   Buildings       paths    visible    one polygon shape per building, roofs by district
 *   City walls      paths    visible    wall-style paths cut at the gates, towers (shapes), citadel ring
 *   Places          pins     visible    points of interest, tier 3-5 (fence / thieves' den / haunted
 *                                       house pins are GM-only)
 *   City names      labels   visible    the city, its districts, main streets and places
 *
 * A blank map (no land at all) first gets the site's own ground - coast, river - from the same
 * builders a From-context child uses (city/site.ts, atlas/siteContext.ts), inside the same step.
 * Generated ids are `ct<part><seed36>.<ref>`, so a re-run replaces only what it made; hand-made
 * items on those layers stay. Facts live in `doc.city` (city/record.ts), never on the items. */
import type { Editor } from '../Editor';
import { tileSampler, siteLandTile, siteTileKeys, siteRiver, readSiteContext, type SiteContext, type SiteGeometry } from '../atlas/siteContext';
import { unitsKmPerPx } from '../atlas/geoFrame';
import { allLayers } from '../document/createDocument';
import { FRESHWATER_LAYER_ID } from '../document/freshwater';
import { presetStyle, type LabelItem } from '../document/labels';
import type { PinGlyph, PinItem } from '../document/pins';
import type { Layer, LayerKind } from '../document/types';
import type { PathItem, RegionItem, ShapeItem, VectorCollection, VectorDelta, VectorItem } from '../document/vector';
import { landLayerId } from '../procgen/applyLandmass';
import { addRecordedRiver } from '../procgen/riverEdit';
import { findLabelPreset } from '../theme/labelPresets';
import { buildCity } from './city/build';
import { CITY_VERSION, LANDMARK_LABELS, USE_LABELS, cityRecordSummary, normalizeCityRecord, type CityRecord } from './city/record';
import { CITY_DEFAULTS, DISTRICT_LABELS, normalizeCitySettings } from './city/settings';
import { stampRiver, syntheticSite } from './city/site';
import type { BuildingUse, CityInput, CityResult, CitySettings, DistrictKind, LandmarkKind } from './city/types';

export const CITY_LABEL = 'Generate city';
export const CITY_REMOVE_LABEL = 'Remove city';

export type CityLayerKey = 'districts' | 'fields' | 'streets' | 'buildings' | 'walls' | 'places' | 'names';

interface LayerSpec {
  kind: LayerKind;
  name: string;
  params: Record<string, unknown>;
}

/** In creation order (each new layer goes on top of its group). */
export const CITY_LAYERS: Record<CityLayerKey, LayerSpec> = {
  districts: { kind: 'regions', name: 'Districts', params: {} },
  fields: { kind: 'paths', name: 'Fields', params: {} },
  streets: { kind: 'paths', name: 'Streets', params: {} },
  buildings: { kind: 'paths', name: 'Buildings', params: {} },
  walls: { kind: 'paths', name: 'City walls', params: {} },
  places: { kind: 'pins', name: 'Places', params: { colour: '#7a4b2a', glyph: 'pin' } },
  names: { kind: 'labels', name: 'City names', params: {} },
};

export const CITY_PREFIX = { building: 'ctb', street: 'cts', district: 'ctd', wall: 'ctw', tower: 'ctt', plaza: 'ctp', bridge: 'ctg', dock: 'ctk', field: 'ctf', pin: 'ctn', label: 'ctL', citadel: 'ctc' } as const;

const isCityId = (id: string): boolean => /^ct[bsdwtpgkfnLc][0-9a-z]+\./.test(id);
const COLLS = ['pins', 'paths', 'regions', 'shapes', 'labels'] as const;

/** The generated layer with this key (by `params.worldgenCity`), or undefined. */
export function cityLayer(editor: Editor, key: CityLayerKey): Layer | undefined {
  const spec = CITY_LAYERS[key];
  return allLayers(editor.doc).find((l) => l.kind === spec.kind && l.params.worldgenCity === key);
}

export function cityRecordOf(editor: Editor): CityRecord | null {
  return normalizeCityRecord(editor.doc.city);
}

export interface CityOutcome {
  applied: boolean;
  message: string;
  counts: { buildings: number; streets: number; districts: number; landmarks: number };
  ms: number;
}

export interface GenerateCityOptions {
  settings?: Partial<CitySettings>;
  label?: string;
  /** Test seam: run on this input instead of reading the map. */
  input?: CityInput;
  /** Set the map's scale first (km units), in the same step: a "Make city map" child of a flat map
   * is cut from a dot of its parent, so its own units say nothing about streets. */
  mPerPx?: number;
}

const zero = () => ({ buildings: 0, streets: 0, districts: 0, landmarks: 0 });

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

/** Metres per image px of the open map: its km / mi units, else 0.5 m (a city canvas's usual). */
export function cityMetresPerPx(editor: Editor): number {
  const k = unitsKmPerPx(editor.doc.canvas);
  if (k) return k * 1000;
  const u = editor.doc.canvas.units;
  if (u && u.perPixel > 0 && u.name === 'm') return u.perPixel;
  if (u && u.perPixel > 0 && u.name === 'ft') return u.perPixel * 0.3048;
  return 0.5;
}

const GRID_W = 384;

/** The generator's input for the open map (never writes). */
export function cityInputFor(editor: Editor, settings: CitySettings): CityInput {
  const doc = editor.doc;
  const { width, height } = doc.canvas;
  const gw = Math.min(GRID_W, width);
  const gh = Math.max(8, Math.round((gw * height) / width));
  const cell = width / gw;
  const data = new Uint8Array(gw * gh);
  const of = (rid: string | null) => {
    const st = rid ? editor.raster.get(rid) : undefined;
    return st && st.tileCount ? tileSampler(st, st.scale, st.tileSize, Math.ceil(width * st.scale), Math.ceil(height * st.scale)) : null;
  };
  const land = of(landLayerId(editor));
  const fresh = of(FRESHWATER_LAYER_ID);
  let any = false;
  for (let y = 0; y < gh; y++)
    for (let x = 0; x < gw; x++) {
      const px = (x + 0.5) * cell;
      const py = (y + 0.5) * (height / gh);
      const wet = (land ? land(px, py) < 128 : true) || (fresh ? fresh(px, py) >= 128 : false);
      if (wet) {
        data[y * gw + x] = 1;
        any = true;
      }
    }
  const rivers: CityInput['rivers'] = (doc.rivers ?? []).map((r) => ({ points: r.points.slice(), width: r.width }));
  for (const r of rivers) any = stampRiver(data, gw, gh, cell, r.points, r.width) || any;
  const ctx = readSiteContext(doc.parent?.context);
  // Coast facing: the context's, else from where the water lies relative to the centre.
  let facing = ctx?.coast.present ? ctx.coast.facingDeg : undefined;
  if (facing === undefined && any) {
    let sx = 0;
    let sy = 0;
    let n = 0;
    for (let y = 0; y < gh; y++)
      for (let x = 0; x < gw; x++)
        if (data[y * gw + x]) {
          sx += x - gw / 2;
          sy += y - gh / 2;
          n++;
        }
    if (n && n < gw * gh * 0.9 && Math.hypot(sx, sy) / n > gw * 0.05) facing = ((Math.round((Math.atan2(sx, -sy) * 180) / Math.PI) % 360) + 360) % 360;
  }
  const roads = ctx?.roads.length ? ctx.roads : syntheticSite(settings).roads;
  return {
    width,
    height,
    mPerPx: cityMetresPerPx(editor),
    water: any ? { w: gw, h: gh, data } : null,
    ...(facing !== undefined ? { coastFacingDeg: facing, downhillDeg: facing } : {}),
    rivers,
    roads,
  };
}

/** Does the map have no ground at all yet (a blank map)? */
function isBlank(editor: Editor): boolean {
  const lid = landLayerId(editor);
  const st = lid ? editor.raster.get(lid) : undefined;
  return !!lid && (!st || st.tileCount === 0);
}

/** Lay the synthetic site's ground (land with its coast, a river) on a blank map. */
async function writeSiteGround(editor: Editor, ctx: SiteContext, seed: number, label: string): Promise<void> {
  const lid = landLayerId(editor);
  if (!lid) return;
  const st = editor.raster.get(lid);
  if (!st) return;
  const g: SiteGeometry = { width: editor.doc.canvas.width, height: editor.doc.canvas.height, scale: st.scale, tileSize: st.tileSize, seed };
  await editor.editRaster(lid, label, (s) => {
    for (const k of siteTileKeys(g)) {
      const t = siteLandTile(ctx, g, k);
      if (t) s.replaceTile(k, t);
    }
  });
  const r = siteRiver(ctx, g);
  if (r) {
    const pts: { x: number; y: number }[] = [];
    for (let i = 0; i + 1 < r.points.length; i += 2) pts.push({ x: r.points[i], y: r.points[i + 1] });
    await addRecordedRiver(editor, pts, { width: r.width, roughness: r.roughness, meander: r.meander, fadeIn: false, taper: false, seed: r.seed });
  }
}

/** Run the city generator and write it (one undo step). Settings default to the map's last run,
 * then CITY_DEFAULTS. */
export async function generateCity(editor: Editor, opts: GenerateCityOptions = {}): Promise<CityOutcome> {
  const t0 = performance.now();
  const fail = (message: string): CityOutcome => {
    editor.notify(message, 'warning');
    return { applied: false, message, counts: zero(), ms: performance.now() - t0 };
  };
  if (editor.doc.mode !== 'atlas') return fail('The city generator draws on atlas maps - make a city or town map first.');
  const prev = cityRecordOf(editor);
  const given = Object.fromEntries(Object.entries(opts.settings ?? {}).filter(([, v]) => v !== undefined)) as Partial<CitySettings>;
  const settings = normalizeCitySettings({ ...CITY_DEFAULTS, ...(prev?.settings ?? {}), ...given });
  const keys = Object.keys(CITY_LAYERS) as CityLayerKey[];
  const locked = keys.map((k) => cityLayer(editor, k)).filter((l): l is Layer => !!l && l.locked);
  if (locked.length) return fail(`${locked.map((l) => `"${l.name}"`).join(', ')} ${locked.length === 1 ? 'is' : 'are'} locked - unlock ${locked.length === 1 ? 'it' : 'them'} to generate the city again.`);
  const label = opts.label ?? CITY_LABEL;
  let counts = zero();
  try {
    await asOneStep(editor, label, async () => {
      if (opts.mPerPx && opts.mPerPx > 0) await editor.patch(label, [{ path: ['canvas', 'units'], value: { name: 'km', perPixel: opts.mPerPx / 1000 } }]);
      if (!opts.input && isBlank(editor)) await writeSiteGround(editor, syntheticSite(settings), settings.seed, label);
      const input = opts.input ?? cityInputFor(editor, settings);
      if (input.water && input.water.data.every((v) => v === 1)) throw new Error('There is no dry ground on this map to build on.');
      const result = buildCity(input, settings);
      counts = await writeCity(editor, result, input.mPerPx, label);
    });
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
  const rec = cityRecordOf(editor);
  const message = rec ? `Built ${cityRecordSummary(rec)}` : 'Built the city';
  editor.notify(message, 'success');
  return { applied: true, message, counts, ms: performance.now() - t0 };
}

/** Remove every generated city item and the record (one undo step). Layers and ground stay. */
export async function removeCity(editor: Editor): Promise<boolean> {
  if (!editor.doc.city && !COLLS.some((c) => (editor.doc[c] as readonly VectorItem[]).some((it) => isCityId(it.id)))) return false;
  await asOneStep(editor, CITY_REMOVE_LABEL, async () => {
    for (const coll of COLLS) {
      const remove = (editor.doc[coll] as readonly VectorItem[]).filter((it) => isCityId(it.id) && !editor.vectorEditBlocker(coll, it.layer)).map((it) => it.id);
      if (remove.length && !(await editor.editVector(coll, CITY_REMOVE_LABEL, { put: [], remove }))) throw new Error(`Could not remove the ${coll}.`);
    }
    await editor.patch(CITY_REMOVE_LABEL, [{ path: ['city'], value: undefined }]);
  });
  return true;
}

const ROOF: Record<DistrictKind, string> = {
  market: '#a8724f',
  residential: '#a06a48',
  craft: '#94664a',
  slums: '#8c7b66',
  noble: '#6c6f84',
  temple: '#b49e78',
  docks: '#7c6a58',
  castle: '#77736b',
  outside: '#9b8458',
};
const DISTRICT_TINT: Record<DistrictKind, string> = {
  market: '#d9a441',
  residential: '#b08a5a',
  craft: '#a0603a',
  slums: '#7a6a58',
  noble: '#5d6fb0',
  temple: '#c9b37a',
  docks: '#3f7fa8',
  castle: '#6b6b6b',
  outside: '#7f9a4f',
};
const PLACE_GLYPH: Record<LandmarkKind, PinGlyph> = {
  inn: 'camp',
  tavern: 'camp',
  shrine: 'temple',
  temple: 'temple',
  guildhall: 'shield',
  smithy: 'battle',
  fence: 'treasure',
  'thieves-den': 'skull',
  'haunted-house': 'ruins',
  alchemist: 'star',
  bathhouse: 'pin',
  stables: 'pin',
  library: 'scroll',
  barracks: 'castle',
  manor: 'castle',
  warehouse: 'port',
  lighthouse: 'tower',
  graveyard: 'ruins',
};
/** Points of interest the players should not get off the map. */
const SECRET_PLACES: ReadonlySet<LandmarkKind> = new Set<LandmarkKind>(['fence', 'thieves-den', 'haunted-house']);

/** A roof colour nudged per building (integer hash of its ref), so a district is not one flat tone. */
function shade(hex: string, ref: string): string {
  let h = 2166136261;
  for (let i = 0; i < ref.length; i++) h = Math.imul(h ^ ref.charCodeAt(i), 16777619);
  const k = (((h >>> 0) % 21) - 10) / 100; // -10% .. +10%
  const c = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16);
    return Math.max(0, Math.min(255, Math.round(v * (1 + k))))
      .toString(16)
      .padStart(2, '0');
  };
  return `#${c(1)}${c(3)}${c(5)}`;
}

async function writeCity(editor: Editor, r: CityResult, mPerPx: number, label: string): Promise<CityOutcome['counts']> {
  const canvas = editor.doc.canvas;
  const longEdge = Math.max(canvas.width, canvas.height);
  const s = Math.max(0.25, longEdge / 4096);
  const lw = (v: number) => Math.round(v * s * 10) / 10;
  const m = (metres: number) => Math.round((metres / mPerPx) * 10) / 10;
  const tag = (r.settings.seed >>> 0).toString(36);
  const id = (p: keyof typeof CITY_PREFIX, ref: string) => `${CITY_PREFIX[p]}${tag}.${ref}`;

  const prevActive = editor.activeLayer?.id ?? null;
  const layerIds = new Map<CityLayerKey, string>();
  for (const key of Object.keys(CITY_LAYERS) as CityLayerKey[]) {
    const spec = CITY_LAYERS[key];
    let layer = cityLayer(editor, key);
    if (!layer) {
      const lid = await editor.addLayer(spec.kind, spec.name, { ...spec.params, worldgenCity: key });
      layer = allLayers(editor.doc).find((l) => l.id === lid)!;
    } else if (!layer.visible) {
      await editor.setLayer(layer.id, { visible: true }, label);
    }
    layerIds.set(key, layer.id);
  }
  const L = (k: CityLayerKey) => layerIds.get(k)!;

  const put: { pins: PinItem[]; paths: PathItem[]; regions: RegionItem[]; shapes: ShapeItem[]; labels: LabelItem[] } = { pins: [], paths: [], regions: [], shapes: [], labels: [] };
  const districtIndex = new Map(r.districts.map((d, i) => [d.ref, i]));
  const districtKind = new Map(r.districts.map((d) => [d.ref, d.kind]));

  for (const d of r.districts) {
    if (d.outline.length < 6) continue;
    put.regions.push({ id: id('district', d.ref), layer: L('districts'), points: d.outline, name: d.name, colour: DISTRICT_TINT[d.kind], borderWidth: lw(1.2), borderStyle: 'dash', innerOpacity: 0.1, smoothing: 0.3 });
  }
  for (const f of r.fields) put.shapes.push({ id: id('field', f.ref), layer: L('fields'), kind: 'polygon', points: f.points, fill: { material: null, colour: '#b7c28a', opacity: 0.55 }, border: { style: 'solid', colour: '#7d8a55', width: lw(0.6) }, z: 0 });

  const STREET_COLOUR = '#e6d8b5';
  for (const st of r.streets) {
    const main = st.kind === 'main';
    put.paths.push({ id: id('street', st.ref), layer: L('streets'), points: st.points, style: 'solid', colour: main ? '#efe3c2' : STREET_COLOUR, width: Math.max(1, Math.round(st.width * 10) / 10), sharp: true, z: main ? 2 : st.kind === 'street' ? 1 : 0, ...(st.points.length >= 6 ? {} : {}) });
  }
  for (const p of r.plazas) put.shapes.push({ id: id('plaza', p.ref), layer: L('streets'), kind: 'polygon', points: p.points, fill: { material: null, colour: p.kind === 'castle-yard' ? '#cfc6b0' : '#eadcb8', opacity: 1 }, border: null, z: 0 });
  for (const b of r.bridges) put.shapes.push({ id: id('bridge', b.ref), layer: L('streets'), kind: 'polygon', points: b.points, fill: { material: null, colour: '#8a6440', opacity: 1 }, border: { style: 'solid', colour: '#4a3420', width: lw(0.8) }, z: 3 });
  for (const k of r.docks) put.shapes.push({ id: id('dock', k.ref), layer: L('streets'), kind: 'polygon', points: k.points, fill: { material: null, colour: '#7d5d3c', opacity: 1 }, border: { style: 'solid', colour: '#4a3420', width: lw(0.6) }, z: 3 });

  const borders = r.buildings.length <= 4000;
  const buildingEntries: CityRecord['buildings'] = {};
  for (const b of r.buildings) {
    const kind = districtKind.get(b.districtRef) ?? 'residential';
    const sid = id('building', b.ref);
    const special = b.use === 'temple' || b.use === 'keep' || b.use === 'manor' || b.use === 'hall' || b.use === 'tower';
    put.shapes.push({ id: sid, layer: L('buildings'), kind: 'polygon', points: b.points, fill: { material: null, colour: shade(special ? '#5f5a66' : ROOF[kind], b.ref), opacity: 1 }, border: borders ? { style: 'solid', colour: '#3b2a1a', width: lw(0.5) } : null, z: b.storeys });
    buildingEntries[sid] = { use: b.use, district: districtIndex.get(b.districtRef) ?? 0, storeys: b.storeys };
  }

  if (r.wall) {
    const stone = r.wall.kind === 'stone';
    r.wall.segments.forEach((seg, i) => {
      if (seg.length >= 4) put.paths.push({ id: id('wall', `s${i}`), layer: L('walls'), points: seg, style: stone ? 'wall' : 'solid', colour: stone ? '#ffffff' : '#6b4a2b', width: stone ? m(3.5) : m(1.2), sharp: true, z: 1 });
    });
    if (stone)
      r.wall.towers.forEach((t, i) => {
        const rad = m(3.2);
        put.shapes.push({ id: id('tower', `t${i}`), layer: L('walls'), kind: 'ellipse', points: [], box: { cx: t.x, cy: t.y, rx: rad, ry: rad }, fill: { material: null, colour: '#8c877d', opacity: 1 }, border: { style: 'solid', colour: '#3d3a35', width: lw(0.8) }, z: 2 });
      });
  }
  if (r.citadel && r.citadel.loop.length >= 6) put.paths.push({ id: id('citadel', 'ring'), layer: L('walls'), points: r.citadel.loop, closed: true, style: 'wall', colour: '#ffffff', width: m(4), sharp: true, z: 1 });

  // Labels
  const names = L('names');
  const style = (presetId: string, size: number, colour: string) => {
    const preset = findLabelPreset(editor.doc, presetId);
    const base = preset ? presetStyle(preset, canvas) : { font: 'IM FELL DW Pica', size, colour };
    return { ...base, size: Math.round(size * 10) / 10 };
  };
  const labelId = new Map<string, string>();
  for (const l of r.labels) {
    const lid = id('label', l.ref);
    labelId.set(l.ref, lid);
    const size = l.kind === 'city' ? lw(54) : l.kind === 'district' ? lw(30) : l.kind === 'street' ? lw(11) : l.kind === 'water' ? lw(16) : lw(11);
    const base = l.kind === 'city' ? style('city', size, '#2e2416') : l.kind === 'district' ? { ...style('town', size, '#3a2c1a'), colour: '#3a2c1a' } : style('town', size, '#3e351f');
    put.labels.push({
      ...base,
      id: lid,
      layer: names,
      text: l.text,
      x: l.x,
      y: l.y,
      ...(l.rotation ? { rotation: Math.round(l.rotation * 1000) / 1000 } : {}),
      ...(l.kind === 'district' ? { letterSpacing: 0.12 } : {}),
      ...(l.kind !== 'city' ? { outline: { colour: '#f3ead2', width: lw(l.kind === 'district' ? 2.5 : 1.5), opacity: 0.85 } } : {}),
    } as LabelItem);
  }

  // Places
  const landmarkEntries: CityRecord['landmarks'] = [];
  for (const p of r.landmarks) {
    const pid = id('pin', p.ref);
    put.pins.push({ id: pid, layer: L('places'), x: p.x, y: p.y, glyph: PLACE_GLYPH[p.kind], tier: p.tier, ...(SECRET_PLACES.has(p.kind) ? { gmOnly: true } : {}) });
    const lab = r.labels.find((l) => l.kind === 'landmark' && l.text === p.name);
    landmarkEntries.push({ pinId: pid, ...(lab ? { labelId: labelId.get(lab.ref) } : {}), shapeId: id('building', p.buildingRef), name: p.name, kind: p.kind, district: districtIndex.get(p.districtRef) ?? 0, why: p.why });
  }

  for (const coll of COLLS) {
    const items = put[coll] as VectorItem[];
    const keep = new Set(items.map((it) => it.id));
    const remove = (editor.doc[coll] as readonly VectorItem[]).filter((it) => isCityId(it.id) && !keep.has(it.id) && !editor.vectorEditBlocker(coll as VectorCollection, it.layer)).map((it) => it.id);
    if (!items.length && !remove.length) continue;
    const delta: VectorDelta = { put: items, remove };
    if (!(await editor.editVector(coll, label, delta))) throw new Error(`Could not write the ${coll}.`);
  }

  const record: CityRecord = {
    version: CITY_VERSION,
    settings: r.settings,
    generatedAt: new Date().toISOString(),
    name: r.name,
    mPerPx,
    centre: r.centre,
    districts: r.districts.map((d) => {
      const lab = r.labels.find((l) => l.kind === 'district' && l.text === d.name);
      return { regionId: id('district', d.ref), ...(lab ? { labelId: labelId.get(lab.ref) } : {}), name: d.name, kind: d.kind };
    }),
    buildings: buildingEntries,
    landmarks: landmarkEntries,
    stats: { ...r.stats, streets: r.streets.length },
  };
  await editor.patch(label, [{ path: ['city'], value: record }]);
  if (prevActive && allLayers(editor.doc).some((l) => l.id === prevActive)) editor.setActiveLayer(prevActive);
  return { buildings: r.buildings.length, streets: r.streets.length, districts: r.districts.length, landmarks: r.landmarks.length };
}

// ------------------------------------------------------------------------------ facts

export interface CityLandmarkFacts {
  pinId: string;
  name: string;
  kind: LandmarkKind;
  kindLabel: string;
  district: string;
  why: string;
  shapeId: string;
}

/** The facts behind a generated point-of-interest pin, or null. */
export function cityFactsForPin(editor: Editor, pinId: string): CityLandmarkFacts | null {
  const rec = cityRecordOf(editor);
  const l = rec?.landmarks.find((e) => e.pinId === pinId);
  if (!rec || !l) return null;
  const d = rec.districts[l.district];
  return { pinId, name: l.name, kind: l.kind, kindLabel: LANDMARK_LABELS[l.kind], district: d ? d.name : '', why: l.why, shapeId: l.shapeId };
}

export interface CityBuildingInfo {
  shapeId: string;
  use: BuildingUse;
  useLabel: string;
  district: string;
  storeys: number;
  /** The point of interest in it, if any. */
  landmark?: { pinId: string; name: string; kind: LandmarkKind };
  /** Footprint, metres (its oriented bounding box). */
  widthM: number;
  heightM: number;
}

/** The oriented bounding box of a polygon along its longest edge: [long side, short side] in px,
 * the long side's direction (radians) and the centre. */
export function orientedBox(points: readonly number[]): { long: number; short: number; angle: number; cx: number; cy: number } {
  const n = points.length / 2;
  let best = 0;
  let ang = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dx = points[j * 2] - points[i * 2];
    const dy = points[j * 2 + 1] - points[i * 2 + 1];
    const l = dx * dx + dy * dy;
    if (l > best) {
      best = l;
      ang = Math.atan2(dy, dx);
    }
  }
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  let u0 = Infinity;
  let u1 = -Infinity;
  let v0 = Infinity;
  let v1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = points[i * 2];
    const y = points[i * 2 + 1];
    const u = x * c + y * s;
    const v = -x * s + y * c;
    u0 = Math.min(u0, u);
    u1 = Math.max(u1, u);
    v0 = Math.min(v0, v);
    v1 = Math.max(v1, v);
  }
  const um = (u0 + u1) / 2;
  const vm = (v0 + v1) / 2;
  return { long: u1 - u0, short: v1 - v0, angle: ang, cx: um * c - vm * s, cy: um * s + vm * c };
}

/** What a generated building shape is, or null for any other shape. */
export function cityBuildingInfo(editor: Editor, shapeId: string): CityBuildingInfo | null {
  const rec = cityRecordOf(editor);
  const b = rec?.buildings[shapeId];
  const shape = editor.doc.shapes.find((s) => s.id === shapeId);
  if (!rec || !b || !shape || shape.points.length < 6) return null;
  const box = orientedBox(shape.points);
  const d = rec.districts[b.district];
  const lm = rec.landmarks.find((l) => l.shapeId === shapeId);
  return {
    shapeId,
    use: b.use,
    useLabel: USE_LABELS[b.use],
    district: d ? d.name : DISTRICT_LABELS.residential,
    storeys: b.storeys,
    ...(lm ? { landmark: { pinId: lm.pinId, name: lm.name, kind: lm.kind } } : {}),
    widthM: Math.round(box.long * rec.mPerPx * 10) / 10,
    heightM: Math.round(box.short * rec.mPerPx * 10) / 10,
  };
}
