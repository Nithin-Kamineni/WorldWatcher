import { describe, expect, it } from 'vitest';
import { TOOL_ORDER } from './builtinTools';
import { RAIL_HIDDEN_TOOLS, TOOL_CATEGORIES, lastToolIn, rememberTool, visibleCategories } from './toolCategories';

describe('tool rail categories (AU7)', () => {
  it('every tool is in exactly one category, or deliberately off the rail', () => {
    const seen = new Map<string, string>();
    for (const c of TOOL_CATEGORIES) for (const t of c.tools) {
      expect(seen.get(t), `${t} is in ${seen.get(t)} and ${c.id}`).toBeUndefined();
      seen.set(t, c.id);
    }
    for (const t of TOOL_ORDER) expect(seen.has(t) || RAIL_HIDDEN_TOOLS.has(t), `${t} has no category`).toBe(true);
    for (const t of RAIL_HIDDEN_TOOLS) expect(seen.has(t), `${t} is both hidden and in ${seen.get(t)}`).toBe(false);
  });

  // Plan/11 UI2 §3.5 / D9: 12 rail categories on an atlas map, in journey order, in three bands.
  it('reads in journey order, in bands, with no Pan & zoom category', () => {
    const atlas = visibleCategories((id) => !['wall', 'wallEdit', 'door', 'light', 'filterMask'].includes(id), TOOL_ORDER, 'atlas');
    expect(atlas.map((c) => c.id)).toEqual(['select', 'land', 'relief', 'water', 'paint', 'symbols', 'paths', 'regions', 'text', 'overlays', 'pins', 'unexplored']);
    expect(atlas.map((c) => c.band)).toEqual([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3]);
    // D7: six paint tools on an atlas map (the legacy R8 brush / eraser are off the rail there).
    expect(atlas.find((c) => c.id === 'paint')!.tools).toEqual(['textureBrush', 'textureEraser', 'colourBrush', 'colourEraser', 'colourFill', 'eyedropper']);
    expect(visibleCategories(() => true, TOOL_ORDER, 'battlemap').find((c) => c.id === 'paint')!.tools).toContain('brush');
    // Measure moved to Cartography.
    expect(atlas.find((c) => c.id === 'overlays')!.tools).toContain('measure');
  });

  it('drops empty categories and catches stray tools in "other"', () => {
    const cats = visibleCategories((id) => id !== 'pin', [...TOOL_ORDER, 'mystery']);
    expect(cats.find((c) => c.id === 'pins')).toBeUndefined();
    expect(cats.at(-1)).toMatchObject({ id: 'other', tools: ['mystery'] });
    // Pan and zoom are off the rail on purpose, not stray.
    expect(cats.at(-1)!.tools).not.toContain('pan');
  });

  it('remembers the last tool per category, per editor', () => {
    const ed = {};
    const land = TOOL_CATEGORIES.find((c) => c.id === 'land')!;
    expect(lastToolIn(ed, land)).toBe('landBrush');
    rememberTool(ed, 'land', 'lasso');
    expect(lastToolIn(ed, land)).toBe('lasso');
    expect(lastToolIn({}, land)).toBe('landBrush');
  });
});
