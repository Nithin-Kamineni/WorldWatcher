/** Pin marker art (Phase 8): pure data shared by the atlas viewer (components/atlas) and the
 * editor's pin renderer, so a pin looks the same everywhere.
 *
 * Every path is in a 24x24 viewBox. The marker is the teardrop (`PIN_TEARDROP_PATH`, tip at
 * (12, 23) = the pin's x/y) filled with the group colour; the glyph is drawn white inside the
 * head circle (`PIN_HEAD`), scaled by `PIN_GLYPH_SCALE` about the head centre
 * (`pinGlyphTransform`). Glyphs with holes (windows, eyes, doors) say `fillRule: 'evenodd'`; the
 * others are `nonzero` (overlapping parts, e.g. the crossed swords, must stay filled).
 *
 * Draw with Canvas2D `new Path2D(d)` + `fill(path, fillRule)`, or as SVG (`pinMarkerSvg`). */
import type { PinGlyph } from '../document/pins';

export const PIN_VIEWBOX = 24;

/** Tip at (12, 23), head circle centre (12, 9) radius 8. */
export const PIN_TEARDROP_PATH = 'M12 23C12 23 4 14.6 4 9A8 8 0 0 1 20 9C20 14.6 12 23 12 23Z';

/** The teardrop's head circle (where the glyph sits). */
export const PIN_HEAD = { cx: 12, cy: 9, r: 8 } as const;

/** Tip of the teardrop in viewBox units (the anchor = the pin's position). */
export const PIN_TIP = { x: 12, y: 23 } as const;

/** Glyph scale inside the head (a 24-unit glyph -> ~11.5 units, inside the r=8 circle). */
export const PIN_GLYPH_SCALE = 0.48;

export interface PinGlyphPath {
  d: string;
  fillRule: 'nonzero' | 'evenodd';
}

export const PIN_GLYPH_PATHS: Record<PinGlyph, PinGlyphPath> = {
  pin: { d: 'M12 6.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11Z', fillRule: 'nonzero' },
  city: {
    d:
      'M2.5 21V11.5L7 7.5l4.5 4V21Z M12.5 21V5L17 3l4.5 2v16Z ' +
      'M14.3 7.5h1.6v1.6h-1.6Z M18.1 7.5h1.6v1.6h-1.6Z M14.3 11.2h1.6v1.6h-1.6Z M18.1 11.2h1.6v1.6h-1.6Z ' +
      'M14.3 14.9h1.6v1.6h-1.6Z M18.1 14.9h1.6v1.6h-1.6Z M6.1 13.5h1.8v1.8H6.1Z M6.1 17h1.8v1.8H6.1Z',
    fillRule: 'evenodd',
  },
  town: { d: 'M12 2.5 1.5 11.5h3V21h5.5v-6h4v6h5.5v-9.5h3Z', fillRule: 'nonzero' },
  castle: {
    d: 'M2 21V5h3.2v2.6h2.4V5h2.8v2.6h3.2V5h2.8v2.6h2.4V5H22v16h-7v-4.5a3 3 0 0 0-6 0V21Z',
    fillRule: 'nonzero',
  },
  dungeon: {
    d: 'M3.5 21V11a8.5 8.5 0 0 1 17 0v10Z M7 21v-9.5h2V21Z M11 21V6.6h2V21Z M15 21v-9.5h2V21Z',
    fillRule: 'evenodd',
  },
  cave: { d: 'M1 21 8.5 5.5l3.5 4.5 2.8-3.2L23 21Z M7.8 21a4.2 4.2 0 0 1 8.4 0Z', fillRule: 'evenodd' },
  ruins: {
    d:
      'M2.5 19h19v2.5h-19Z M4.5 18V8.2h3.5V18Z M3.6 6.3h5.3v1.9H3.6Z ' +
      'M10.2 18V9.3l1.3-1.6 1.2 1.1.9-1.8V18Z M16 18v-5.2l1.6-1.2 1.9 1.4V18Z',
    fillRule: 'nonzero',
  },
  temple: {
    d: 'M12 2 2 7v2h20V7Z M4 10h2.6v8H4Z M8.5 10h2.6v8H8.5Z M12.9 10h2.6v8h-2.6Z M17.4 10H20v8h-2.6Z M2 19h20v2.5H2Z',
    fillRule: 'nonzero',
  },
  tower: {
    d:
      'M8 21V10H6.5V3.5h2.25v2h1.75v-2h3v2h1.75v-2h2.25V10H16v11Z ' +
      'M11 12.5a1 1 0 0 1 2 0V15h-2Z M10.4 21v-2.8a1.6 1.6 0 0 1 3.2 0V21Z',
    fillRule: 'evenodd',
  },
  port: {
    d:
      'M12 1.8a2.6 2.6 0 0 0-1 5V8.2H7.8v2H11v9.6A7.2 7.2 0 0 1 5.2 14H7.4L4.2 10.8 1 14h2.1A9.2 9.2 0 0 0 12 22.2' +
      'a9.2 9.2 0 0 0 8.9-8.2H23l-3.2-3.2L16.6 14h2.2A7.2 7.2 0 0 1 13 19.8v-9.6h3.2v-2H13V6.8a2.6 2.6 0 0 0-1-5Z ' +
      'M12 3.4a1 1 0 1 1 0 2a1 1 0 1 1 0-2Z',
    fillRule: 'evenodd',
  },
  camp: { d: 'M12 2.5 1.5 21h21Z M12 12.5 8.6 21h6.8Z', fillRule: 'evenodd' },
  battle: {
    d:
      'M19.5 2.5 22 2l-.5 2.5L9 17l-2-2Z M4.5 2.5 17 15l-2 2L2.5 4.5 2 2Z ' +
      'M4.6 13.4 6 12l6 6-1.4 1.4Z M19.4 13.4 18 12l-6 6 1.4 1.4Z ' +
      'M6.6 17.4l-3.1 3.1-1.4-1.4 3.1-3.1Z M17.4 17.4l3.1 3.1 1.4-1.4-3.1-3.1Z',
    fillRule: 'nonzero',
  },
  skull: {
    d:
      'M12 2C7 2 3.5 5.5 3.5 10c0 2.8 1.3 4.8 3.5 6v3a1 1 0 0 0 1 1h1.5v-2h1.5v2h2v-2h1.5v2H16a1 1 0 0 0 1-1v-3' +
      'c2.2-1.2 3.5-3.2 3.5-6C20.5 5.5 17 2 12 2Z ' +
      'M8.5 8.8a2.2 2.2 0 1 0 0 4.4a2.2 2.2 0 1 0 0-4.4Z M15.5 8.8a2.2 2.2 0 1 0 0 4.4a2.2 2.2 0 1 0 0-4.4Z ' +
      'M12 13.4l-1.3 2.4h2.6Z',
    fillRule: 'evenodd',
  },
  treasure: {
    d: 'M2.5 10V8.5a4.5 4.5 0 0 1 4.5-4.5h10a4.5 4.5 0 0 1 4.5 4.5V10Z M2.5 11.3h19V20.5h-19Z M10.8 12.6h2.4v3.6h-2.4Z',
    fillRule: 'evenodd',
  },
  star: {
    d: 'M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8Z',
    fillRule: 'nonzero',
  },
  person: {
    d: 'M12 2.5a4.3 4.3 0 1 0 0 8.6a4.3 4.3 0 1 0 0-8.6Z M3.5 21.5v-1.8c0-3.6 4.2-6.2 8.5-6.2s8.5 2.6 8.5 6.2v1.8Z',
    fillRule: 'nonzero',
  },
  shield: {
    d: 'M12 1.8 3.8 5v6c0 5.2 3.5 9.6 8.2 11.2 4.7-1.6 8.2-6 8.2-11.2V5Z M12 4.4v15.3c3.2-1.5 5.6-4.9 5.6-8.7V6.6Z',
    fillRule: 'evenodd',
  },
  scroll: {
    d:
      'M6 3h11a3 3 0 0 1 3 3v1h-3v11a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-1h3Z ' +
      'M8.5 7.5h6V9h-6Z M8.5 11h6v1.5h-6Z M8.5 14.5h4V16h-4Z',
    fillRule: 'evenodd',
  },
  map: {
    d: 'M2.5 5.5 8.5 3.3l7 2.6 6-2.2v15L15.5 20.9l-7-2.6-6 2.2Z M8 5v12.4h1V5.2Z M15 7.4v12.3h1V7.2Z',
    fillRule: 'evenodd',
  },
  note: {
    d:
      'M6 2h8.5L20 7.5V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z M13.8 3.4V8.2h4.8Z ' +
      'M7 11.5h10V13H7Z M7 15h10v1.5H7Z M7 18.5h6V20H7Z',
    fillRule: 'evenodd',
  },
};

