/** Label presets per theme (Phase 6, Plan/03 §8: "Label presets ... saved in themes").
 *
 * The atlas presets are each Wonderdraft theme's own `label_presets` (converted from
 * `<name>.wonderdraft_theme`, values only), topped up so every theme offers the same core set:
 * Country, Region, City, Town, Water and Terrain - a missing one is derived from the theme's
 * nearest preset, so it matches the theme's fonts and colours. Battlemaps get Room / Area / Note.
 * A map's own presets (`doc.labelPresets`) come first and override by id.
 *
 * Sizes are WD px at a 1920-wide map (document/labels.ts `presetSizePx` scales them). Pure;
 * `labels.test.ts`. */
import type { LabelPreset } from '../document/labels';
import { canonicalFamily } from '../labels/fonts';

/** The WD presets per theme id (theme/builtins.ts ids). */
export const WD_LABEL_PRESETS: Record<string, readonly LabelPreset[]> = {
  'adventure': [
    { id: 'town', name: 'Town', font: 'IM FELL DW Pica', size: 28, colour: '#3e351f', outline: { width: 3, colour: '#d6caab', opacity: 0.635 }, nameKind: 'settlement' },
    { id: 'city', name: 'City', font: 'IM FELL DW Pica', size: 36, colour: '#562c24', outline: { width: 3, colour: '#d6caab', opacity: 0.635 }, nameKind: 'settlement' },
    { id: 'water', name: 'Water', font: 'IM FELL DW Pica', size: 56, colour: '#3e351f', outline: { width: 4, colour: '#afddcf', opacity: 0.505 }, nameKind: 'water' },
    { id: 'region', name: 'Region', font: 'IM FELL DW Pica', size: 36, colour: '#f1e6c9', outline: { width: 2, colour: '#362e21' }, nameKind: 'region' },
  ],
  'black-white': [
    { id: 'city', name: 'City', font: 'Aladin', size: 32, colour: '#000000', outline: { width: 2, colour: '#ffffff', opacity: 0.498 }, nameKind: 'settlement' },
    { id: 'town', name: 'Town', font: 'Aladin', size: 24, colour: '#000000', outline: { width: 2, colour: '#ffffff', opacity: 0.498 }, nameKind: 'settlement' },
    { id: 'water', name: 'Water', font: 'Fredericka the Great', size: 64, colour: '#000000', nameKind: 'water' },
  ],
  'eastward': [
    { id: 'city', name: 'City', font: 'East Sea Dokdo', size: 48, colour: '#000000', outline: { width: 2, colour: '#e5daa8' }, nameKind: 'settlement' },
    { id: 'town', name: 'Town', font: 'East Sea Dokdo', size: 32, colour: '#000000', outline: { width: 2, colour: '#e5daa8', opacity: 0.76 }, nameKind: 'settlement' },
    { id: 'water', name: 'Water', font: 'East Sea Dokdo', size: 72, colour: '#d8b93e', opacity: 0.534, outline: { width: 1, colour: '#000000' }, nameKind: 'water' },
  ],
  'feudal': [
    { id: 'city', name: 'City', font: 'Merriweather', size: 32, colour: '#4d2307', nameKind: 'settlement' },
    { id: 'town', name: 'Town', font: 'Merriweather', size: 22, colour: '#4d2307', nameKind: 'settlement' },
    { id: 'water', name: 'Water', font: 'Merriweather', size: 64, colour: '#ebd07d', opacity: 0.451, outline: { width: 2, colour: '#1c1c1c', opacity: 0.498 }, nameKind: 'water' },
    { id: 'terrain', name: 'Terrain', font: 'Gentium Book Basic', size: 40, colour: '#2e2104', outline: { width: 2, colour: '#b5a67d', opacity: 0.498 }, nameKind: 'terrain' },
  ],
  'imagination': [
    { id: 'city', name: 'City', font: 'IM FELL DW Pica', size: 40, colour: '#364766', outline: { width: 4, colour: '#dacb98', opacity: 0.707 }, nameKind: 'settlement' },
    { id: 'town', name: 'Town', font: 'IM FELL DW Pica', size: 24, colour: '#364766', outline: { width: 3, colour: '#dacb98', opacity: 0.707 }, nameKind: 'settlement' },
    { id: 'water', name: 'Water', font: 'IM FELL DW Pica', size: 48, colour: '#2d5556', nameKind: 'water' },
    { id: 'terrain', name: 'Terrain', font: 'IM FELL DW Pica', size: 50, colour: '#24231e', outline: { width: 5, colour: '#b9b297' }, nameKind: 'terrain' },
  ],
  'paper': [
    { id: 'city', name: 'City', font: 'Lancelot', size: 28, colour: '#5e2105', outline: { width: 3, colour: '#e1cfa0', opacity: 0.635 }, nameKind: 'settlement' },
    { id: 'town', name: 'Town', font: 'Lancelot', size: 24, colour: '#5e2105', outline: { width: 3, colour: '#e1cfa0', opacity: 0.635 }, nameKind: 'settlement' },
    { id: 'water', name: 'Water', font: 'Metamorphous', size: 48, colour: '#3d2e15', opacity: 0.82, outline: { width: 4, colour: '#ccbe9a', opacity: 0.435 }, nameKind: 'water' },
  ],
  'pastel': [
    { id: 'city', name: 'City', font: 'IM FELL English Italic', size: 28, colour: '#2e0007', outline: { width: 2, colour: '#ffffff', opacity: 0.288 }, nameKind: 'settlement' },
    { id: 'town', name: 'Town', font: 'IM FELL English Italic', size: 20, colour: '#2e0007', outline: { width: 2, colour: '#ffffff', opacity: 0.288 }, nameKind: 'settlement' },
    { id: 'water', name: 'Water', font: 'IM FELL English Italic', size: 64, colour: '#89b7bd', opacity: 0.543, outline: { width: 2, colour: '#000000', opacity: 0.288 }, nameKind: 'water' },
    { id: 'terrain', name: 'Terrain', font: 'IM FELL English Italic', size: 40, colour: '#38360a', outline: { width: 3, colour: '#dccdae', opacity: 0.429 }, nameKind: 'terrain' },
  ],
  'terra': [
    { id: 'water', name: 'Water', font: 'Barlow Condensed', size: 64, colour: '#77addc', outline: { width: 2, colour: '#000000' }, nameKind: 'water' },
    { id: 'terrain', name: 'Terrain', font: 'Barlow Condensed', size: 48, colour: '#ffffff', outline: { width: 1, colour: '#000000' }, nameKind: 'terrain' },
    { id: 'interest', name: 'Interest', font: 'Barlow Condensed', size: 36, colour: '#ffffff', outline: { width: 1, colour: '#000000' }, nameKind: 'building' },
    { id: 'overland', name: 'Overland', font: 'Barlow Condensed', size: 54, colour: '#ccbe71', outline: { width: 1, colour: '#000000' }, nameKind: 'country' },
  ],
  'worn': [
    { id: 'city', name: 'City', font: 'Gentium Book Basic Bold', size: 32, colour: '#d42800', outline: { width: 2, colour: '#000000' }, nameKind: 'settlement' },
    { id: 'town', name: 'Town', font: 'Gentium Book Basic Bold', size: 24, colour: '#d42800', outline: { width: 2, colour: '#000000' }, nameKind: 'settlement' },
    { id: 'water', name: 'Water', font: 'Metamorphous', size: 48, colour: '#7eaba2', outline: { width: 3, colour: '#0c242d', opacity: 0.47 }, nameKind: 'water' },
  ],
};

