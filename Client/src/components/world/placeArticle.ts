import type { Article, ArticleCategory } from '../../types/article';

export type PlaceType = 'country' | 'settlement' | 'building' | 'dungeon';

export const PLACE_TYPE_LABEL: Record<PlaceType, string> = {
  country: 'Country',
  settlement: 'Settlement',
  building: 'Building',
  dungeon: 'Dungeon',
};

const SLOT_LABELS: Record<string, string> = {
  name: 'Name', government: 'Government', culture: 'Culture', territories: 'Territory & climate', militaryStrength: 'Military strength',
  ruler: 'Ruler', capital: 'Capital', population: 'Population', currency: 'Currency', currentConflict: 'Current conflict', settlementType: 'Settlement size',
  definingTrait: 'Defining trait', economicSources: 'Economic source', overallTone: 'Overall tone', rulerOwner: 'Ruler / owner', claimToFame: 'Claim to fame',
  currentCalamity: 'Current calamity', rumorsAndHooks: 'Rumor or hook', buildingType: 'Building type', condition: 'Condition', atmosphere: 'Atmosphere', scale: 'Scale',
  floors: 'Number of floors', owner: 'Owner', purpose: 'Purpose', notableFeatures: 'Notable feature', secret: 'Secret', origin: 'Origin', dungeonEnvironment: 'Environment',
  danger: 'Danger', dungeonTheme: 'Theme', statesOfRuin: 'State of ruin', inhabitants: 'Inhabitants', treasure: 'Treasure', hook: 'Adventure hook',
};

export function placeSlotLabel(slot: string) {
  return SLOT_LABELS[slot] ?? slot.replace(/([A-Z])/g, ' $1').replace(/^./, (letter) => letter.toUpperCase());
}

/** A one-click starting point for the place builder's quick roll. A preset is a place type
 * plus values pinned instead of rolled - the Tavern is a Building whose type is already
 * "Tavern" - so it reuses that type's seeded generator rather than needing tables of its own. */
export interface PlacePreset {
  id: string;
  label: string;
  placeType: PlaceType;
  /** Output slot -> value used instead of rolling that slot. */
  fixed?: Record<string, string>;
  /** Extra article tags, beside the place type. */
  tags?: string[];
}

export const PLACE_PRESETS: PlacePreset[] = [
  { id: 'settlement', label: 'Settlement', placeType: 'settlement' },
  { id: 'tavern', label: 'Tavern', placeType: 'building', fixed: { buildingType: 'Tavern', purpose: 'Food, drink and a bed for the night' }, tags: ['tavern'] },
  { id: 'building', label: 'Building', placeType: 'building' },
  { id: 'dungeon', label: 'Dungeon', placeType: 'dungeon' },
  { id: 'country', label: 'Country', placeType: 'country' },
];

export function getPlacePreset(id: string): PlacePreset {
  return PLACE_PRESETS.find((preset) => preset.id === id) ?? PLACE_PRESETS[0];
}

interface BuildPlaceArticleInput {
  worldId: string;
  placeType: PlaceType;
  /** Rolled (or typed) value per output slot, `name` included. */
  results: Record<string, string>;
  /** Slot order for the generated overview. */
  slotOrder: string[];
  /** Values the DM typed that are never generated (country, city, ...). */
  manual?: Record<string, string>;
  tags?: string[];
  now?: number;
  id?: string;
}

/** The structured world article a rolled place becomes - fields in `fieldValues`, an overview
 * in the body. Shared by the step-by-step Place Builder and the one-screen quick roll. */
export function buildPlaceArticle({ worldId, placeType, results, slotOrder, manual = {}, tags = [], now = Date.now(), id = crypto.randomUUID() }: BuildPlaceArticleInput): Article {
  const fields: Record<string, string> = {};
  Object.entries(results).forEach(([key, value]) => { if (key !== 'name' && value.trim()) fields[key] = value.trim(); });
  if (placeType === 'building') fields.locationUnder = manual.city ?? '';
  if (placeType === 'settlement') fields.locationUnder = manual.country ?? '';
  if (placeType === 'dungeon') fields.locationUnder = manual.nearSettlement || manual.country || '';
  Object.entries(manual).forEach(([key, value]) => { if (value.trim()) fields[key] = value.trim(); });
  const summary = slotOrder
    .filter((slot) => slot !== 'name' && results[slot]?.trim())
    .map((slot) => `<p><strong>${placeSlotLabel(slot)}:</strong> ${results[slot].trim()}</p>`)
    .join('');
  return {
    id, worldId, folderId: null, category: placeType as ArticleCategory,
    name: results.name?.trim() || `Unnamed ${PLACE_TYPE_LABEL[placeType]}`,
    coverImageSrc: '', tags: Array.from(new Set([placeType, ...tags])), visibility: 'gm',
    fieldValues: fields, body: `<h2>Generated overview</h2>${summary}`, docType: 'text', canvas: null, linkedEntityType: null, linkedEntityId: null,
    createdAt: now, updatedAt: now,
  };
}
