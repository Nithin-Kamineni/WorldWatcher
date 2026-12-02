/** Shared surfaces for the area picker (Plan 12 S5): the glass tokens of theme/editorTokens.ts,
 * sizes through su(). A .ts file so the component files export components only (Fast Refresh). */
import type { Theme } from '@mui/material/styles';
import type { FitVerdict } from '../../../editor/core/atlas/scaleLadder';
import { defaultPlaceFor } from '../../../editor/core/atlas/realPlaces';
import { su } from '../../../theme/uiScale';

export const spx = (n: number) => `${su(n)}px`;

export const glassSx = {
  bgcolor: 'editor.glass',
  backdropFilter: (t: Theme) => t.palette.editor.glassBlur,
  border: 1,
  borderColor: 'editor.glassBorder',
  boxShadow: (t: Theme) => t.palette.editor.glassShadow,
  borderRadius: `${su(10)}px`,
} as const;

/** Fit verdict -> palette colour (success / warning / error). */
export function verdictColour(v: FitVerdict): 'success.main' | 'warning.main' | 'error.main' {
  if (v === 'good') return 'success.main';
  if (v === 'big' || v === 'small') return 'warning.main';
  return 'error.main';
}

/** Marks the picker's own chrome: the canvas pointer capture leaves presses on it alone. */
export const PICKER_CHROME_ATTR = 'data-area-picker-chrome';

export function canvasEl(): HTMLCanvasElement | null {
  return document.querySelector<HTMLCanvasElement>('canvas[data-testid="editor-canvas"]');
}

/** The place the comparison shows: the DM's pick, else the one closest in size; null = none (or
 * no real scale to compare at). */
export function comparedPlace(place: string, longKm: number | null): string | null {
  if (longKm === null || place === 'none') return null;
  return place === 'auto' ? defaultPlaceFor(longKm) : place;
}
