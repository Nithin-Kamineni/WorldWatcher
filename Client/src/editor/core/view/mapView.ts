/** Plan 12 S4: the map views switch (Physical · Political · Climate · Biomes · Winds & currents; S8 Magic),
 * the seasons look (F17) and the "what's here" probe (F3) - UI state per editor, never the
 * document and never an undo step.
 *
 *   - A view is a set of layer KINDS hidden at render time (`hiddenLayerKinds`) plus at most one
 *     data overlay (`dataModeOf`). `render/EditorScene.ts` hides the layers' containers through
 *     `layerContainerSources` each frame, like the floor hider, so the DM's own layer toggles
 *     stay exactly as they were. Exports and the published render never see a view.
 *   - Seasons are independent of the view: a translucent look over whichever view is up.
 *   - The probe: CanvasInput hands hover points and (while it is armed) left presses here before
 *     the tool sees them; React subscribes locally (`onMapViewChange`) and coalesces to a frame.
 *
 * Session-only: a new editor (another map, a reload) starts on Political with seasons off. No
 * React, no Pixi. */
import { allLayers } from '../document/createDocument';
import type { LayerKind, MapProjectDoc } from '../document/types';

export const MAP_VIEW_IDS = ['physical', 'political', 'climate', 'biomes', 'winds', 'magic'] as const;
export type MapViewId = (typeof MAP_VIEW_IDS)[number];

export const MAP_VIEWS: Record<MapViewId, { label: string; hint: string }> = {
  physical: { label: 'Physical', hint: 'Land, water and relief - territories and pins hidden.' },
  political: { label: 'Political', hint: 'Everything as your layers have it.' },
  climate: { label: 'Climate', hint: 'Physical + a climate data map (classes, temperature, rainfall or soil).' },
  biomes: { label: 'Biomes', hint: 'Physical + the biome map.' },
  winds: { label: 'Winds & currents', hint: 'Physical + prevailing winds and ocean currents (warm red, cold blue).' },
  magic: { label: 'Magic', hint: 'Physical + ley lines, nexuses, magic zones and floating islands - shown even where their layers are hidden.' },
};

export const CLIMATE_MAPS = ['koppen', 'temperature', 'rainfall', 'soil'] as const;
export type ClimateMap = (typeof CLIMATE_MAPS)[number];
export const CLIMATE_MAP_LABELS: Record<ClimateMap, string> = { koppen: 'Climate classes', temperature: 'Temperature', rainfall: 'Rainfall', soil: 'Soil' };

export const TEMP_MONTHS = ['annual', 'jan', 'jul'] as const;
export type TempMonth = (typeof TEMP_MONTHS)[number];
export const TEMP_MONTH_LABELS: Record<TempMonth, string> = { annual: 'Annual mean', jan: 'January', jul: 'July' };

export const SEASONS = ['off', 'spring', 'summer', 'autumn', 'winter'] as const;
export type Season = (typeof SEASONS)[number];
export const SEASON_LABELS: Record<Season, string> = { off: 'Off', spring: 'Spring', summer: 'Summer', autumn: 'Autumn', winter: 'Winter' };

/** What the data overlay draws (null = none). */
export type DataMode = 'koppen' | 'temperature' | 'rainfall' | 'soil' | 'biomes' | 'winds';

export interface ProbePoint {
  /** Image px. */
  x: number;
  y: number;
  /** Canvas (screen) px, where the readout sits. */
  sx: number;
  sy: number;
}

export interface MapViewState {
  view: MapViewId;
  climateMap: ClimateMap;
  month: TempMonth;
  season: Season;
  /** "What's here" on: hover reads out, a click pins (and does not reach the tool). */
  probe: boolean;
  hover: ProbePoint | null;
  pinned: ProbePoint | null;
  /** Bumps on every change but hover (the renderer and the switch key on it). */
  version: number;
  /** Bumps on hover moves too (the readout keys on it). */
  hoverVersion: number;
}

const states = new WeakMap<object, MapViewState>();
const listeners = new WeakMap<object, Set<() => void>>();

export function mapViewState(editor: object): MapViewState {
  let s = states.get(editor);
  if (!s) states.set(editor, (s = { view: 'political', climateMap: 'koppen', month: 'annual', season: 'off', probe: true, hover: null, pinned: null, version: 0, hoverVersion: 0 }));
  return s;
}

function changed(editor: object): void {
  for (const fn of [...(listeners.get(editor) ?? [])]) fn();
}

export function onMapViewChange(editor: object, fn: () => void): () => void {
  let set = listeners.get(editor);
  if (!set) listeners.set(editor, (set = new Set()));
  set.add(fn);
  return () => set!.delete(fn);
}

export type MapViewPatch = Partial<Pick<MapViewState, 'view' | 'climateMap' | 'month' | 'season' | 'probe'>>;

