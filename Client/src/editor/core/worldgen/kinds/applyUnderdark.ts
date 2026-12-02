/** Plan 12 S13: the Underdark generator on an atlas map. Runs `buildUnderdark` and writes it as ONE
 * undo step "Generate Underdark":
 *
 *   land mask        the TUNNELS AND CHAMBERS are land (rock is "sea", which the Black & White
 *                    theme draws as solid ink); the whole land raster is replaced
 *   freshwater mask  the underground lakes (replaced)
 *   Fungus forests   regions  visible    one territory per forest, named
 *   Underdark sites  pins     visible    drow city, duergar hold, ... (lairs are GM-only pins);
 *                                        pins carry no names. The record lives in this layer's
 *                                        `params.underdark` ({settings, sites, stats, chambers})
 *   Underdark site names   labels  visible   names of the non-lair sites
 *   Underdark lair names   labels  GM-only   names of the lairs (so a label never leaks one)
 *   Chamber names    labels   visible
 *
 * Layers are found by `params.worldgenKind` ('udForests', 'udSites', 'udSiteNames', 'udLairNames',
 * 'udChamberNames'). Vector ids are `ud<part><seed36>.<ref>`, so a re-run replaces only what it
 * made; hand-made items on those layers stay. The theme is left alone (the New map recipe sets
 * Black & White). */
import type { Editor } from '../../Editor';
import { allLayers } from '../../document/createDocument';
import { ensureFreshwaterLayer } from '../../document/freshwater';
import type { LabelItem } from '../../document/labels';
import type { PinGlyph, PinItem, PinTier } from '../../document/pins';
import type { RegionItem } from '../../document/vector';
import { landLayerId } from '../../procgen/applyLandmass';
import { asOneStep, ensureKindLayers, kindLayer, labelStyle, lockedMessage, pxScale, replaceVectors, setLayerParams, type KindLayerSpec } from './kindsWriter';
import {
  buildUnderdark,
  normalizeUnderdark,
  UNDERDARK_DEFAULTS,
  underdarkMaskTile,
  underdarkSummary,
  underdarkTileKeys,
  type UnderdarkRecord,
  type UnderdarkResult,
  type UnderdarkSettings,
  type UnderdarkSiteKind,
} from './underdark';

export const UNDERDARK_LABEL = 'Generate Underdark';

export type UnderdarkLayerKey = 'udForests' | 'udSites' | 'udSiteNames' | 'udLairNames' | 'udChamberNames';

/** In creation order (each new layer goes on top of its group). */
export const UNDERDARK_LAYERS: Record<UnderdarkLayerKey, KindLayerSpec> = {
  udForests: { kind: 'regions', name: 'Fungus forests', params: {} },
  udSites: { kind: 'pins', name: 'Underdark sites', params: { colour: '#6b4fa0', glyph: 'cave' } },
  udChamberNames: { kind: 'labels', name: 'Chamber names', params: {} },
  udSiteNames: { kind: 'labels', name: 'Underdark site names', params: {} },
  udLairNames: { kind: 'labels', name: 'Underdark lair names', params: {}, gmOnly: true },
};

export const UNDERDARK_PREFIX = { forest: 'udf', site: 'uds', siteName: 'udn', chamber: 'udc' } as const;
const isUnderdarkId = (id: string): boolean => /^ud[fsnc][0-9a-z]+\./.test(id);

const SITE_GLYPH: Record<UnderdarkSiteKind, PinGlyph> = {
  'drow-city': 'city',
  'duergar-hold': 'castle',
  'myconid-colony': 'camp',
  'aboleth-lake': 'skull',
  'surface-passage': 'cave',
  sinkhole: 'cave',
  'dwarven-gate': 'ruins',
  'beholder-lair': 'skull',
};
const SITE_TIER: Record<UnderdarkSiteKind, PinTier> = {
  'drow-city': 2,
  'duergar-hold': 3,
  'myconid-colony': 3,
  'aboleth-lake': 3,
  'surface-passage': 3,
  sinkhole: 4,
  'dwarven-gate': 4,
  'beholder-lair': 3,
};

