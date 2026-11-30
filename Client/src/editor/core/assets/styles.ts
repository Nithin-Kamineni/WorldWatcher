/** Art styles (Plan/09 §5.1, ART1): every stamp has a `style` (`editor_assets.raw_data.style`,
 * mirrored as the tag `style:<id>` so search and tag facets see it), and every map has an art
 * style - `doc.artStyle`, or its mode's house style when that is omitted. The asset browser shows
 * the map's styles first (style match ranks before source, priority.ts) and filters to them by
 * default, with "All styles" one click away.
 *
 * Pure; `styles.test.ts`. */
import type { MapMode } from '../document/types';
import type { EditorAssetInfo } from './types';

export interface ArtStyle {
  id: string;
  label: string;
  /** Which mode the style belongs to ('both' for icons). */
  mode: MapMode | 'both';
  /** Chip order inside its mode. */
  order: number;
  /** Part of the mode's house style (the default when a map has no `artStyle`). */
  house?: boolean;
}

export const ART_STYLES: readonly ArtStyle[] = [
  // Battlemap: "Painted" = Forgotten Adventures + the painted generators.
  { id: 'fa-painted', label: 'Painted (Forgotten Adventures)', mode: 'battlemap', order: 0, house: true },
  { id: 'generated-painted', label: 'Painted (generated)', mode: 'battlemap', order: 1, house: true },
  { id: 'kenney-ink', label: 'Scribble ink (Kenney)', mode: 'battlemap', order: 2 },
  // Atlas: "Ink" = K.M. Alexander + public-domain engraving + Wonderdraft inked + ink generators.
  { id: 'kma-ink', label: 'Ink (K.M. Alexander)', mode: 'atlas', order: 0, house: true },
  { id: 'pd-engraving', label: 'Engraving (Sanson 1688)', mode: 'atlas', order: 1, house: true },
  { id: 'wd-inked', label: 'Inked (Wonderdraft)', mode: 'atlas', order: 2, house: true },
  { id: 'generated-ink', label: 'Ink (generated)', mode: 'atlas', order: 3, house: true },
  { id: 'kma-ink-east', label: 'East Asian ink (KMA)', mode: 'atlas', order: 10 },
  { id: 'kma-sketch', label: 'Sketch (KMA)', mode: 'atlas', order: 11 },
  { id: 'wd-playful', label: 'Playful', mode: 'atlas', order: 12 },
  { id: 'wd-colour', label: 'Colour', mode: 'atlas', order: 13 },
  { id: 'wd-paper', label: 'Paper', mode: 'atlas', order: 14 },
  { id: 'wd-penciled', label: 'Penciled', mode: 'atlas', order: 15 },
  { id: 'wd-brushed', label: 'Brushed', mode: 'atlas', order: 16 },
  { id: 'wd-toon', label: 'Toon', mode: 'atlas', order: 17 },
  { id: 'wd-hatch', label: 'Hatch', mode: 'atlas', order: 18 },
  { id: 'tang', label: 'Tang dynasty', mode: 'atlas', order: 19 },
  { id: 'arabia', label: 'Arabia', mode: 'atlas', order: 20 },
  { id: 'gothic', label: 'Gothic horror', mode: 'atlas', order: 21 },
  // Flat game-icons: last unless picked.
  { id: 'icon', label: 'Icons (game-icons.net)', mode: 'both', order: 99 },
];

const BY_ID = new Map(ART_STYLES.map((s) => [s.id, s]));

export function artStyle(id: string): ArtStyle | undefined {
  return BY_ID.get(id);
}

/** A style's chip label; unknown ids (a pack's own style, 'custom') read as themselves. */
export function artStyleLabel(id: string): string {
  return BY_ID.get(id)?.label ?? id.replace(/[-_]+/g, ' ');
}

/** The mode's house style ids, in chip order. */
export function houseStyles(mode: MapMode): string[] {
  return ART_STYLES.filter((s) => s.house && s.mode === mode)
    .sort((a, b) => a.order - b.order)
    .map((s) => s.id);
}

/** A map's art style: its own `artStyle` when set (and not empty), else the mode's house style. */
export function mapArtStyles(doc: { mode: MapMode; artStyle?: readonly string[] | null }): string[] {
  const own = (doc.artStyle ?? []).filter((s) => typeof s === 'string' && s);
  return own.length ? [...new Set(own)] : houseStyles(doc.mode);
}

/** The chip row for a mode: the mode's styles (and 'both') in order, then any other ids that the
 * catalogue reports (facets), alphabetically, with icons last. */
export function styleChipOrder(mode: MapMode, present: readonly string[] = []): string[] {
  const known = ART_STYLES.filter((s) => s.mode === mode || s.mode === 'both').sort((a, b) => a.order - b.order);
  const ids = known.map((s) => s.id).filter((id) => id !== 'icon');
  const extra = present.filter((id) => !ids.includes(id) && id !== 'icon' && (artStyle(id)?.mode ?? mode) === mode).sort();
  const other = present.filter((id) => !ids.includes(id) && !extra.includes(id) && id !== 'icon').sort();
  return [...ids, ...extra, ...other, 'icon'];
}

/** A stamp's style id: `style`, else its `style:<id>` tag. */
export function assetStyle(a: Pick<EditorAssetInfo, 'style' | 'tags'>): string | null {
  if (a.style) return a.style;
  const t = a.tags.find((x) => x.startsWith('style:'));
  return t ? t.slice(6) : null;
}

/** 0 when the stamp's style is one of `preferred` - or it has none (your uploads) - else 1
 * (rank key, priority.ts; the server ranks the same way). */
export function styleRank(a: Pick<EditorAssetInfo, 'style' | 'tags'>, preferred: readonly string[] | undefined): number {
  if (!preferred?.length) return 0;
  const s = assetStyle(a);
  return !s || preferred.includes(s) ? 0 : 1;
}
