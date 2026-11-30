/** Editor and Atlas surface tokens (Plan/11 UI0, decision D4 a).
 *
 * There are NO new hues here. Every value below was already in the code, hard-coded in the
 * component that drew it - the editor's chrome colours came from `background.paper`, the Atlas
 * desk and parchment were literals in AtlasViewer / AtlasPage, and the display serif was a
 * `const` exported from a component file. Collecting them means one answer to "what colour is
 * the chrome", and it is what lets the editor's canvas surround and the Atlas page's desk be
 * the same surface instead of two apps bolted together.
 *
 * They go on the MUI palette (augmented below) so `sx={{ bgcolor: 'editor.chrome' }}` works
 * anywhere, exactly like `background.paper` did. Sizes are NOT here - those are theme/layout.ts.
 */
import type { PaletteMode } from '@mui/material/styles';

/** The display serif: map names, pin cards, the Atlas page's headings. Named rather than put
 * through `theme.typography` because MUI's `Variant` union is closed, so a `display` variant
 * could never be used as `<Typography variant="display">` anyway - this is a font stack, and
 * it is read as `fontFamily: DISPLAY_FONT` or `theme.palette.atlas.displayFont`. */
export const DISPLAY_FONT = '"Palatino Linotype", "Book Antiqua", Palatino, Georgia, serif';

export interface EditorPaletteTokens {
  /** Top bar, rail, inspector, status bar: a step off the canvas, so the map reads as the
   * brightest (light) or darkest (dark) thing on screen. */
  chrome: string;
  /** The hairline between chrome and canvas. */
  chromeBorder: string;
  /** Floating chrome over the map: the view cluster, the first-run card, globe options. */
  glass: string;
  glassBorder: string;
  /** Ready-made `backdropFilter` value for the glass surfaces. */
  glassBlur: string;
  /** Shadow under floating chrome. */
  glassShadow: string;
}

export interface AtlasPaletteTokens {
  /** The table the map lies on - the Atlas viewer's surround AND the editor's canvas surround. */
  desk: string;
  /** The lighter centre of the desk's radial glow. */
  deskGlow: string;
  /** The outer edge of that glow (light mode only has one; dark reuses `desk`). */
  deskEdge: string;
  /** Placeholder tiles: a map card with no render yet, the empty-atlas panel. */
  parchment: string;
  displayFont: string;
}

const LIGHT_EDITOR: EditorPaletteTokens = {
  chrome: '#fbf8f2',
  chromeBorder: 'rgba(60,58,74,0.14)',
  glass: 'rgba(251,248,242,0.86)',
  glassBorder: 'rgba(60,58,74,0.18)',
  glassBlur: 'blur(8px)',
  glassShadow: '0 6px 24px rgba(40,34,24,0.22)',
};

const DARK_EDITOR: EditorPaletteTokens = {
  chrome: '#1c1a23',
  chromeBorder: 'rgba(255,255,255,0.08)',
  glass: 'rgba(28,26,35,0.82)',
  glassBorder: 'rgba(255,255,255,0.12)',
  glassBlur: 'blur(8px)',
  glassShadow: '0 6px 24px rgba(0,0,0,0.45)',
};

const LIGHT_ATLAS: AtlasPaletteTokens = {
  desk: '#cbc1ad',
  deskGlow: '#ddd4c2',
  deskEdge: '#bfb39b',
  parchment: '#e6dcc6',
  displayFont: DISPLAY_FONT,
};

const DARK_ATLAS: AtlasPaletteTokens = {
  desk: '#15120e',
  deskGlow: '#2a241c',
  deskEdge: '#15120e',
  parchment: '#221c14',
  displayFont: DISPLAY_FONT,
};

export function editorTokens(mode: PaletteMode): EditorPaletteTokens {
  return mode === 'dark' ? DARK_EDITOR : LIGHT_EDITOR;
}

export function atlasTokens(mode: PaletteMode): AtlasPaletteTokens {
  return mode === 'dark' ? DARK_ATLAS : LIGHT_ATLAS;
}

/** The desk as a CSS background: a soft radial pool of light under the map. The Atlas viewer
 * drew this inline; the editor's Pixi surround takes the flat `desk` colour instead, because a
 * WebGL clear colour cannot hold a gradient. */
export function deskBackground(mode: PaletteMode): string {
  const t = atlasTokens(mode);
  return `radial-gradient(ellipse at center, ${t.deskGlow} 0%, ${t.deskEdge} ${mode === 'dark' ? '75%' : '80%'})`;
}

declare module '@mui/material/styles' {
  interface Palette {
    editor: EditorPaletteTokens;
    atlas: AtlasPaletteTokens;
  }
  interface PaletteOptions {
    editor?: EditorPaletteTokens;
    atlas?: AtlasPaletteTokens;
  }
}
