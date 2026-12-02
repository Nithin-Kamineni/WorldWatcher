/** Plan 12 S13: write the hex-crawl onto an atlas map as ONE undo step "Hex terrain":
 *
 *   Hex terrain   paths  visible   one polygon shape per hex, fill by terrain (opacity setting),
 *                                  thin ink border; params.hexcrawl = { settings, counts, hexPx }
 *   Hex sites     pins   GM-only   a hashed share of land hexes with a lair / ruin / village /
 *                                  shrine / camp (tier 4; pins carry no names)
 *
 * Layers are found by `params.worldgenKind` ('hexTerrain' / 'hexSites'). Ids are `hxt<seed36>.<col>_<row>`
 * (shapes) and `hxs<seed36>.<col>_<row>` (pins): a re-run replaces only those, hand-made items stay.
 * A map with no hex grid (or a `hexPx` setting that differs) gets a flat hex grid in the same step. */
import type { Editor } from '../../Editor';
import { MIN_GRID_PX, type GridGeom } from '../../overlay/grid';
import { setGrid } from '../../overlay/gridActions';
import type { PinGlyph, PinItem } from '../../document/pins';
import type { ShapeItem } from '../../document/vector';
import { buildHexcrawl, HEX_TERRAIN_INFO, HEX_TERRAINS, hexCells, normalizeHexcrawl, HEXCRAWL_DEFAULTS, type HexcrawlSettings, type HexSiteKind, type HexTerrain } from './hexcrawl';
import { asOneStep, crawlGridFor, ensureKindLayers, kindLayer, lockedMessage, pxScale, replaceVectors, setLayerParams, type KindLayerSpec } from './kindsWriter';
import type { CrawlGrid } from './crawlCommon';

export const HEXCRAWL_LABEL = 'Hex terrain';
export const HEX_CAP = 15000;

export const HEXCRAWL_LAYERS: Record<'hexTerrain' | 'hexSites', KindLayerSpec> = {
  hexTerrain: { kind: 'paths', name: 'Hex terrain' },
  hexSites: { kind: 'pins', name: 'Hex sites', params: { colour: '#7a2e22', glyph: 'pin' }, gmOnly: true },
};

const isHexId = (id: string) => /^hx[ts][0-9a-z]+\./.test(id);
const SITE_GLYPH: Record<HexSiteKind, PinGlyph> = { lair: 'skull', ruin: 'ruins', village: 'town', shrine: 'temple', camp: 'camp' };

export interface HexcrawlRecord {
  settings: HexcrawlSettings;
  hexPx: number;
  counts: Record<HexTerrain, number>;
  sites: Array<{ pinId: string; kind: HexSiteKind; col: number; row: number }>;
}

export interface HexcrawlOutcome {
  applied: boolean;
  message: string;
  hexes: number;
  sites: number;
  counts?: Record<HexTerrain, number>;
}

/** Default hex width for a map without a hex grid: ~40 across the long edge. */
export function defaultHexPx(canvas: { width: number; height: number }): number {
  return Math.max(MIN_GRID_PX * 4, Math.round(Math.max(canvas.width, canvas.height) / 40));
}

export function hexcrawlRecordOf(editor: Editor): HexcrawlRecord | null {
  const rec = kindLayer(editor, 'hexTerrain', 'paths')?.params.hexcrawl;
  return rec && typeof rec === 'object' ? (rec as HexcrawlRecord) : null;
}

export interface HexcrawlOptions {
  settings?: Partial<HexcrawlSettings>;
  /** Test seam: run on this grid instead of reading the map. */
  grid?: CrawlGrid;
}

