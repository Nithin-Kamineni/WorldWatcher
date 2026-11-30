/** AU5 elevation tools: Raise terrain (Q) / Lower terrain (Shift+Q). Always the map-wide elevation
 * layer (document/elevation.ts), whatever layer is active; atlas maps only. Dabs ACCUMULATE
 * (maskTiles 'raise' / 'lower'): passing over a spot again builds it higher. Heights only show on
 * land, so a stroke that never touches land says so rather than doing nothing visible.
 *
 * Flat view only: the globe's spherical / stretched dabs implement add / erase, not raise / lower. */
import { ensureElevationLayer } from '../document/elevation';
import type { Editor } from '../Editor';
import { landLayerId } from '../procgen/applyLandmass';
import { strokeSamplerFor, type DabSampler } from '../globe/globeBrush';
import { brushPressure } from './pressure';
import type { Tool } from './types';

export const ELEVATION_RAISE_ID = 'elevationRaise';
export const ELEVATION_LOWER_ID = 'elevationLower';
export const ELEVATION_TOOL_ORDER = [ELEVATION_RAISE_ID, ELEVATION_LOWER_ID] as const;
export const isElevationTool = (id: string): boolean => id === ELEVATION_RAISE_ID || id === ELEVATION_LOWER_ID;

function landAt(editor: Editor, x: number, y: number, r: number): boolean {
  const id = landLayerId(editor);
  if (!id) return false;
  const land = editor.rasterFor(id);
  const k = r * 0.7;
  for (const [dx, dy] of [[0, 0], [k, 0], [-k, 0], [0, k], [0, -k]]) if (land.sample(x + dx, y + dy) >= 128) return true;
  return false;
}

function elevationBrush(id: string, mode: 'raise' | 'lower'): Tool {
  let sampler: DabSampler | null = null;
  let touchedLand = false;
  const end = (editor: Editor) => {
    if (!sampler) return;
    sampler = null;
    void editor.endStroke();
    if (mode === 'raise' && !touchedLand) editor.notify('Elevation only shows on land - raise hills and mountains on a landmass.', 'info');
  };
  return {
    id,
    label: mode === 'raise' ? 'Raise terrain' : 'Lower terrain',
    hotkey: mode === 'raise' ? 'Q' : 'Shift+Q',
    group: 'land',
    hint: mode === 'raise' ? 'Build hills and mountains: each pass adds height (shown as shading and contour lines)' : 'Wear terrain down towards sea level',
    cursor: 'brush',
    layerKinds: ['elevation'],
    modes: ['atlas'],
    options: {
      size: { min: 16, max: 2048, step: 16, default: 384 },
      hardness: { default: 0.2 },
      strength: { default: 0.35, label: 'Rate' },
    },
    onDown(editor, s) {
      if (s.button !== 0) return;
      const layerId = ensureElevationLayer(editor);
      if (!layerId) return;
      if (editor.activeLayerId !== layerId) editor.setActiveLayer(layerId);
      if (!editor.beginStroke(layerId, mode === 'raise' ? 'Raise terrain' : 'Lower terrain')) return;
      touchedLand = false;
      const o = editor.toolOptions(id);
      sampler = strokeSamplerFor(editor, o.size / 2, 0.25);
      for (const p of sampler.begin(s.x, s.y)) dab(editor, p.x, p.y, brushPressure(s));
    },
    onMove(editor, s) {
      if (!sampler || !editor.stroking) return;
      for (const p of sampler.move(s.x, s.y)) dab(editor, p.x, p.y, brushPressure(s));
    },
    onUp: end,
    onCancel: end,
  };
  function dab(editor: Editor, x: number, y: number, pressure: number) {
    const o = editor.toolOptions(id);
    if (!touchedLand) touchedLand = landAt(editor, x, y, o.size / 2);
    editor.strokeDab({ x, y, radius: o.size / 2, hardness: o.hardness, mode, strength: o.strength * pressure });
  }
}

export function elevationTools(): Tool[] {
  return [elevationBrush(ELEVATION_RAISE_ID, 'raise'), elevationBrush(ELEVATION_LOWER_ID, 'lower')];
}
