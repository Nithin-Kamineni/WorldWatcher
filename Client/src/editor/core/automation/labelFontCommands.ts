/** Phase 6 automation: the label fonts (read-only). `label.*` (the label tool's commands) take
 * `font` from this list. Atlases load on demand when a label uses a family; until then
 * `font.metrics` answers with the approximate stand-in (`approximate: true`). Pure. */
import { DEFAULT_FONT, FONT_INFO, canonicalFamily, fallbackMetrics, fontId, fontMetrics, hasRealMetrics } from '../labels/fonts';
import { shapeLines } from '../labels/layout';
import type { CommandRegistry } from './registry';
import { S } from './schema';

export function labelFontList(labels: readonly { font: string }[] = []) {
  const inUse = new Map<string, number>();
  for (const l of labels) {
    const f = canonicalFamily(l.font);
    inUse.set(f, (inUse.get(f) ?? 0) + 1);
  }
  // Phase 8: Wonderdraft's 15, then the asset bank's, each with its group and style class.
  return FONT_INFO.map(({ family, id, group, styleClass }) => ({ family, id, group, styleClass, loaded: hasRealMetrics(family), labels: inUse.get(family) ?? 0 }));
}

export function labelFontMetrics(family: string, text?: string, size = 100) {
  const fam = canonicalFamily(family);
  const m = fontMetrics(fam);
  const out: Record<string, unknown> = {
    family: fam,
    id: fontId(fam),
    approximate: !!m.approximate,
    lineHeight: m.lineHeight,
    ascender: m.ascender,
    descender: m.descender,
    glyphs: m.approximate ? null : m.glyphs.size,
    kerningPairs: m.kerning.size,
    distanceRange: m.distanceRange,
    atlas: m.approximate ? null : { width: m.atlasWidth, height: m.atlasHeight, em: m.atlasEm },
  };
  if (text !== undefined) {
    const runs = shapeLines(text, m, size, 0, m.approximate ? null : fallbackMetrics());
    const missing = new Set<string>();
    for (const r of runs) for (const c of r.chars) if (c.missing) missing.add(String.fromCodePoint(c.code));
    out.text = { size, lines: runs.map((r) => ({ width: r.width, glyphs: r.chars.length })), missing: [...missing] };
  }
  return out;
}

export function registerLabelFontCommands(r: CommandRegistry): void {
  r.register<Record<string, never>>({
    name: 'font.list',
    writes: [],
    description: `The label font families (Wonderdraft's 15; the first, ${DEFAULT_FONT}, is the default): family (what a label's \`font\` takes), id (the atlas file name), loaded (its MSDF atlas has arrived on this page - families load when a label uses them) and how many labels in the open map use it.`,
    args: S.obj({}),
    needsEditor: false,
    run: (ctx) => ({ fonts: labelFontList(ctx.host.editor()?.doc.labels ?? []) }),
  });

  r.register<{ family: string; text?: string; size?: number }>({
    name: 'font.metrics',
    description:
      "A font's metrics in em (y down from the baseline, descender negative): line height, ascender, descender, glyph and kerning-pair counts, the atlas size. With `text`, also each line's laid-out width in image px at `size` (default 100, kerning included) and the characters the font lacks (drawn with the fallback font). `approximate: true` means the atlas hasn't loaded yet and the numbers are a stand-in.",
    args: S.obj({ family: S.str('A family from font.list (any spelling; unknown names = the default font)'), text: S.str("Text to measure ('\\n' separates lines)"), size: S.num('Em size in image px for `text`', { minimum: 1 }) }, ['family']),
    needsEditor: false,
    run: (_ctx, a) => labelFontMetrics(a.family, a.text, a.size ?? 100),
  });
}
