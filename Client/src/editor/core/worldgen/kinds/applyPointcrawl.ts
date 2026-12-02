/** Plan 12 S13: write the point-crawl onto an atlas map as ONE undo step "Point-crawl":
 *
 *   Sites          pins    visible   one pin per site, glyph by kind, tier 4 (no names - S6 rule);
 *                                    params.pointcrawl = the graph { settings, nodes, edges, ... }
 *   Trails         paths   visible   one dashed ink path per trail
 *   Site names     labels  visible   each site's name under its pin
 *   Travel times   labels  visible   "6 h" / "1 day" at each trail's middle
 *
 * Layers are found by `params.worldgenKind` ('pcSites' / 'pcTrails' / 'pcNames' / 'pcTimes'). Ids are
 * `pcn<seed36>.<i>` (pins), `pct<seed36>.<a>_<b>` (paths), `pcL<seed36>.<i>` (names), `pcT<seed36>.<a>_<b>`
 * (times): a re-run replaces only those; hand-made items stay. No document schema change - the graph
 * lives in the Sites layer's params (what `pointcrawl.info` reads). */
import type { Editor } from '../../Editor';
import type { LabelItem } from '../../document/labels';
import type { PinGlyph, PinItem } from '../../document/pins';
import type { PathItem } from '../../document/vector';
import type { CrawlGrid } from './crawlCommon';
import { asOneStep, crawlGridFor, ensureKindLayers, kindLayer, labelStyle, lockedMessage, pxScale, removeVectors, replaceVectors, setLayerParams, type KindLayerSpec } from './kindsWriter';
import { buildPointcrawl, normalizePointcrawl, POINTCRAWL_DEFAULTS, type PointcrawlKind, type PointcrawlSettings } from './pointcrawl';

export const POINTCRAWL_LABEL = 'Point-crawl';
export const POINTCRAWL_REMOVE_LABEL = 'Remove point-crawl';

export const POINTCRAWL_LAYERS: Record<'pcTrails' | 'pcSites' | 'pcNames' | 'pcTimes', KindLayerSpec> = {
  pcTrails: { kind: 'paths', name: 'Trails' },
  pcSites: { kind: 'pins', name: 'Sites', params: { colour: '#5a3a22', glyph: 'pin' } },
  pcNames: { kind: 'labels', name: 'Site names' },
  pcTimes: { kind: 'labels', name: 'Travel times' },
};

const isPcId = (id: string) => /^pc[ntLT][0-9a-z]+\./.test(id);

const GLYPH: Record<PointcrawlKind, PinGlyph> = {
  town: 'town',
  village: 'town',
  ruin: 'ruins',
  dungeon: 'dungeon',
  lair: 'skull',
  shrine: 'temple',
  tower: 'tower',
  camp: 'camp',
  cave: 'cave',
};

export interface PointcrawlRecord {
  settings: PointcrawlSettings;
  milesPerPx: number;
  scaleAssumed: boolean;
  nodes: Array<{ id: string; kind: PointcrawlKind; name: string; x: number; y: number; labelId: string }>;
  edges: Array<{ a: string; b: string; hours: number; miles: number; text: string; pathId: string; labelId: string }>;
}

export interface PointcrawlOutcome {
  applied: boolean;
  message: string;
  sites: number;
  trails: number;
}

export function pointcrawlRecordOf(editor: Editor): PointcrawlRecord | null {
  const rec = kindLayer(editor, 'pcSites', 'pins')?.params.pointcrawl;
  return rec && typeof rec === 'object' && Array.isArray((rec as PointcrawlRecord).nodes) ? (rec as PointcrawlRecord) : null;
}

export interface PointcrawlOptions {
  settings?: Partial<PointcrawlSettings>;
  /** Test seam: run on this grid instead of reading the map. */
  grid?: CrawlGrid;
}