export async function generateHexcrawl(editor: Editor, opts: HexcrawlOptions = {}): Promise<HexcrawlOutcome> {
  const fail = (message: string): HexcrawlOutcome => {
    editor.notify(message, 'warning');
    return { applied: false, message, hexes: 0, sites: 0 };
  };
  if (editor.doc.mode !== 'atlas') return fail('Hex-crawl terrain draws on atlas maps.');
  const prev = hexcrawlRecordOf(editor)?.settings;
  const given = Object.fromEntries(Object.entries(opts.settings ?? {}).filter(([, v]) => v !== undefined));
  const settings = normalizeHexcrawl({ ...HEXCRAWL_DEFAULTS, ...(prev ?? {}), ...given });
  const locked = lockedMessage(editor, Object.keys(HEXCRAWL_LAYERS), 'lay the hex terrain again');
  if (locked) return fail(locked);

  const canvas = editor.doc.canvas;
  const cur = canvas.grid;
  const hasHex = cur.kind === 'hex' && cur.pxPerSquare >= MIN_GRID_PX;
  const hexPx = settings.hexPx > 0 ? settings.hexPx : hasHex ? cur.pxPerSquare : defaultHexPx(canvas);
  const geom: GridGeom = hasHex && hexPx === cur.pxPerSquare ? cur : { kind: 'hex', pxPerSquare: hexPx, hexOrientation: hasHex ? cur.hexOrientation : 'flat', offsetX: hasHex ? cur.offsetX : 0, offsetY: hasHex ? cur.offsetY : 0 };
  const n = hexCells(geom, canvas.width, canvas.height).length;
  if (n > HEX_CAP) return fail(`${n.toLocaleString()} hexes is too many to fill - use hexes of at least ${Math.ceil((hexPx * Math.sqrt(n / HEX_CAP)) / 2) * 2} px.`);

  const label = HEXCRAWL_LABEL;
  let out: HexcrawlOutcome = { applied: false, message: '', hexes: 0, sites: 0 };
  try {
    await asOneStep(editor, label, async () => {
      if (geom !== cur) await setGrid(editor, { kind: 'hex', pxPerSquare: geom.pxPerSquare, hexOrientation: geom.hexOrientation, offsetX: geom.offsetX, offsetY: geom.offsetY, visible: true }, label);
      const grid = opts.grid ?? (await crawlGridFor(editor));
      const r = buildHexcrawl(grid, geom, settings);
      const ids = await ensureKindLayers(editor, HEXCRAWL_LAYERS, label);
      const tag = (settings.seed >>> 0).toString(36);
      const s = pxScale(editor);
      const borderW = Math.max(0.5, Math.round(Math.min(geom.pxPerSquare * 0.02, 1.2 * s) * 10) / 10);
      const shapes: ShapeItem[] = r.hexes.map((h) => ({
        id: `hxt${tag}.${h.col}_${h.row}`,
        layer: ids.get('hexTerrain')!,
        kind: 'polygon',
        points: h.corners,
        fill: { material: null, colour: HEX_TERRAIN_INFO[h.terrain].colour, opacity: Math.round(settings.opacity * 100) / 100 },
        border: { style: 'solid', colour: '#3b3226', width: borderW },
        z: 0,
      }));
      const pins: PinItem[] = r.sites.map((st) => ({ id: `hxs${tag}.${st.col}_${st.row}`, layer: ids.get('hexSites')!, x: st.x, y: st.y, glyph: SITE_GLYPH[st.kind], tier: 4 }));
      await replaceVectors(editor, 'shapes', shapes, isHexId, label);
      await replaceVectors(editor, 'pins', pins, isHexId, label);
      const record: HexcrawlRecord = { settings, hexPx: geom.pxPerSquare, counts: r.counts, sites: r.sites.map((st, i) => ({ pinId: pins[i].id, kind: st.kind, col: st.col, row: st.row })) };
      await setLayerParams(editor, ids.get('hexTerrain')!, { hexcrawl: record }, label);
      const top = HEX_TERRAINS.filter((t) => r.counts[t] > 0)
        .sort((a, b) => r.counts[b] - r.counts[a])
        .slice(0, 3)
        .map((t) => `${r.counts[t]} ${HEX_TERRAIN_INFO[t].label.toLowerCase()}`)
        .join(', ');
      out = { applied: true, message: `Laid ${r.hexes.length} hexes (${top}) and ${r.sites.length} sites`, hexes: r.hexes.length, sites: r.sites.length, counts: r.counts };
    });
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
  editor.notify(out.message, 'success');
  return out;
}
