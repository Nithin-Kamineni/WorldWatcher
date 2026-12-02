/** F9 automatic legend: a key listing the symbols, line styles and territories actually DRAWN on
 * the map - kept up to date by whoever calls it (the on-canvas card throttles to ~4 a second, the
 * handout / atlas book call it once).
 *
 * "Actually drawn" means: the item's layer is visible (or forced shown by the map view), not
 * hidden by the view / floor (`hiddenLayerIds`), pins shown at their tier (`pinShownAtTier`) and -
 * when `rect` is set ("what's on screen") - the item's bounds touch the rect. A player copy runs
 * THE player filter (`playerDocument`) first, so a GM-only layer, pin or secret territory name
 * never reaches a handout.
 *
 * Cost: one pass over each collection, bounds by a plain loop over the flat point array (no
 * allocation per point), Maps keyed per group - O(n) in the item count. 50k stamps is two Map
 * lookups each.
 *
 * Pure: no React, no Pixi, no DOM. `legend.test.ts`. */
import { playerDocument } from '../atlas/visibility';
import type { Layer, MapProjectDoc } from '../document/types';
import { documentHasUnexplored } from '../document/unexplored';
import { FRESHWATER_LAYER_ID } from '../document/freshwater';
import { pinGlyph, pinGroupStyle, pinShownAtTier, type PinGlyph } from '../document/pins';
import { PATH_STYLE_INFO, isDomainLayer, regionLayerShowsBorder, regionLayerShowsFill, regionLevelBorder, type BorderStyle, type PathStyle, type RegionItem, type RegionLevel } from '../document/vector';
import { effectiveThemeId, resolveLook } from '../theme/resolve';

// ------------------------------------------------------------------------------ contract

export type LegendSwatch =
  | { kind: 'fill'; colour: string; opacity?: number; border?: string; borderStyle?: 'solid' | 'dashed' | 'dotted' }
  /** `width` in legend px (1..6). */
  | { kind: 'line'; colour: string; width: number; dash?: number[]; style?: PathStyle }
  | { kind: 'pin'; colour: string; glyph: PinGlyph; size?: number }
  | { kind: 'stamp'; assetId: string };

export interface LegendEntry {
  id: string;
  label: string;
  swatch: LegendSwatch;
  count?: number;
}

export type LegendSectionId = 'territories' | 'borders' | 'routes' | 'water' | 'places' | 'symbols' | 'areas' | 'battle' | 'other';

export interface LegendSection {
  id: LegendSectionId;
  title: string;
  entries: LegendEntry[];
  /** Entries left out past `maxPerSection`. */
  more?: number;
}

export interface LegendModel {
  sections: LegendSection[];
  empty: boolean;
  /** A stable hash of the content: equal keys = the same legend (memo / change detection). */
  key: string;
}

export interface LegendRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LegendInput {
  doc: MapProjectDoc;
  /** Image px; null / omitted = the whole map. Set = "what's on screen". */
  rect?: LegendRect | null;
  /** Hidden by the active map view (and, on battlemaps, the floor). */
  hiddenLayerIds?: ReadonlySet<string>;
  /** Forced shown by the view (the Magic view). */
  shownLayerIds?: ReadonlySet<string>;
  /** A player copy: GM-only layers / pins / secret territory names dropped (`playerDocument`). */
  player?: boolean;
  /** The live faction colour; default `r.colour`. Never asked for a secret (gmOnly) territory. */
  regionColour?: (r: RegionItem) => string;
  /** Optional: a name for an unnamed territory (its faction's live name). */
  regionName?: (r: RegionItem) => string | undefined;
  assetInfo?: (assetId: string) => { name: string; category?: string } | undefined;
  /** Default 10; the rest is the section's `more`. */
  maxPerSection?: number;
}

export const LEGEND_SECTION_TITLES: Record<LegendSectionId, string> = {
  territories: 'Territories',
  borders: 'Borders',
  routes: 'Routes',
  water: 'Water',
  places: 'Places',
  symbols: 'Symbols',
  areas: 'Areas',
  battle: 'Battle map',
  other: 'Other',
};

const SECTION_ORDER: readonly LegendSectionId[] = ['territories', 'borders', 'routes', 'water', 'places', 'symbols', 'areas', 'battle', 'other'];