export async function generatePointcrawl(editor: Editor, opts: PointcrawlOptions = {}): Promise<PointcrawlOutcome> {
  const fail = (message: string): PointcrawlOutcome => {
    editor.notify(message, 'warning');
    return { applied: false, message, sites: 0, trails: 0 };
  };
  if (editor.doc.mode !== 'atlas') return fail('The point-crawl draws on atlas maps.');
  const prev = pointcrawlRecordOf(editor)?.settings;
  const given = Object.fromEntries(Object.entries(opts.settings ?? {}).filter(([, v]) => v !== undefined));
  const settings = normalizePointcrawl({ ...POINTCRAWL_DEFAULTS, ...(prev ?? {}), ...given });
  const locked = lockedMessage(editor, Object.keys(POINTCRAWL_LAYERS), 'lay the point-crawl again');
  if (locked) return fail(locked);
  const label = POINTCRAWL_LABEL;
  let out: PointcrawlOutcome = { applied: false, message: '', sites: 0, trails: 0 };
  try {
    await asOneStep(editor, label, async () => {
      const grid = opts.grid ?? (await crawlGridFor(editor));
      const r = buildPointcrawl(grid, settings);
      if (r.nodes.length < 2) throw new Error('There is no room for a point-crawl on this map.');
      const ids = await ensureKindLayers(editor, POINTCRAWL_LAYERS, label);
      const tag = (settings.seed >>> 0).toString(36);
      const s = pxScale(editor);
      const pinId = (i: number) => `pcn${tag}.${i}`;
      const nameId = (i: number) => `pcL${tag}.${i}`;
      const pathId = (a: number, b: number) => `pct${tag}.${a}_${b}`;
      const timeId = (a: number, b: number) => `pcT${tag}.${a}_${b}`;
      const pins: PinItem[] = r.nodes.map((n, i) => ({ id: pinId(i), layer: ids.get('pcSites')!, x: n.x, y: n.y, glyph: GLYPH[n.kind], tier: 4 }));
      const paths: PathItem[] = r.edges.map((e) => ({ id: pathId(e.a, e.b), layer: ids.get('pcTrails')!, points: e.points, style: 'dashed', colour: '#3b2a1a', width: Math.round(Math.max(1.5, 4 * s) * 10) / 10, z: 0 }));
      const nameStyle = labelStyle(editor, 'town', 30 * s);
      const timeStyle = labelStyle(editor, 'town', 20 * s, '#4a3520');
      const outline = { colour: '#f3ead2', width: Math.round(3 * s * 10) / 10, opacity: 0.85 };
      const names: LabelItem[] = r.nodes.map((n, i) => ({ ...nameStyle, id: nameId(i), layer: ids.get('pcNames')!, text: n.name, x: n.x, y: Math.round((n.y + 34 * s) * 10) / 10, outline }));
      const times: LabelItem[] = r.edges.map((e) => ({ ...timeStyle, id: timeId(e.a, e.b), layer: ids.get('pcTimes')!, text: e.text, x: e.mid.x, y: e.mid.y, outline }));
      await replaceVectors(editor, 'paths', paths, isPcId, label);
      await replaceVectors(editor, 'pins', pins, isPcId, label);
      await replaceVectors(editor, 'labels', [...names, ...times], isPcId, label);
      const record: PointcrawlRecord = {
        settings,
        milesPerPx: r.milesPerPx,
        scaleAssumed: r.scaleAssumed,
        nodes: r.nodes.map((n, i) => ({ id: pinId(i), kind: n.kind, name: n.name, x: n.x, y: n.y, labelId: nameId(i) })),
        edges: r.edges.map((e) => ({ a: pinId(e.a), b: pinId(e.b), hours: e.hours, miles: e.miles, text: e.text, pathId: pathId(e.a, e.b), labelId: timeId(e.a, e.b) })),
      };
      await setLayerParams(editor, ids.get('pcSites')!, { pointcrawl: record }, label);
      out = { applied: true, message: `Laid ${r.nodes.length} sites and ${r.edges.length} trails${r.scaleAssumed ? ' (no map scale - assumed 240 miles across)' : ''}`, sites: r.nodes.length, trails: r.edges.length };
    });
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
  editor.notify(out.message, 'success');
  return out;
}

/** Remove every generated site, trail and label and the graph (one undo step). */
export async function removePointcrawl(editor: Editor): Promise<boolean> {
  const layer = kindLayer(editor, 'pcSites', 'pins');
  const any = ['pins', 'paths', 'labels'].some((c) => (editor.doc[c as 'pins'] as ReadonlyArray<{ id: string }>).some((it) => isPcId(it.id)));
  if (!any && !layer?.params.pointcrawl) return false;
  await asOneStep(editor, POINTCRAWL_REMOVE_LABEL, async () => {
    await removeVectors(editor, ['pins', 'paths', 'labels'], isPcId, POINTCRAWL_REMOVE_LABEL);
    if (layer) await setLayerParams(editor, layer.id, { pointcrawl: undefined }, POINTCRAWL_REMOVE_LABEL);
  });
  return true;
}