export interface UnderdarkOutcome {
  applied: boolean;
  message: string;
  counts: { chambers: number; lakes: number; forests: number; sites: number };
  ms: number;
}

export interface GenerateUnderdarkOptions {
  settings?: Partial<UnderdarkSettings>;
  label?: string;
}

const zero = () => ({ chambers: 0, lakes: 0, forests: 0, sites: 0 });

/** The record of the last run (the Sites layer's `params.underdark`), or null. */
export function underdarkRecordOf(editor: Editor): UnderdarkRecord | null {
  const raw = kindLayer(editor, 'udSites', 'pins')?.params.underdark as Partial<UnderdarkRecord> | undefined;
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.sites) || !raw.stats) return null;
  return { settings: normalizeUnderdark(raw.settings), sites: raw.sites, stats: raw.stats, ...(Array.isArray(raw.chambers) ? { chambers: raw.chambers } : {}) };
}

/** The grid width for a map: ~12 image px a cell, 96..384. */
export function underdarkGridW(width: number): number {
  return Math.max(96, Math.min(384, Math.round(width / 12)));
}

/** Generate the Underdark and write it (ONE undo step). Omitted settings keep the last run's. */
export async function generateUnderdark(editor: Editor, opts: GenerateUnderdarkOptions = {}): Promise<UnderdarkOutcome> {
  const t0 = performance.now();
  const fail = (message: string): UnderdarkOutcome => {
    editor.notify(message, 'warning');
    return { applied: false, message, counts: zero(), ms: performance.now() - t0 };
  };
  if (editor.doc.mode !== 'atlas') return fail('The Underdark generator draws on atlas maps.');
  const lid = landLayerId(editor);
  if (!lid) return fail('This map has no land layer to carve the caverns into.');
  const landLayer = allLayers(editor.doc).find((l) => l.id === lid);
  if (landLayer?.locked) return fail(`"${landLayer.name}" is locked - unlock it to carve the Underdark.`);
  const locked = lockedMessage(editor, Object.keys(UNDERDARK_LAYERS), 'generate the Underdark again');
  if (locked) return fail(locked);
  const prev = underdarkRecordOf(editor);
  const given = Object.fromEntries(Object.entries(opts.settings ?? {}).filter(([, v]) => v !== undefined)) as Partial<UnderdarkSettings>;
  const settings = normalizeUnderdark({ ...UNDERDARK_DEFAULTS, ...(prev?.settings ?? {}), ...given });
  const label = opts.label ?? UNDERDARK_LABEL;
  const { width, height } = editor.doc.canvas;
  const result = buildUnderdark({ width, height, gridW: underdarkGridW(width) }, settings);
  try {
    await asOneStep(editor, label, () => writeUnderdark(editor, result, label));
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
  const message = `Carved ${underdarkSummary(result)}`;
  editor.notify(message, 'success');
  return { applied: true, message, counts: { chambers: result.stats.chambers, lakes: result.stats.lakes, forests: result.stats.forests, sites: result.stats.sites }, ms: performance.now() - t0 };
}

async function writeMask(editor: Editor, layerId: string, r: UnderdarkResult, field: 'land' | 'lake', label: string): Promise<void> {
  const st = editor.rasterFor(layerId);
  const g = { width: r.width, height: r.height, scale: st.scale, tileSize: st.tileSize };
  const ok = await editor.editRaster(layerId, label, (s) => {
    for (const k of [...s.keys()]) s.replaceTile(k, null);
    for (const k of underdarkTileKeys(g)) {
      const t = underdarkMaskTile(r, field, g, k);
      if (t) s.replaceTile(k, t);
    }
  });
  if (!ok) throw new Error(`Could not write the ${field === 'land' ? 'caverns' : 'lakes'}.`);
}

async function writeUnderdark(editor: Editor, r: UnderdarkResult, label: string): Promise<void> {
  const prevActive = editor.activeLayer?.id ?? null;
  // rasters: floor = land, lakes = freshwater
  await writeMask(editor, landLayerId(editor)!, r, 'land', label);
  const fid = await ensureFreshwaterLayer(editor);
  await writeMask(editor, fid, r, 'lake', label);

  const ids = await ensureKindLayers(editor, UNDERDARK_LAYERS, label);
  const L = (k: UnderdarkLayerKey) => ids.get(k)!;
  const s = pxScale(editor);
  const tag = (r.settings.seed >>> 0).toString(36);
  const id = (p: keyof typeof UNDERDARK_PREFIX, ref: string) => `${UNDERDARK_PREFIX[p]}${tag}.${ref}`;

  const regions: RegionItem[] = r.forests.map((f) => ({ id: id('forest', f.ref), layer: L('udForests'), points: f.outline, name: f.name, colour: '#8e6cc4', borderWidth: Math.round(1.5 * s * 10) / 10, borderStyle: 'dash', innerOpacity: 0.35, smoothing: 0.5 }));
  const pins: PinItem[] = r.sites.map((st) => ({ id: id('site', st.ref), layer: L('udSites'), x: st.x, y: st.y, glyph: SITE_GLYPH[st.kind], tier: SITE_TIER[st.kind], ...(st.gmOnly ? { gmOnly: true } : {}) }));
  const ink = '#f2efe6';
  const halo = { colour: '#111111', width: Math.round(2 * s * 10) / 10, opacity: 0.9 };
  const labels: LabelItem[] = [];
  const siteStyle = labelStyle(editor, 'town', 26 * s, ink);
  for (const st of r.sites)
    labels.push({ ...siteStyle, id: id('siteName', st.ref), layer: st.gmOnly ? L('udLairNames') : L('udSiteNames'), text: st.name, x: st.x, y: Math.round((st.y + 34 * s) * 10) / 10, outline: halo } as LabelItem);
  const chamberStyle = labelStyle(editor, 'region', 34 * s, ink);
  const siteCells = new Set(r.sites.map((st) => st.cell));
  for (const c of r.chambers) {
    if (c.area < 12 || siteCells.has(c.cell)) continue;
    labels.push({ ...chamberStyle, id: id('chamber', c.ref), layer: L('udChamberNames'), text: c.name, x: c.x, y: c.y, letterSpacing: 0.08, outline: halo } as LabelItem);
  }
  const forestStyle = labelStyle(editor, 'terrain', 22 * s, '#d9c8f2');
  for (const f of r.forests) labels.push({ ...forestStyle, id: id('chamber', f.ref), layer: L('udChamberNames'), text: f.name, x: f.x, y: Math.round((f.y - 30 * s) * 10) / 10, outline: halo } as LabelItem);

  await replaceVectors(editor, 'regions', regions, isUnderdarkId, label);
  await replaceVectors(editor, 'pins', pins, isUnderdarkId, label);
  await replaceVectors(editor, 'labels', labels, isUnderdarkId, label);

  const record: UnderdarkRecord = {
    settings: r.settings,
    sites: r.sites.map((st) => ({ kind: st.kind, name: st.name, x: st.x, y: st.y, why: st.why, pinId: id('site', st.ref) })),
    stats: r.stats,
    chambers: r.chambers.map((c) => ({ name: c.name, x: c.x, y: c.y, ...(c.lake ? { lake: true } : {}), ...(c.fungus ? { fungus: true } : {}) })),
  };
  await setLayerParams(editor, L('udSites'), { underdark: record }, label);
  if (prevActive && allLayers(editor.doc).some((l) => l.id === prevActive)) editor.setActiveLayer(prevActive);
}