export const BATTLEMAP_LABEL_PRESETS: readonly LabelPreset[] = [
  { id: 'room', name: 'Room', font: 'Cinzel Decorative', size: 14, colour: '#2b2118', outline: { width: 2, colour: '#f2e8d0', opacity: 0.8 }, nameKind: 'building' },
  { id: 'area', name: 'Area', font: 'IM Fell DW Pica', size: 22, colour: '#2b2118', outline: { width: 2, colour: '#f2e8d0', opacity: 0.8 }, letterSpacing: 0.1, nameKind: 'dungeon' },
  { id: 'note', name: 'Note', font: 'IM Fell English Italic', size: 10, colour: '#3b2a1a', outline: { width: 1.5, colour: '#f2e8d0', opacity: 0.7 } },
];

const CORE = ['country', 'region', 'city', 'town', 'water', 'terrain'] as const;
type CoreId = (typeof CORE)[number];

/** How a missing core preset is derived: from which existing one, scaled, spaced. */
const DERIVE: Record<CoreId, { from: string[]; scale: number; name: string; letterSpacing?: number; nameKind: LabelPreset['nameKind'] }> = {
  country: { from: ['overland', 'region', 'city'], scale: 1.6, name: 'Country', letterSpacing: 0.25, nameKind: 'country' },
  region: { from: ['city', 'terrain'], scale: 1.1, name: 'Region', letterSpacing: 0.15, nameKind: 'region' },
  city: { from: ['town', 'interest'], scale: 1.3, name: 'City', nameKind: 'settlement' },
  town: { from: ['city', 'interest'], scale: 0.75, name: 'Town', nameKind: 'settlement' },
  water: { from: ['region', 'city'], scale: 1.5, name: 'Water', letterSpacing: 0.2, nameKind: 'water' },
  terrain: { from: ['town', 'city'], scale: 1.4, name: 'Terrain', letterSpacing: 0.1, nameKind: 'terrain' },
};