/** Change the view / sub-choices. Unknown values are ignored (callers validate). */
export function setMapView(editor: object, patch: MapViewPatch): MapViewState {
  const s = mapViewState(editor);
  let any = false;
  if (patch.view && patch.view !== s.view && (MAP_VIEW_IDS as readonly string[]).includes(patch.view)) {
    s.view = patch.view;
    any = true;
  }
  if (patch.climateMap && patch.climateMap !== s.climateMap && (CLIMATE_MAPS as readonly string[]).includes(patch.climateMap)) {
    s.climateMap = patch.climateMap;
    any = true;
  }
  if (patch.month && patch.month !== s.month && (TEMP_MONTHS as readonly string[]).includes(patch.month)) {
    s.month = patch.month;
    any = true;
  }
  if (patch.season && patch.season !== s.season && (SEASONS as readonly string[]).includes(patch.season)) {
    s.season = patch.season;
    any = true;
  }
  if (typeof patch.probe === 'boolean' && patch.probe !== s.probe) {
    s.probe = patch.probe;
    any = true;
  }
  if (!any) return s;
  // A probe only makes sense over a data look: leaving one drops the pinned card.
  if (!probeArmed(editor)) {
    s.pinned = null;
    s.hover = null;
  }
  s.version++;
  s.hoverVersion++;
  changed(editor);
  return s;
}

/** Plan 12 S8: the views a map offers - the climate ones need a world with a climate, Magic needs
 * the Magic stage's record. Physical and Political are always there. */
export function availableMapViews(o: { climate: boolean; magic: boolean }): MapViewId[] {
  return MAP_VIEW_IDS.filter((id) => (id === 'magic' ? o.magic : id === 'physical' || id === 'political' ? true : o.climate));
}

/** The next view in switch order (the "Next map view" key), among the available ones. */
export function nextMapView(view: MapViewId, available: readonly MapViewId[] = MAP_VIEW_IDS): MapViewId {
  const list = available.length ? available : MAP_VIEW_IDS;
  const i = list.indexOf(view);
  return list[(i + 1) % list.length];
}

/** The data overlay a state draws, or null. */
export function dataModeOf(s: Pick<MapViewState, 'view' | 'climateMap'>): DataMode | null {
  switch (s.view) {
    case 'climate':
      return s.climateMap;
    case 'biomes':
      return 'biomes';
    case 'winds':
      return 'winds';
    default:
      return null;
  }
}

const PHYSICAL_HIDES: readonly LayerKind[] = ['regions', 'pins'];

/** Layer kinds a view hides at render time. Political shows everything as the DM has it; the
 * physical and data views hide territories and pins (a data map reads under neither). */
export function hiddenLayerKinds(view: MapViewId): readonly LayerKind[] {
  return view === 'political' ? [] : PHYSICAL_HIDES;
}

/** Plan 12 S8: a layer the Magic stage made (`params.worldgenMagic`). */
const isMagicLayer = (l: { params: Record<string, unknown> }): boolean => typeof l.params.worldgenMagic === 'string';

/** The layer ids of `doc` a view hides. The Magic view hides like Physical but keeps the magic
 * layers. */
export function hiddenLayerIds(doc: MapProjectDoc, view: MapViewId): string[] {
  const kinds = hiddenLayerKinds(view);
  if (!kinds.length) return [];
  return allLayers(doc)
    .filter((l) => kinds.includes(l.kind) && !(view === 'magic' && isMagicLayer(l)))
    .map((l) => l.id);
}

/** Plan 12 S8: the layer ids a view SHOWS whatever their eye says (the Magic view: every magic
 * layer, so the hidden Magic zones read there). Render time only, like the hiding. */
export function shownLayerIds(doc: MapProjectDoc, view: MapViewId): string[] {
  if (view !== 'magic') return [];
  return allLayers(doc)
    .filter(isMagicLayer)
    .map((l) => l.id);
}

/** Whether the probe takes hover points and presses: on, and some data look is showing. */
export function probeArmed(editor: object): boolean {
  const s = mapViewState(editor);
  return s.probe && (dataModeOf(s) !== null || s.season !== 'off');
}

/** CanvasInput's hover half (null = the pointer left, or is off the globe). */
export function setProbeHover(editor: object, p: ProbePoint | null): void {
  const s = mapViewState(editor);
  if (!p && !s.hover) return;
  if (p && !probeArmed(editor)) return;
  s.hover = p;
  s.hoverVersion++;
  changed(editor);
}

/** CanvasInput's press half: while the probe is armed a left press pins the readout there and is
 * consumed (true) - the tool never sees it. */
export function probePress(editor: object, p: ProbePoint): boolean {
  if (!probeArmed(editor)) return false;
  const s = mapViewState(editor);
  s.pinned = { ...p };
  s.version++;
  s.hoverVersion++;
  changed(editor);
  return true;
}

export function clearProbePin(editor: object): void {
  const s = mapViewState(editor);
  if (!s.pinned) return;
  s.pinned = null;
  s.version++;
  s.hoverVersion++;
  changed(editor);
}

/** JSON for automation (`view.get`). */
export function mapViewInfo(editor: object, doc: MapProjectDoc) {
  const s = mapViewState(editor);
  return {
    view: s.view,
    climateMap: s.climateMap,
    month: s.month,
    season: s.season,
    probe: s.probe,
    dataMode: dataModeOf(s),
    hiddenLayerKinds: [...hiddenLayerKinds(s.view)],
    hiddenLayers: hiddenLayerIds(doc, s.view),
    shownLayers: shownLayerIds(doc, s.view),
    pinned: s.pinned ? { x: Math.round(s.pinned.x), y: Math.round(s.pinned.y) } : null,
  };
}