/** The dash pattern (legend px, for a ~2.5 px line) each path style reads as. */
export const PATH_STYLE_DASH: Partial<Record<PathStyle, number[]>> = {
  dotted: [1, 3.5],
  dashed: [6, 4],
  dashDot: [6, 3, 1.5, 3],
  dashDotDot: [6, 3, 1.5, 3, 1.5, 3],
  arrows: [7, 4],
  hash: [2, 2],
};

const BORDER_DASH: Record<BorderStyle, number[] | undefined> = { solid: undefined, gradient: undefined, dash: [6, 4], darkDot: [1.5, 3] };
const BORDER_FILL_STYLE: Record<BorderStyle, 'solid' | 'dashed' | 'dotted'> = { solid: 'solid', gradient: 'solid', dash: 'dashed', darkDot: 'dotted' };

const LEVEL_LABEL: Record<RegionLevel, string> = { kingdom: 'Kingdom border', province: 'Province border', city: 'City border' };
const BORDER_INK = '#4a3a2a';

/** Settlement pin tiers (worldgen/applyPeople.ts SETTLEMENT_PIN_TIER: capital 2 .. village 5). */
const SETTLEMENT_TIER_LABEL: Record<number, string> = { 1: 'Capital', 2: 'Capital', 3: 'City', 4: 'Town', 5: 'Village' };
const SETTLEMENT_TIER_GLYPH: Record<number, PinGlyph> = { 1: 'city', 2: 'city', 3: 'city', 4: 'town', 5: 'town' };
const SETTLEMENT_TIER_SIZE: Record<number, number> = { 1: 22, 2: 22, 3: 19, 4: 16, 5: 13 };

