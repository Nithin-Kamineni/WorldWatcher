/** The asset bank's label fonts (Phase 8, the user's call 2026-11-29): ~40 open-licence Google
 * Fonts picked for fantasy maps, fetched once by `Database/Maintainance/scripts/fetch_asset_bank.py`
 * and built into MSDF atlases by `build_label_fonts.py` like Wonderdraft's own 15.
 *
 * A static copy of `Database/Maintainance/asset_bank/manifest.json`'s font list (the fetch
 * script's `--self-test` checks the two agree), so family lookups stay synchronous and the same on
 * every machine. A family whose atlas isn't built on this PC still lays out (approximate metrics)
 * and simply doesn't draw, exactly like a Wonderdraft font that hasn't been extracted.
 *
 * Every font, Wonderdraft's included, has a style class; the Wonderdraft importer substitutes a
 * font it can't find with the closest one of the same class. Pure. */

export type FontStyleClass = 'serif' | 'sans' | 'script' | 'blackletter' | 'display' | 'handwritten';

export const FONT_STYLE_CLASSES: readonly FontStyleClass[] = ['serif', 'sans', 'script', 'blackletter', 'display', 'handwritten'];

export const FONT_STYLE_LABELS: Record<FontStyleClass, string> = {
  serif: 'Serif',
  sans: 'Sans',
  script: 'Script',
  blackletter: 'Blackletter',
  display: 'Display',
  handwritten: 'Handwritten',
};

export interface BankFont {
  family: string;
  styleClass: FontStyleClass;
}

/** In picker order inside "More fonts". Keep in step with fetch_asset_bank.py `FONTS`. */
export const BANK_FONTS: readonly BankFont[] = [
  { family: 'Cinzel', styleClass: 'serif' },
  { family: 'Cormorant Garamond', styleClass: 'serif' },
  { family: 'EB Garamond', styleClass: 'serif' },
  { family: 'Crimson Pro', styleClass: 'serif' },
  { family: 'Libre Baskerville', styleClass: 'serif' },
  { family: 'Spectral', styleClass: 'serif' },
  { family: 'Alegreya', styleClass: 'serif' },
  { family: 'Vollkorn', styleClass: 'serif' },
  { family: 'Marcellus', styleClass: 'serif' },
  { family: 'Cardo', styleClass: 'serif' },
  { family: 'Sorts Mill Goudy', styleClass: 'serif' },
  { family: 'IM Fell English SC', styleClass: 'serif' },
  { family: 'IM Fell Great Primer', styleClass: 'serif' },
  { family: 'MedievalSharp', styleClass: 'display' },
  { family: 'Almendra', styleClass: 'display' },
  { family: 'Almendra Display', styleClass: 'display' },
  { family: 'Eagle Lake', styleClass: 'display' },
  { family: 'Fondamento', styleClass: 'display' },
  { family: 'Macondo', styleClass: 'display' },
  { family: 'Berkshire Swash', styleClass: 'display' },
  { family: 'Germania One', styleClass: 'display' },
  { family: 'Rye', styleClass: 'display' },
  { family: 'UnifrakturMaguntia', styleClass: 'blackletter' },
  { family: 'UnifrakturCook', styleClass: 'blackletter' },
  { family: 'New Rocker', styleClass: 'blackletter' },
  { family: 'Grenze Gotisch', styleClass: 'blackletter' },
  { family: 'Pirata One', styleClass: 'blackletter' },
  { family: 'Tangerine', styleClass: 'script' },
  { family: 'Great Vibes', styleClass: 'script' },
  { family: 'Dancing Script', styleClass: 'script' },
  { family: 'Parisienne', styleClass: 'script' },
  { family: 'Mr De Haviland', styleClass: 'script' },
  { family: 'Pinyon Script', styleClass: 'script' },
  { family: 'Kaushan Script', styleClass: 'handwritten' },
  { family: 'Caveat', styleClass: 'handwritten' },
  { family: 'Homemade Apple', styleClass: 'handwritten' },
  { family: 'Amatic SC', styleClass: 'handwritten' },
  { family: 'Josefin Sans', styleClass: 'sans' },
  { family: 'Raleway', styleClass: 'sans' },
  { family: 'Lato', styleClass: 'sans' },
  { family: 'Philosopher', styleClass: 'sans' },
];

/** Style class of each Wonderdraft font (build_label_fonts.py `WD_STYLE_CLASSES` mirrors this). */
export const WD_FONT_STYLES: Readonly<Record<string, FontStyleClass>> = {
  'IM Fell DW Pica': 'serif',
  'IM Fell English Italic': 'serif',
  Aladin: 'display',
  'Barlow Condensed': 'sans',
  Bilbo: 'handwritten',
  'Cinzel Decorative': 'display',
  'East Sea Dokdo': 'handwritten',
  'Fredericka the Great': 'display',
  'Gentium Book Basic': 'serif',
  Katibeh: 'display',
  Lancelot: 'display',
  'Marko One': 'serif',
  Merriweather: 'serif',
  Metamorphous: 'display',
  'Uncial Antiqua': 'display',
};
