/** The colour painter's palettes (user decision 2026-11-28: palette defaults FOLLOW WONDERDRAFT).
 *
 * The swatches are the active theme's own `ground_colors` / `water_colors` (already extracted
 * into editor/core/theme/builtins.ts as `groundColours` / `waterColours`), so switching theme
 * switches palette, as in Wonderdraft. The water palette is offered for water-target layers, the
 * ground palette otherwise. Recent colours (the last RECENT_MAX picked, painted or filled with)
 * are remembered per browser profile. Battlemaps have no Wonderdraft theme: a neutral earth set.
 *
 * Pure apart from the try/catch'd localStorage. */
import type { MapProjectDoc } from '../document/types';
import { effectiveThemeId, getTheme } from '../theme';
import { floatsToHex, parseHex, toHex } from './colourBlend';

export interface ColourPalette {
  themeName: string;
  ground: string[];
  water: string[];
}

/** Floor / battlemap colours (no Wonderdraft theme covers them). */
const NEUTRAL_GROUND = ['#8a7f6e', '#6f8a52', '#a39064', '#5f5a4f', '#b8ab92', '#7d6a55'];
const NEUTRAL_WATER = ['#5d8fa0', '#3f6f80', '#8fb9c4', '#2f4f5c'];

export function themePalette(doc: Pick<MapProjectDoc, 'themeId' | 'mode'> & { themeExtras?: MapProjectDoc['themeExtras'] }): ColourPalette {
  const theme = getTheme(effectiveThemeId(doc.themeId, doc.mode));
  // Phase 9: palettes a theme apply put on this map win (theme/themeExtras.ts).
  const own = doc.themeExtras?.palettes;
  if (own && (own.ground.length || own.water.length)) {
    const fallback = theme ? { ground: theme.groundColours.map(floatsToHex), water: theme.waterColours.map(floatsToHex) } : { ground: NEUTRAL_GROUND, water: NEUTRAL_WATER };
    return { themeName: theme?.name ?? 'Neutral', ground: own.ground.length ? own.ground : fallback.ground, water: own.water.length ? own.water : fallback.water };
  }
  if (!theme) return { themeName: 'Neutral', ground: NEUTRAL_GROUND, water: NEUTRAL_WATER };
  return { themeName: theme.name, ground: theme.groundColours.map(floatsToHex), water: theme.waterColours.map(floatsToHex) };
}

// ------------------------------------------------------------------------------ recent colours

export const RECENT_MAX = 10;
const RECENT_KEY = 'worldwatcher-colour-recent';
let recent: string[] | null = null;
const listeners = new Set<() => void>();

function load(): string[] {
  if (recent) return recent;
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(RECENT_KEY) : null;
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    recent = Array.isArray(parsed) ? parsed.map((c) => parseHex(c)).filter((n): n is number => n !== null).map(toHex).slice(0, RECENT_MAX) : [];
  } catch {
    recent = [];
  }
  return recent;
}

export function recentColours(): readonly string[] {
  return load();
}

/** Put a colour at the front of the recent list (deduplicated). */
export function pushRecentColour(colour: number | string): void {
  const n = typeof colour === 'number' ? colour : parseHex(colour);
  if (n === null) return;
  const hex = toHex(n);
  const list = load();
  if (list[0] === hex) return;
  recent = [hex, ...list.filter((c) => c !== hex)].slice(0, RECENT_MAX);
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(RECENT_KEY, JSON.stringify(recent));
  } catch {
    /* private window / blocked storage: the list lives for this page only */
  }
  for (const l of listeners) l();
}

export function subscribeRecent(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Tests. */
export function resetRecentColours(): void {
  recent = [];
}
