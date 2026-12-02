/** Plan 12 S13: write the sea chart onto an atlas map as ONE undo step "Sea chart":
 *
 *   Soundings    labels    small depth numbers on the sea, "Shoal" notes, current speeds ("1½ kn");
 *                          params.seachart = { settings, counts, ports }
 *   Currents     paths     thin arrowed streamlines
 *   Ports        pins      sheltered-bay ports (port glyph, tier 3; no names - S6 rule)
 *   Port names   labels    the ports' names
 *   Reefs        stamps    ink-reef procedural props (gen:ink-reef:<1..8>) on shoals and shallows
 *   Chart rose   overlays  the built-in compass rose + 16 rhumb lines on the open sea (`rose`)
 *
 * Layers are found by `params.worldgenKind` ('seaSoundings', 'seaCurrents', 'seaPorts',
 * 'seaPortNames', 'seaReefs', 'seaRose'). Ids are `sx<d|n|k|c|p|P|r|o><seed36>.<ref>`: a re-run
 * replaces only those; hand-made items stay. */
import type { Editor } from '../../Editor';
import { propAssetId } from '../../assets/generatedPropIds';
import type { LabelItem } from '../../document/labels';
import type { PlacedObject } from '../../document/objects';
import type { CompassItem, OverlayItem, WindroseItem } from '../../document/overlays';
import type { PinItem } from '../../document/pins';
import type { PathItem } from '../../document/vector';
import type { CrawlGrid } from './crawlCommon';
import { asOneStep, crawlGridFor, ensureKindLayers, kindLayer, labelStyle, lockedMessage, pxScale, removeVectors, replaceObjects, replaceVectors, setLayerParams, type KindLayerSpec } from './kindsWriter';
import { buildSeachart, normalizeSeachart, SEACHART_DEFAULTS, type SeachartSettings } from './seachart';

export const SEACHART_LABEL = 'Sea chart';
export const SEACHART_REMOVE_LABEL = 'Remove sea chart';

export const SEACHART_LAYERS: Record<'seaCurrents' | 'seaReefs' | 'seaPorts' | 'seaSoundings' | 'seaPortNames', KindLayerSpec> = {
  seaCurrents: { kind: 'paths', name: 'Currents' },
  seaReefs: { kind: 'stamps', name: 'Reefs' },
  seaPorts: { kind: 'pins', name: 'Ports', params: { colour: '#2c4a63', glyph: 'port' } },
  seaSoundings: { kind: 'labels', name: 'Soundings' },
  seaPortNames: { kind: 'labels', name: 'Port names' },
};
export const SEACHART_ROSE_LAYER: Record<'seaRose', KindLayerSpec> = { seaRose: { kind: 'overlays', name: 'Chart rose' } };

const isSeaId = (id: string) => /^sx[dnkcpPro][0-9a-z]+\./.test(id);

export interface SeachartRecord {
  settings: SeachartSettings;
  counts: { soundings: number; shoals: number; currents: number; ports: number; reefs: number; rose: boolean };
  ports: Array<{ pinId: string; labelId: string; name: string; shelter: number }>;
  currents: Array<{ pathId: string; knots: number }>;
}

export interface SeachartOutcome {
  applied: boolean;
  message: string;
  counts?: SeachartRecord['counts'];
}

export function seachartRecordOf(editor: Editor): SeachartRecord | null {
  const rec = kindLayer(editor, 'seaSoundings', 'labels')?.params.seachart;
  return rec && typeof rec === 'object' && (rec as SeachartRecord).counts ? (rec as SeachartRecord) : null;
}

export interface SeachartOptions {
  settings?: Partial<SeachartSettings>;
  /** Test seam: run on this grid instead of reading the map. */
  grid?: CrawlGrid;
}

