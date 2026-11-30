import { describe, expect, it } from 'vitest';
import { TOOL_ORDER } from './builtinTools';
import { TOOL_CATEGORIES, lastToolIn, rememberTool, visibleCategories } from './toolCategories';

describe('tool rail categories (AU7)', () => {
  it('every tool is in exactly one category', () => {
    const seen = new Map<string, string>();
    for (const c of TOOL_CATEGORIES) for (const t of c.tools) {
      expect(seen.get(t), `${t} is in ${seen.get(t)} and ${c.id}`).toBeUndefined();
      seen.set(t, c.id);
    }
    for (const t of TOOL_ORDER) expect(seen.has(t), `${t} has no category`).toBe(true);
  });

  it('drops empty categories and catches stray tools in "other"', () => {
    const cats = visibleCategories((id) => id !== 'pin', [...TOOL_ORDER, 'mystery']);
    expect(cats.find((c) => c.id === 'pins')).toBeUndefined();
    expect(cats.at(-1)).toMatchObject({ id: 'other', tools: ['mystery'] });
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
