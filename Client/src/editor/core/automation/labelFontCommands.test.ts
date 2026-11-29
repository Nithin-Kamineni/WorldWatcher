import { afterEach, describe, expect, it } from 'vitest';
import { ALL_FONT_FAMILIES, FONT_FAMILIES, kernKey, registerFontMetrics, resetFontRegistry, type GlyphMetrics } from '../labels/fonts';
import { createAutomationRegistry, type AutomationHost } from './index';
import { labelFontList, labelFontMetrics } from './labelFontCommands';

afterEach(() => resetFontRegistry());

describe('font.* automation', () => {
  it('lists the families with load state and usage', () => {
    const list = labelFontList([{ font: 'Aladin' }, { font: 'aladin' }, { font: 'nonsense' }]);
    expect(list.map((f) => f.family)).toEqual([...ALL_FONT_FAMILIES]);
    expect(list.slice(0, FONT_FAMILIES.length).every((f) => f.group === 'wonderdraft')).toBe(true);
    expect(list.find((f) => f.family === 'Aladin')).toEqual({ family: 'Aladin', id: 'aladin', group: 'wonderdraft', styleClass: 'display', loaded: false, labels: 2 });
    expect(list.find((f) => f.family === 'UnifrakturMaguntia')).toMatchObject({ group: 'bank', styleClass: 'blackletter' });
    expect(list[0].labels).toBe(1); // unknown names draw with the default font
  });

  it('metrics: approximate until registered, then real, with text widths and missing glyphs', () => {
    expect(labelFontMetrics('Bilbo').approximate).toBe(true);
    const glyphs = new Map<number, GlyphMetrics>([
      [65, { advance: 0.5 }],
      [86, { advance: 0.5 }],
    ]);
    registerFontMetrics({ family: 'Bilbo', lineHeight: 1.2, ascender: 0.9, descender: -0.3, glyphs, kerning: new Map([[kernKey(65, 86), -0.1]]), distanceRange: 16, atlasWidth: 512, atlasHeight: 512, atlasEm: 48 });
    const m = labelFontMetrics('bilbo', 'AV\nAé', 100) as { approximate: boolean; glyphs: number; text: { lines: { width: number }[]; missing: string[] } };
    expect(m.approximate).toBe(false);
    expect(m.glyphs).toBe(2);
    expect(m.text.lines[0].width).toBeCloseTo(90, 6);
    expect(m.text.missing).toEqual(['é']);
  });

  it('is registered and runs without an editor', async () => {
    const registry = createAutomationRegistry();
    const host = { editor: () => null } as unknown as AutomationHost;
    const res = await registry.runBatch(host, [{ name: 'font.list' }, { name: 'font.metrics', args: { family: 'Aladin', text: 'Hi' } }]);
    expect(res.ok).toBe(true);
  });
});