const cache = new Map<string, LabelPreset[]>();

/** The theme's presets: the core set first (its own WD preset, or one derived from the theme's
 * nearest), then any other WD presets it has. Fonts map onto the extracted families. Unknown
 * theme ids fall back to Adventure's. */
export function themeLabelPresets(themeId: string): LabelPreset[] {
  const hit = cache.get(themeId);
  if (hit) return hit;
  const wd = (WD_LABEL_PRESETS[themeId] ?? WD_LABEL_PRESETS.adventure).map((p) => ({ ...p, font: canonicalFamily(p.font) }));
  const byId = new Map(wd.map((p) => [p.id, p]));
  const out: LabelPreset[] = [];
  for (const id of CORE) {
    const own = byId.get(id);
    if (own) {
      out.push(own);
      continue;
    }
    const d = DERIVE[id];
    const src = d.from.map((f) => byId.get(f)).find((p): p is LabelPreset => !!p) ?? wd[0];
    const p: LabelPreset = { ...src, id, name: d.name, size: Math.round(src.size * d.scale), nameKind: d.nameKind };
    if (d.letterSpacing) p.letterSpacing = d.letterSpacing;
    out.push(p);
  }
  for (const p of wd) if (!(CORE as readonly string[]).includes(p.id)) out.push(p);
  cache.set(themeId, out);
  return out;
}

/** Every preset a map offers: its own first (overriding by id), then the theme's / battlemap's. */
export function mapLabelPresets(doc: { mode: 'atlas' | 'battlemap'; themeId: string; labelPresets?: readonly LabelPreset[] }): LabelPreset[] {
  const base = doc.mode === 'battlemap' ? [...BATTLEMAP_LABEL_PRESETS] : themeLabelPresets(doc.themeId);
  const own = doc.labelPresets ?? [];
  if (!own.length) return base;
  const ids = new Set(own.map((p) => p.id));
  return [...own, ...base.filter((p) => !ids.has(p.id))];
}

export function findLabelPreset(doc: Parameters<typeof mapLabelPresets>[0], id: string | undefined): LabelPreset | undefined {
  if (!id) return undefined;
  return mapLabelPresets(doc).find((p) => p.id === id);
}