// ------------------------------------------------------------------------------ helpers

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Bounds of a flat [x0, y0, x1, y1, ...] array into `out` (no allocation). */
function flatBounds(pts: readonly number[], out: Float64Array): void {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i + 1 < pts.length; i += 2) {
    const x = pts[i];
    const y = pts[i + 1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  out[0] = x0;
  out[1] = y0;
  out[2] = x1;
  out[3] = y1;
}

/** Area of [x0,y0,x1,y1] inside the rect (whole bbox area without a rect); 0 = no overlap. */
function overlapArea(b: Float64Array, rect: LegendRect | null, pad = 0): number {
  const x0 = b[0] - pad;
  const y0 = b[1] - pad;
  const x1 = b[2] + pad;
  const y1 = b[3] + pad;
  if (!(x1 >= x0) || !(y1 >= y0)) return 0;
  if (!rect) return Math.max(1, (x1 - x0) * (y1 - y0));
  const ix = Math.min(x1, rect.x + rect.width) - Math.max(x0, rect.x);
  const iy = Math.min(y1, rect.y + rect.height) - Math.max(y0, rect.y);
  if (ix < 0 || iy < 0) return 0;
  return Math.max(1, ix * iy);
}

const pointIn = (x: number, y: number, rect: LegendRect | null): boolean => !rect || (x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height);

/** "mountain_ranges" -> "Mountain ranges". */
export function titleCase(s: string): string {
  const t = s.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : t;
}

const slug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'x';

/** FNV-1a over a string, as 8 hex digits. */
function hash32(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

let lookCache: { themeId: string; overrides: unknown; mode: string; colour: string } | null = null;
function freshwaterColourOf(doc: MapProjectDoc): string {
  if (lookCache && lookCache.themeId === doc.themeId && lookCache.overrides === doc.themeOverrides && lookCache.mode === doc.mode) return lookCache.colour;
  let colour = '#4f86b8';
  try {
    const c = resolveLook(effectiveThemeId(doc.themeId, doc.mode), doc.themeOverrides, doc.mode).freshwaterColour;
    if (typeof c === 'string' && /^#[0-9a-f]{6}/i.test(c)) colour = c.slice(0, 7);
  } catch {
    // keep the default
  }
  lookCache = { themeId: doc.themeId, overrides: doc.themeOverrides, mode: doc.mode, colour };
  return colour;
}

/** Takes the first `max` entries; the rest becomes `more`. */
function section(id: LegendSectionId, entries: LegendEntry[], max: number, extra: LegendEntry[] = []): LegendSection | null {
  if (!entries.length && !extra.length) return null;
  const kept = entries.slice(0, max);
  const s: LegendSection = { id, title: LEGEND_SECTION_TITLES[id], entries: [...kept, ...extra] };
  if (entries.length > max) s.more = entries.length - max;
  return s;
}

/** Unique ids within the model (two territories named the same on two layers). */
function uniqueIds(sections: LegendSection[]): void {
  const seen = new Set<string>();
  for (const s of sections)
    for (const e of s.entries) {
      let id = e.id;
      for (let n = 2; seen.has(id); n++) id = `${e.id}-${n}`;
      e.id = id;
      seen.add(id);
    }
}

function swatchKey(w: LegendSwatch): string {
  switch (w.kind) {
    case 'fill':
      return `f${w.colour}${w.opacity ?? ''}${w.border ?? ''}${w.borderStyle ?? ''}`;
    case 'line':
      return `l${w.colour}${w.width}${w.dash?.join(',') ?? ''}${w.style ?? ''}`;
    case 'pin':
      return `p${w.colour}${w.glyph}${w.size ?? ''}`;
    case 'stamp':
      return `s${w.assetId}`;
  }
}

/** The content hash: section ids, entry ids / labels / counts / swatches, `more`. */
export function legendKey(sections: readonly LegendSection[]): string {
  let s = '';
  for (const sec of sections) {
    s += `|${sec.id}:${sec.more ?? 0}`;
    for (const e of sec.entries) s += `;${e.id}\u0001${e.label}\u0001${e.count ?? ''}\u0001${swatchKey(e.swatch)}`;
  }
  return `${hash32(s)}${(s.length % 0xffff).toString(16)}`;
}

// ------------------------------------------------------------------------------ build

export function buildLegend(input: LegendInput): LegendModel {
  const doc = input.player ? playerDocument(input.doc) : input.doc;
  const rect = input.rect && input.rect.width > 0 && input.rect.height > 0 ? input.rect : null;
  const hidden = input.hiddenLayerIds;
  const shown = input.shownLayerIds;
  const max = Math.max(1, Math.floor(input.maxPerSection ?? 10));
  const regionColour = input.regionColour ?? ((r: RegionItem) => r.colour);

  // Drawn layers, by id.
  const layers = new Map<string, Layer>();
  for (const g of doc.groups)
    for (const l of g.layers) {
      if (hidden?.has(l.id)) continue;
      if (!l.visible && !shown?.has(l.id)) continue;
      layers.set(l.id, l);
    }

  const b = new Float64Array(4);
  const sections: LegendSection[] = [];

  // ---- territories, borders, domains
  {
    const groups = new Map<string, { name: string; colour: string; opacity: number; border: BorderStyle; showBorder: boolean; area: number }>();
    const levels = new Map<RegionLevel, { width: number; style: BorderStyle; colour: string; area: number }>();
    const domains = new Map<string, { layer: Layer; colour: string; area: number; count: number }>();
    for (const r of doc.regions) {
      const layer = layers.get(r.layer);
      if (!layer) continue;
      flatBounds(r.points, b);
      const area = overlapArea(b, rect);
      if (!area) continue;
      const colour = r.gmOnly ? r.colour : regionColour(r);
      if (isDomainLayer(layer)) {
        const d = domains.get(layer.id);
        if (d) {
          d.count++;
          if (area > d.area) {
            d.area = area;
            d.colour = colour;
          }
        } else domains.set(layer.id, { layer, colour, area, count: 1 });
        continue;
      }
      const showBorder = regionLayerShowsBorder(layer);
      if (r.level && showBorder) {
        const lb = regionLevelBorder({ level: r.level, borderWidth: 2, borderStyle: r.borderStyle });
        const cur = levels.get(r.level);
        if (!cur) levels.set(r.level, { width: lb.width, style: lb.style, colour: BORDER_INK, area });
        else cur.area += area;
      }
      const topLevel = r.level === 'kingdom' || (!r.level && !r.parentId);
      if (!topLevel) continue;
      const name = r.name ?? (r.gmOnly ? undefined : input.regionName?.(r));
      if (!name) continue;
      const k = `${r.layer}\u0001${name}\u0001${colour}`;
      const g = groups.get(k);
      if (g) g.area += area;
      else
        groups.set(k, {
          name,
          colour,
          opacity: regionLayerShowsFill(layer) ? clamp(r.innerOpacity, 0.15, 1) : 0,
          border: r.level ? regionLevelBorder(r).style : r.borderStyle,
          showBorder,
          area,
        });
    }
    const terr = [...groups.values()]
      .sort((p, q) => q.area - p.area || (p.name < q.name ? -1 : p.name > q.name ? 1 : 0))
      .map<LegendEntry>((g) => ({
        id: `territory-${slug(g.name)}`,
        label: g.name,
        swatch: { kind: 'fill', colour: g.colour, opacity: g.opacity, ...(g.showBorder ? { border: g.colour, borderStyle: BORDER_FILL_STYLE[g.border] } : {}) },
      }));
    const dom = [...domains.values()].map<LegendEntry>((d) => ({ id: `domain-${slug(d.layer.name)}`, label: d.layer.name, swatch: { kind: 'fill', colour: d.colour, opacity: 0.35 }, count: d.count }));
    const sec = section('territories', terr, max, dom);
    if (sec) sections.push(sec);

    const lv = (['kingdom', 'province', 'city'] as const)
      .filter((l) => levels.has(l))
      .map<LegendEntry>((l) => {
        const v = levels.get(l)!;
        const dash = BORDER_DASH[v.style];
        return { id: `border-${l}`, label: LEVEL_LABEL[l], swatch: { kind: 'line', colour: v.colour, width: clamp(v.width, 1, 6), ...(dash ? { dash } : {}) } };
      });
    const bsec = section('borders', lv, max);
    if (bsec) sections.push(bsec);
  }

  // ---- routes (paths grouped by layer, style, colour)
  {
    const byLayer = new Map<string, Map<string, { style: PathStyle; colour: string; width: number; count: number }>>();
    for (const p of doc.paths) {
      if (!layers.has(p.layer)) continue;
      if (rect) {
        flatBounds(p.points, b);
        if (!overlapArea(b, rect, p.width / 2)) continue;
      }
      let m = byLayer.get(p.layer);
      if (!m) byLayer.set(p.layer, (m = new Map()));
      const k = `${p.style}\u0001${p.colour}`;
      const e = m.get(k);
      if (e) {
        e.count++;
        if (p.width > e.width) e.width = p.width;
      } else m.set(k, { style: p.style, colour: p.colour, width: p.width, count: 1 });
    }
    const entries: LegendEntry[] = [];
    for (const [lid, m] of byLayer) {
      const layer = layers.get(lid)!;
      const generic = !layer.name || /^paths?( \d+)?$/i.test(layer.name.trim());
      const one = m.size === 1;
      for (const e of m.values()) {
        const info = PATH_STYLE_INFO[e.style];
        const label = one && !generic ? layer.name : generic ? info.label : `${layer.name} (${info.label.toLowerCase()})`;
        const dash = PATH_STYLE_DASH[e.style];
        entries.push({
          id: `route-${slug(layer.name)}-${e.style}-${e.colour.slice(1)}`,
          label,
          swatch: { kind: 'line', colour: e.colour, width: info.textured ? 4 : 2.5, ...(dash ? { dash } : {}), style: e.style },
          count: e.count,
        });
      }
    }
    entries.sort((p, q) => (q.count ?? 0) - (p.count ?? 0) || (p.label < q.label ? -1 : p.label > q.label ? 1 : 0));
    const sec = section('routes', entries, max);
    if (sec) sections.push(sec);
  }

  // ---- water (rivers; else fresh water painted by hand, whole-map only)
  if (layers.has(FRESHWATER_LAYER_ID)) {
    let rivers = 0;
    for (const r of doc.rivers ?? []) {
      if (rect) {
        flatBounds(r.points, b);
        if (!overlapArea(b, rect, r.width * 2 + r.meander)) continue;
      }
      rivers++;
    }
    const colour = freshwaterColourOf(doc);
    const entries: LegendEntry[] = [];
    if (rivers) entries.push({ id: 'water-river', label: rivers > 1 ? 'Rivers' : 'River', swatch: { kind: 'line', colour, width: 3 }, count: rivers });
    else if (!rect && doc.raster.tiles.some((t) => t.layer === FRESHWATER_LAYER_ID)) entries.push({ id: 'water-fresh', label: 'Lakes and streams', swatch: { kind: 'fill', colour, opacity: 1 } });
    const sec = section('water', entries, max);
    if (sec) sections.push(sec);
  }

  // ---- places (pin groups; generated settlements split by tier)
  {
    const groups = new Map<string, { layer: Layer; tier: number | null; count: number; glyphs: Map<PinGlyph, number> }>();
    for (const p of doc.pins) {
      const layer = layers.get(p.layer);
      if (!layer || !pinShownAtTier(p, layer) || !pointIn(p.x, p.y, rect)) continue;
      const settlements = layer.params.worldgenPeople === 'settlements' && p.tier !== undefined;
      const tier = settlements ? p.tier! : null;
      const k = tier === null ? p.layer : `${p.layer}\u0001${tier}`;
      let g = groups.get(k);
      if (!g) groups.set(k, (g = { layer, tier, count: 0, glyphs: new Map() }));
      g.count++;
      const gl = pinGlyph(p, layer);
      g.glyphs.set(gl, (g.glyphs.get(gl) ?? 0) + 1);
    }
    const tiered: Array<LegendEntry & { tier: number }> = [];
    const plain: LegendEntry[] = [];
    for (const g of groups.values()) {
      const { colour } = pinGroupStyle(g.layer);
      if (g.tier !== null) {
        const label = SETTLEMENT_TIER_LABEL[g.tier] ?? g.layer.name;
        tiered.push({ id: `place-${slug(label)}`, label, swatch: { kind: 'pin', colour, glyph: SETTLEMENT_TIER_GLYPH[g.tier] ?? 'town', size: SETTLEMENT_TIER_SIZE[g.tier] ?? 16 }, count: g.count, tier: g.tier });
        continue;
      }
      let glyph: PinGlyph = pinGroupStyle(g.layer).glyph;
      let best = -1;
      for (const [gl, n] of g.glyphs) if (n > best || (n === best && gl < glyph)) [glyph, best] = [gl, n];
      plain.push({ id: `place-${slug(g.layer.name)}`, label: g.layer.name, swatch: { kind: 'pin', colour, glyph }, count: g.count });
    }
    tiered.sort((p, q) => p.tier - q.tier);
    plain.sort((p, q) => (q.count ?? 0) - (p.count ?? 0) || (p.label < q.label ? -1 : 1));
    // Two settlement layers' "Town" merge into one row.
    const merged: LegendEntry[] = [];
    for (const t of tiered) {
      const prev = merged.find((m) => m.label === t.label);
      if (prev) prev.count = (prev.count ?? 0) + (t.count ?? 0);
      else merged.push({ id: t.id, label: t.label, swatch: t.swatch, count: t.count });
    }
    const sec = section('places', [...merged, ...plain], max);
    if (sec) sections.push(sec);
  }

  // ---- symbols (stamps by asset category)
  if (input.assetInfo) {
    const perAsset = new Map<string, number>();
    for (const lid in doc.objects) {
      if (!layers.has(lid)) continue;
      const list = doc.objects[lid];
      for (let i = 0; i < list.length; i++) {
        const o = list[i];
        if (rect && !pointIn(o.x, o.y, rect)) continue;
        perAsset.set(o.asset, (perAsset.get(o.asset) ?? 0) + 1);
      }
    }
    const cats = new Map<string, { label: string; count: number; best: string; bestN: number }>();
    for (const [asset, n] of perAsset) {
      const info = input.assetInfo(asset);
      if (!info) continue;
      const label = titleCase(info.category || 'Other');
      const c = cats.get(label);
      if (!c) cats.set(label, { label, count: n, best: asset, bestN: n });
      else {
        c.count += n;
        if (n > c.bestN || (n === c.bestN && asset < c.best)) [c.best, c.bestN] = [asset, n];
      }
    }
    const entries = [...cats.values()]
      .sort((p, q) => q.count - p.count || (p.label < q.label ? -1 : 1))
      .map<LegendEntry>((c) => ({ id: `symbol-${slug(c.label)}`, label: c.label, swatch: { kind: 'stamp', assetId: c.best }, count: c.count }));
    const sec = section('symbols', entries, max);
    if (sec) sections.push(sec);
  }

  // ---- areas (shapes by fill)
  {
    const fills = new Map<string, { label: string; colour: string; opacity: number; border?: string; count: number }>();
    for (const s of doc.shapes) {
      const layer = layers.get(s.layer);
      if (!layer) continue;
      if (rect) {
        if (s.box) {
          const r = Math.max(s.box.rx, s.box.ry);
          b[0] = s.box.cx - r;
          b[1] = s.box.cy - r;
          b[2] = s.box.cx + r;
          b[3] = s.box.cy + r;
        } else flatBounds(s.points, b);
        if (!overlapArea(b, rect)) continue;
      }
      const k = s.fill.material ?? s.fill.colour;
      const f = fills.get(k);
      if (f) f.count++;
      else
        fills.set(k, {
          label: s.fill.material ? titleCase(s.fill.material.replace(/^[a-z]+:/i, '')) : `Area (${layer.name})`,
          colour: s.fill.colour,
          opacity: clamp(s.fill.opacity, 0.15, 1),
          ...(s.border ? { border: s.border.colour } : {}),
          count: 1,
        });
    }
    const entries = [...fills.entries()]
      .sort((p, q) => q[1].count - p[1].count || (p[0] < q[0] ? -1 : 1))
      .map<LegendEntry>(([k, f]) => ({ id: `area-${slug(k)}`, label: f.label, swatch: { kind: 'fill', colour: f.colour, opacity: f.opacity, ...(f.border ? { border: f.border, borderStyle: 'solid' } : {}) }, count: f.count }));
    const sec = section('areas', entries, max);
    if (sec) sections.push(sec);
  }

  // ---- battle (walls, doors, secret doors, lights)
  {
    let walls = 0;
    let doors = 0;
    let secret = 0;
    let lights = 0;
    const lightColours = new Map<string, number>();
    for (const w of doc.walls) {
      if (!layers.has(w.layer) || w.candidate) continue;
      if (rect) {
        flatBounds(w.points, b);
        if (!overlapArea(b, rect)) continue;
      }
      walls++;
    }
    for (const d of doc.doors) {
      if (!layers.has(d.layer)) continue;
      if (rect) {
        flatBounds(d.points, b);
        if (!overlapArea(b, rect)) continue;
      }
      if (d.secret) secret++;
      else doors++;
    }
    for (const l of doc.lights) {
      if (!layers.has(l.layer) || !pointIn(l.x, l.y, rect)) continue;
      lights++;
      lightColours.set(l.colour, (lightColours.get(l.colour) ?? 0) + 1);
    }
    const entries: LegendEntry[] = [];
    if (walls) entries.push({ id: 'battle-wall', label: 'Wall', swatch: { kind: 'line', colour: '#2b2622', width: 4 }, count: walls });
    if (doors) entries.push({ id: 'battle-door', label: 'Door', swatch: { kind: 'line', colour: '#9a6a32', width: 5, dash: [8, 3] }, count: doors });
    if (secret) entries.push({ id: 'battle-secret-door', label: 'Secret door (GM only)', swatch: { kind: 'line', colour: '#7a3a8a', width: 4, dash: [3, 3] }, count: secret });
    if (lights) {
      let colour = '#ffb35c';
      let best = -1;
      for (const [c, n] of lightColours) if (n > best) [colour, best] = [c, n];
      entries.push({ id: 'battle-light', label: lights > 1 ? 'Lights' : 'Light', swatch: { kind: 'fill', colour, opacity: 0.7, border: colour, borderStyle: 'dotted' }, count: lights });
    }
    const sec = section('battle', entries, max);
    if (sec) sections.push(sec);
  }

  // ---- other
  {
    const entries: LegendEntry[] = [];
    if (documentHasUnexplored(doc)) entries.push({ id: 'other-unexplored', label: 'Unexplored', swatch: { kind: 'fill', colour: '#d9ccb0', opacity: 1, border: '#8a7a5a', borderStyle: 'dashed' } });
    const sec = section('other', entries, max);
    if (sec) sections.push(sec);
  }

  sections.sort((p, q) => SECTION_ORDER.indexOf(p.id) - SECTION_ORDER.indexOf(q.id));
  uniqueIds(sections);
  return { sections, empty: sections.length === 0, key: legendKey(sections) };
}
