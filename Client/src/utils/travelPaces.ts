/** Plan 12 S10 (F1, R12): the travel paces, shared by the travel planner (`utils/travel.ts`), the
 * Atlas page and the editor's scale bar "in days". Pure data.
 *
 * 5e (PHB "Travel Pace"): slow 18 mi/day, normal 24, fast 30 over an 8-hour day. Mounted: a
 * riding horse at a normal walk, pushed a little (PHB: mounts can gallop for an hour; the usual
 * table reading is ~30 mi/day sustained). Boat: a sailing ship at 2 mph, sailing 24 h with a crew
 * (DMG "Vehicles": 48 mi/day). Airship: 8 mph x 24 h (DMG airship). */
import type { TravelPace } from '../types/tableTop';

export interface PaceInfo {
  id: TravelPace;
  label: string;
  /** On open, flat ground, per day. */
  kmPerDay: number;
  /** Where it can go: 'land' paces stop at the sea, 'water' needs sea / navigable water, 'air'
   * ignores terrain. */
  medium: 'land' | 'water' | 'air';
  /** Shown under the pace switch. */
  note: string;
}

const MI = 1.609344;

export const TRAVEL_PACES: readonly PaceInfo[] = [
  { id: 'slow', label: 'Slow', kmPerDay: 18 * MI, medium: 'land', note: '18 mi a day, can use Stealth' },
  { id: 'normal', label: 'Normal', kmPerDay: 24 * MI, medium: 'land', note: '24 mi a day' },
  { id: 'fast', label: 'Fast', kmPerDay: 30 * MI, medium: 'land', note: '30 mi a day, -5 to passive Perception' },
  { id: 'mounted', label: 'Mounted', kmPerDay: 30 * MI, medium: 'land', note: '30 mi a day on horseback' },
  { id: 'boat', label: 'Boat', kmPerDay: 48 * MI, medium: 'water', note: '48 mi a day under sail' },
  { id: 'airship', label: 'Airship', kmPerDay: 192 * MI, medium: 'air', note: '192 mi a day, terrain ignored' },
];

export const DEFAULT_PACE: TravelPace = 'normal';

export function paceInfo(id: string | null | undefined): PaceInfo {
  return TRAVEL_PACES.find((p) => p.id === id) ?? TRAVEL_PACES[1];
}

export function isTravelPace(v: unknown): v is TravelPace {
  return typeof v === 'string' && TRAVEL_PACES.some((p) => p.id === v);
}