/** The affine transform (a, b, c, d, e, f as in Canvas2D `setTransform`) that maps a 24-unit
 * glyph into the teardrop's head, in viewBox units. */
export function pinGlyphTransform(): [number, number, number, number, number, number] {
  const s = PIN_GLYPH_SCALE;
  return [s, 0, 0, s, PIN_HEAD.cx - 12 * s, PIN_HEAD.cy - 12 * s];
}

/** A darker shade of a #rrggbb colour (the marker's outline). `k` in 0..1 = how much darker. */
export function shadeHex(hex: string, k: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(v * (1 - k))));
  const r = f((n >> 16) & 255);
  const g = f((n >> 8) & 255);
  const b = f(n & 255);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}

/** A complete marker as an SVG string (24x24 viewBox, sized `px`): teardrop in `colour` with a
 * darker rim, white head disc ring and the white glyph. For React (`<img src=data:...>` /
 * `dangerouslySetInnerHTML`) and for rasterising to a texture. `glyphOnly` draws just the glyph
 * in `colour` (legend chips). */
export function pinMarkerSvg(colour: string, glyph: PinGlyph, px = 24, opts: { glyphOnly?: boolean } = {}): string {
  const g = PIN_GLYPH_PATHS[glyph] ?? PIN_GLYPH_PATHS.pin;
  if (opts.glyphOnly) {
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 24 24">` +
      `<path d="${g.d}" fill="${colour}" fill-rule="${g.fillRule}"/></svg>`
    );
  }
  const [a, , , d, e, f] = pinGlyphTransform();
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 24 24">` +
    `<path d="${PIN_TEARDROP_PATH}" fill="${colour}" stroke="${shadeHex(colour, 0.35)}" stroke-width="1" stroke-linejoin="round"/>` +
    `<path d="${g.d}" fill="#ffffff" fill-rule="${g.fillRule}" transform="matrix(${a} 0 0 ${d} ${e} ${f})"/>` +
    `</svg>`
  );
}
