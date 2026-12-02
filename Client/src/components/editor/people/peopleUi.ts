/** Plan 12 S6: the People UI's words and small rules, shared by PeopleDialog, the New map's People
 * group and the layer details card (kept out of the component files so Fast Refresh works). */
import type { Editor } from '../../../editor/core/Editor';
import { allLayers } from '../../../editor/core/document/createDocument';
import type { LandmarkTier, PeoplePart, PeopleSettings } from '../../../editor/core/worldgen/people/types';

/** Plan 12 section 8's tier names. */
export const TIER_NAMES: Record<LandmarkTier, string> = { 1: 'Legendary', 2: 'Famous', 3: 'Known', 4: 'Local', 5: 'Street level' };
export const TIER_HINTS: Record<LandmarkTier, string> = {
  1: 'World map: only the legends',
  2: 'Continent and below',
  3: 'Kingdom and below',
  4: 'Province and hex-crawl',
  5: 'City and town',
};

/** Settlements slider display: the 0..2 multiplier in words. */
export function settlementsDisplay(v: number): string {
  return v <= 0 ? 'None' : v < 0.35 ? 'Very sparse' : v < 0.75 ? 'Sparse' : v <= 1.25 ? 'Normal' : v <= 1.65 ? 'Dense' : 'Very dense';
}

/** Landmarks slider display: per 1M km² of land, or per 10% of the land on a map without km. */
export function landmarksDisplay(v: number, hasKm: boolean): string {
  if (v <= 0) return 'None';
  const n = Math.round(v);
  return hasKm ? `${n} per million km²` : `${n} per tenth of the land`;
}

/** Plan 12 S7: a 0..3 density multiplier (lairs, ruins) in words. */
export function densityDisplay(v: number): string {
  return v <= 0 ? 'None' : v < 0.6 ? 'Rare' : v < 1.4 ? 'Some' : v < 2.2 ? 'Many' : 'Swarming';
}

/** Plan 12 S7: the closed "Trade, faiths and monsters" line: "Trade · 3 religions · some lairs ·
 * some ruins · arms". */
export function societySummary(s: Pick<PeopleSettings, 'trade' | 'religions' | 'lairs' | 'ruins' | 'heraldry'>): string {
  const bits = [
    s.trade ? 'Trade' : 'No trade',
    s.religions > 0 ? `${s.religions} ${s.religions === 1 ? 'religion' : 'religions'}` : 'no religions',
    s.lairs > 0 ? `${densityDisplay(s.lairs).toLowerCase()} lairs` : 'no lairs',
    s.ruins > 0 ? `${densityDisplay(s.ruins).toLowerCase()} ruins` : 'no ruins',
  ];
  if (s.heraldry) bits.push('arms');
  return bits.join(' · ');
}

/** One "Only…" entry of the dialog: what it re-makes, and its undo label. */
export interface PeopleOnly {
  id: 'kingdoms' | 'settlements' | 'roads' | 'landmarks' | 'cultures' | 'labels' | 'trade' | 'religions' | 'lairs' | 'ruins';
  title: string;
  hint: string;
  parts: PeoplePart[];
  label: string;
}

export const PEOPLE_ONLY: readonly PeopleOnly[] = [
  { id: 'kingdoms', title: 'Kingdoms', hint: 'Borders, provinces and capitals - towns stay', parts: ['kingdoms'], label: 'Generate kingdoms' },
  { id: 'settlements', title: 'Settlements', hint: 'Towns, villages and strongholds', parts: ['settlements', 'strongholds'], label: 'Generate settlements' },
  { id: 'roads', title: 'Roads & sea lanes', hint: 'Between the towns you have', parts: ['roads', 'seaLanes'], label: 'Generate roads and sea lanes' },
  { id: 'landmarks', title: 'Landmarks', hint: 'Lairs, ruins, groves… by tier', parts: ['landmarks'], label: 'Generate landmarks' },
  { id: 'cultures', title: 'Cultures', hint: 'Languages and where they are spoken', parts: ['cultures'], label: 'Generate cultures' },
  { id: 'labels', title: 'Labels', hint: 'Names placed for you', parts: ['labels'], label: 'Place names' },
  // Plan 12 S7
  { id: 'trade', title: 'Trade routes', hint: 'Exports, imports and the routes between towns', parts: ['trade'], label: 'Generate trade routes' },
  { id: 'religions', title: 'Religions', hint: 'Faiths, holy sites and heresies', parts: ['religions'], label: 'Generate religions' },
  { id: 'lairs', title: 'Monster lairs', hint: 'Dragons and worse, with hunting ranges', parts: ['lairs'], label: 'Generate monster lairs' },
  { id: 'ruins', title: 'Ruins', hint: 'Towns that failed, and why', parts: ['ruins'], label: 'Generate ruins' },
];

/** What the dialog hands its caller to run. */
export interface PeopleRun {
  settings: Partial<PeopleSettings>;
  /** null = everything ("Settle the world"). */
  parts: PeoplePart[] | null;
  area: number[] | null;
  label?: string;
}

/** Why this map can't be settled, or null. */
export function peopleBlocker(editor: Editor): string | null {
  if (editor.doc.mode !== 'atlas') return 'Settlements and kingdoms are an atlas map feature.';
  const land = allLayers(editor.doc).find((l) => l.kind === 'land');
  if (!land || editor.rasterFor(land.id).tileCount === 0) return 'This map has no land to settle yet - paint or generate some land first.';
  return null;
}

/** Label thinning presets in SCREENS: a layer's labels show once the map is zoomed in so its canvas
 * is this many 1600-px screens wide (the people stage's own rule, `peopleLabelMinZoom`). */
export const ZOOM_PRESETS: ReadonlyArray<{ id: string; label: string; screens: number }> = [
  { id: 'far', label: 'Far', screens: 1 },
  { id: 'medium', label: 'Medium', screens: 2 },
  { id: 'close', label: 'Close', screens: 4 },
];
export const zoomForScreens = (screens: number, canvasWidth: number): number => Math.round(((screens * 1600) / Math.max(1, canvasWidth)) * 1000) / 1000;

/** Which preset a stored minZoom is: 'never' without one, else a preset id, else 'custom' (kept). */
export function minZoomPreset(minZoom: number | null, canvasWidth: number): string {
  if (minZoom === null) return 'never';
  for (const p of ZOOM_PRESETS) if (Math.abs(zoomForScreens(p.screens, canvasWidth) - minZoom) <= 0.0015) return p.id;
  return 'custom';
}
