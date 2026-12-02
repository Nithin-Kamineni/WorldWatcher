/** Plan 12 S12: the words the city controls show - each group's closed line, the tier names, and
 * the site a From-context child suggests. Pure; shared by CityFields, CityDialog and the New map
 * screen so the three say the same thing. */
import type { Editor } from '../../../editor/core/Editor';
import { readSiteContext, type SiteContext } from '../../../editor/core/atlas/siteContext';
import { randomSeed } from '../../../editor/core/procgen/landmass';
import { cityRecordOf } from '../../../editor/core/worldgen/applyCity';
import { CITY_DEFAULTS, DEFENCE_LABELS, DISTRICT_LABELS, LANDMARK_AMOUNT_WORDS, LAYOUT_LABELS, SITE_LABELS, SIZE_LABELS, densityLabel, normalizeCitySettings } from '../../../editor/core/worldgen/city/settings';
import { OPTIONAL_DISTRICTS, type CitySettings, type CitySite } from '../../../editor/core/worldgen/city/types';

export type CityValues = Omit<CitySettings, 'seed'>;

/** The five groups, in the order they show. */
export const CITY_GROUPS = ['settlement', 'defences', 'layout', 'districts', 'poi'] as const;
export type CityGroupId = (typeof CITY_GROUPS)[number];

export const CITY_GROUP_TITLES: Record<CityGroupId, string> = {
  settlement: 'Settlement',
  defences: 'Defences',
  layout: 'Layout',
  districts: 'Districts',
  poi: 'Points of interest',
};

/** The most important point of interest's tier, in words. */
export const TOP_TIER_WORDS: Record<3 | 4 | 5, string> = {
  3: 'Known across the kingdom',
  4: 'Known across the province',
  5: 'Street level',
};

/** Sites with water in or beside them (docks need one). */
export const siteHasWater = (site: CitySite): boolean => site === 'river' || site === 'coast' || site === 'lake';

const shortLayout = (v: CityValues['layout']) => LAYOUT_LABELS[v].replace(/ \(.*\)$/, '');

export function gatesText(gates: number): string {
  return gates <= 0 ? 'Auto (one per road)' : `${gates} ${gates === 1 ? 'gate' : 'gates'}`;
}

/** A group's line while it is closed. */
export function cityGroupSummary(id: CityGroupId, v: CityValues): string {
  switch (id) {
    case 'settlement':
      return [SIZE_LABELS[v.size], SITE_LABELS[v.site], v.name.trim()].filter(Boolean).join(' · ');
    case 'defences':
      return v.defences === 'none' ? 'None' : `${DEFENCE_LABELS[v.defences]} · ${v.gates <= 0 ? 'auto gates' : gatesText(v.gates).toLowerCase()}`;
    case 'layout':
      return `${shortLayout(v.layout)} · ${densityLabel(v.density).toLowerCase()}`;
    case 'districts': {
      const on = OPTIONAL_DISTRICTS.filter((k) => v.districts.includes(k));
      return on.length ? on.map((k) => DISTRICT_LABELS[k].replace(' the walls', '')).join(' · ') : 'Market and homes only';
    }
    case 'poi':
      return v.landmarks <= 0 ? `None${v.labels ? ' · names' : ''}` : `${LANDMARK_AMOUNT_WORDS[v.landmarks] ?? 'Some'} · tier ${v.topTier}${v.labels ? ' · names' : ' · no names'}`;
  }
}

/** The site a From-context child's spot suggests (coast, then river, then three or more roads), or
 * null when it says nothing special. */
export function siteFromContext(ctx: SiteContext | null): CitySite | null {
  if (!ctx) return null;
  if (ctx.coast.present) return 'coast';
  if (ctx.river.present) return 'river';
  if (ctx.roads.length >= 3) return 'crossroads';
  return null;
}

/** What the City dialog opens on: the map's last run, else the defaults (with the site a
 * From-context child's spot suggests) and a new seed. */
export function initialCitySettings(editor: Editor): CitySettings {
  const record = cityRecordOf(editor);
  if (record) return normalizeCitySettings(record.settings);
  const site = siteFromContext(readSiteContext(editor.doc.parent?.context));
  return normalizeCitySettings({ ...CITY_DEFAULTS, ...(site ? { site } : {}), seed: randomSeed() & 0x7fffffff });
}