export async function generateSeachart(editor: Editor, opts: SeachartOptions = {}): Promise<SeachartOutcome> {
  const fail = (message: string): SeachartOutcome => {
    editor.notify(message, 'warning');
    return { applied: false, message };
  };
  if (editor.doc.mode !== 'atlas') return fail('The sea chart draws on atlas maps.');
  const prev = seachartRecordOf(editor)?.settings;
  const given = Object.fromEntries(Object.entries(opts.settings ?? {}).filter(([, v]) => v !== undefined));
  const settings = normalizeSeachart({ ...SEACHART_DEFAULTS, ...(prev ?? {}), ...given });
  const locked = lockedMessage(editor, [...Object.keys(SEACHART_LAYERS), 'seaRose'], 'chart the sea again');
  if (locked) return fail(locked);
  const label = SEACHART_LABEL;
  let out: SeachartOutcome = { applied: false, message: '' };
  try {
    await asOneStep(editor, label, async () => {
      const grid = opts.grid ?? (await crawlGridFor(editor));
      let sea = 0;
      for (let i = 0; i < grid.land.length; i++) if (grid.land[i] === 0) sea++;
      if (sea < grid.land.length * 0.02) throw new Error('There is no sea on this map to chart.');
      const r = buildSeachart(grid, settings);
      const ids = await ensureKindLayers(editor, SEACHART_LAYERS, label);
      if (r.rose) for (const [k, v] of await ensureKindLayers(editor, SEACHART_ROSE_LAYER, label)) ids.set(k, v);
      const tag = (settings.seed >>> 0).toString(36);
      const id = (p: string, ref: string | number) => `sx${p}${tag}.${ref}`;
      const s = pxScale(editor);
      const canvas = editor.doc.canvas;
      const longEdge = Math.max(canvas.width, canvas.height);
      const ink = '#2c4a63';

      const soundStyle = labelStyle(editor, 'water', Math.max(6, Math.min(r.spacing * 0.32, 22 * s)), ink);
      const noteStyle = labelStyle(editor, 'water', Math.max(7, 26 * s), ink);
      const labels: LabelItem[] = [];
      r.soundings.forEach((so, i) => labels.push({ ...soundStyle, id: id('d', i), layer: ids.get('seaSoundings')!, text: String(so.depth), x: so.x, y: so.y, outline: null, glow: null, shadow: null, opacity: 0.85 }));
      r.shoalNotes.forEach((n, i) => labels.push({ ...noteStyle, id: id('n', i), layer: ids.get('seaSoundings')!, text: 'Shoal', x: n.x, y: n.y, outline: null, glow: null, shadow: null, letterSpacing: 0.08 }));
      r.currents.forEach((c, i) => labels.push({ ...noteStyle, id: id('k', i), layer: ids.get('seaSoundings')!, text: c.text, x: c.labelAt.x, y: c.labelAt.y, outline: null, glow: null, shadow: null }));

      const paths: PathItem[] = r.currents.map((c, i) => ({ id: id('c', i), layer: ids.get('seaCurrents')!, points: c.points, style: 'arrows', colour: ink, width: Math.round(Math.max(1.5, 5 * s) * 10) / 10, opacity: 0.8, z: 0 }));

      const pins: PinItem[] = r.ports.map((p, i) => ({ id: id('p', i), layer: ids.get('seaPorts')!, x: p.x, y: p.y, glyph: 'port', tier: 3 }));
      const portStyle = labelStyle(editor, 'town', 34 * s);
      const portNames: LabelItem[] = r.ports.map((p, i) => ({ ...portStyle, id: id('P', i), layer: ids.get('seaPortNames')!, text: p.name, x: p.x, y: Math.round((p.y + 40 * s) * 10) / 10 }));

      const reefPx = Math.min(r.spacing * 1.2, (160 * longEdge) / 1920);
      const reefs: PlacedObject[] = r.reefs.map((f, i) => ({ id: id('r', i), asset: propAssetId('ink-reef', f.variant), x: f.x, y: f.y, ...(f.rot ? { rot: f.rot } : {}), scale: Math.round((reefPx / 160) * 1000) / 1000, shadow: null }));

      const overlays: OverlayItem[] = [];
      if (r.rose) {
        const size = Math.round(longEdge * 0.09);
        const rhumb: WindroseItem = { id: id('o', 'w'), layer: ids.get('seaRose')!, kind: 'windrose', x: r.rose.x, y: r.rose.y, colour: '#5a4630', lineWidth: Math.round(Math.max(1, 2 * s) * 10) / 10, divisions: 16, innerRadius: Math.round(size * 0.55), outerRadius: Math.round(longEdge * 1.5), fadeOut: 0.6, opacity: 0.45 };
        const compass: CompassItem = { id: id('o', 'c'), layer: ids.get('seaRose')!, kind: 'compass', x: r.rose.x, y: r.rose.y, size, assetId: null, tint: '#ffffff', z: 1 };
        overlays.push(rhumb, compass);
      }

      await replaceVectors(editor, 'paths', paths, isSeaId, label);
      await replaceVectors(editor, 'pins', pins, isSeaId, label);
      await replaceVectors(editor, 'labels', [...labels, ...portNames], isSeaId, label);
      await replaceVectors(editor, 'overlays', overlays, isSeaId, label);
      await replaceObjects(editor, ids.get('seaReefs')!, reefs, isSeaId, label);
      const counts: SeachartRecord['counts'] = { soundings: r.soundings.length, shoals: r.shoalNotes.length, currents: r.currents.length, ports: r.ports.length, reefs: r.reefs.length, rose: !!r.rose };
      const record: SeachartRecord = {
        settings,
        counts,
        ports: r.ports.map((p, i) => ({ pinId: pins[i].id, labelId: portNames[i].id, name: p.name, shelter: p.shelter })),
        currents: r.currents.map((c, i) => ({ pathId: paths[i].id, knots: c.knots })),
      };
      await setLayerParams(editor, ids.get('seaSoundings')!, { seachart: record }, label);
      out = { applied: true, message: `Charted ${counts.soundings} soundings, ${counts.currents} currents, ${counts.ports} ports and ${counts.reefs} reefs`, counts };
    });
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
  editor.notify(out.message, 'success');
  return out;
}

/** Remove every generated chart item and the record (one undo step). */
export async function removeSeachart(editor: Editor): Promise<boolean> {
  const soundings = kindLayer(editor, 'seaSoundings', 'labels');
  const reefs = kindLayer(editor, 'seaReefs', 'stamps');
  if (!soundings?.params.seachart && !(['pins', 'paths', 'labels', 'overlays'] as const).some((c) => (editor.doc[c] as ReadonlyArray<{ id: string }>).some((it) => isSeaId(it.id)))) return false;
  await asOneStep(editor, SEACHART_REMOVE_LABEL, async () => {
    await removeVectors(editor, ['pins', 'paths', 'labels', 'overlays'], isSeaId, SEACHART_REMOVE_LABEL);
    if (reefs) await replaceObjects(editor, reefs.id, [], isSeaId, SEACHART_REMOVE_LABEL);
    if (soundings) await setLayerParams(editor, soundings.id, { seachart: undefined }, SEACHART_REMOVE_LABEL);
  });
  return true;
}
