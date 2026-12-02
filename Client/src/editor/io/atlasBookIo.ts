/** F21 atlas book (Plan 12 S11): a printed atlas of the whole world in ONE PDF.
 *
 * The server owns the book (services/atlas_book.py): which maps, in what order (hero first, each
 * map followed by its detail maps), the published renders, the index of places and the pages.
 * This side only adds what needs the editor's code:
 *  - each map's **legend** - `buildLegend` over the map's document (the player-filtered one from
 *    the server for a players' copy, so a GM-only name can't reach the key), faction colours
 *    resolved live, drawn by `renderLegendPng` in the parchment style;
 *  - **map views** of the open map, when it has a generated climate: the climate classes, biomes,
 *    temperature and rainfall data maps (`paintDataMap`, the same pixels the Climate view draws)
 *    with their keys. Other maps' views would need their worlds rebuilt, so they are not offered.
 * Nothing here writes a document. */
import type { Editor } from '../core/Editor';
import { getMapProject } from '../../api/resources/mapProjects';
import { getAtlasBookPlan, getPlayerProject, resolveAtlasLinks, type AtlasBookPlanItem } from '../../api/resources/atlas';
import { createAtlasBook, type ApiAtlasBook } from '../../api/resources/exportJobs';
import { apiUrl } from '../../api/client';
import { migrate } from '../core/document/migrate';
import type { MapProjectDoc } from '../core/document/types';
import { territoryColour, type ResolvedEntity } from '../core/atlas/links';
import { buildLegend, type LegendEntry, type LegendModel } from '../core/legend/legend';
import { renderLegendPng } from './legendImage';
import { climateFieldsFor } from '../core/worldgen/climateFieldsCache';
import { normalizeWorldgen } from '../core/worldgen/record';
import { legendFor, paintDataMap, rampColour, type Legend } from '../core/view/climateOverlay';
import type { DataMode } from '../core/view/mapView';
import { safeFileName, saveUrlAs } from '../../desktop/shell';

export type BookPaper = 'a4' | 'a3' | 'letter';

export interface BookSpec {
  title: string;
  subtitle: string;
  /** A players' copy: player renders, player-filtered legends and index. */
  player: boolean;
  paper: BookPaper;
  index: boolean;
  legends: boolean;
  /** The open map's climate / biome data maps as extra pages. */
  views: boolean;
}

export interface BookProgress {
  message: string;
  /** 0..1 */
  progress: number;
}

export function defaultBookSpec(worldName: string): BookSpec {
  return { title: worldName ? `${worldName} Atlas` : 'Atlas', subtitle: '', player: true, paper: 'a4', index: true, legends: true, views: true };
}

/** Views offered for the open map (empty without a generated climate). */
export const BOOK_VIEWS: ReadonlyArray<{ mode: DataMode; title: string }> = [
  { mode: 'koppen', title: 'Climate' },
  { mode: 'biomes', title: 'Biomes' },
  { mode: 'temperature', title: 'Temperature' },
  { mode: 'rainfall', title: 'Rainfall' },
];

export function bookViewsAvailable(editor: Editor): boolean {
  return !!normalizeWorldgen(editor.doc.worldgen)?.climate;
}

async function blobBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function rgbaPngBase64(rgba: Uint8ClampedArray<ArrayBuffer>, w: number, h: number): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No 2D canvas available');
  ctx.putImageData(new ImageData(rgba, w, h), 0, 0);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!blob) throw new Error('Could not encode a view');
  return blobBase64(blob);
}

/** Faction colours for a document's territories (live, like the editor and the viewer draw them). */
async function regionColours(worldId: string, doc: MapProjectDoc, player: boolean) {
  const ids = [...new Set((doc.regions ?? []).map((r) => r.factionId).filter((x): x is string => !!x))];
  const byId = new Map<string, ResolvedEntity>();
  if (ids.length) {
    try {
      for (const e of await resolveAtlasLinks(worldId, ids.map((id) => ({ type: 'faction' as const, id })), { player })) byId.set(e.id.toLowerCase(), e);
    } catch {
      // Colours fall back to the territory's own / the hashed faction colour.
    }
  }
  return (r: { colour: string; factionId?: string }) => territoryColour(r, r.factionId ? byId.get(r.factionId.toLowerCase()) : undefined);
}

async function documentFor(item: AtlasBookPlanItem, player: boolean): Promise<MapProjectDoc> {
  const raw = player ? (await getPlayerProject(item.id)).document : (await getMapProject(item.id)).document;
  return migrate(raw);
}

/** A climate legend (ramp or swatches) as a LegendModel the parchment renderer draws. */
export function climateLegendModel(legend: Legend): LegendModel {
  const entries: LegendEntry[] = [];
  if (legend.swatches) {
    for (const s of legend.swatches.slice(0, 14)) {
      entries.push({ id: `sw-${s.label}`, label: s.pct !== undefined ? `${s.label} · ${Math.round(s.pct * 100) / 100}%` : s.label, swatch: { kind: 'fill', colour: s.colour } });
    }
  } else if (legend.ramp) {
    for (const t of legend.ramp.ticks) {
      const lo = legend.ramp.ticks[0];
      const hi = legend.ramp.ticks[legend.ramp.ticks.length - 1];
      const rgb = rampColour(legend.ramp.stops, hi === lo ? 0 : (t - lo) / (hi - lo));
      const hex = `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
      entries.push({ id: `tick-${t}`, label: `${t}${legend.ramp.unit ? ` ${legend.ramp.unit}` : ''}`, swatch: { kind: 'fill', colour: hex } });
    }
  }
  const title = legend.title;
  return { sections: [{ id: 'other', title, entries }], empty: entries.length === 0, key: `climate:${title}:${entries.length}` };
}

async function viewPages(editor: Editor, onProgress: (p: BookProgress) => void, signal?: AbortSignal) {
  const fields = await climateFieldsFor(editor);
  if (!fields) return [];
  const rec = normalizeWorldgen(editor.doc.worldgen)?.climate ?? null;
  const shares = rec ? { biomes: rec.biomes, koppen: rec.koppen } : {};
  const out: Array<{ project_id: string; title: string; overlay_png: string; opacity: number; legend_png?: string }> = [];
  for (const [i, v] of BOOK_VIEWS.entries()) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    onProgress({ message: `Drawing the ${v.title.toLowerCase()} view…`, progress: 0.55 + (i / BOOK_VIEWS.length) * 0.15 });
    const pre = paintDataMap(fields, v.mode);
    if (!pre) continue;
    // paintDataMap is premultiplied; a PNG / ImageData is straight alpha.
    const rgba = new Uint8ClampedArray(pre.length);
    for (let k = 0; k < pre.length; k += 4) {
      const a = pre[k + 3];
      if (!a) continue;
      rgba[k] = Math.min(255, Math.round((pre[k] * 255) / a));
      rgba[k + 1] = Math.min(255, Math.round((pre[k + 1] * 255) / a));
      rgba[k + 2] = Math.min(255, Math.round((pre[k + 2] * 255) / a));
      rgba[k + 3] = a;
    }
    const legend = legendFor(v.mode, 'annual', 'off', shares);
    out.push({
      project_id: editor.projectId,
      title: v.title,
      overlay_png: await rgbaPngBase64(rgba, fields.w, fields.h),
      opacity: 0.85,
      ...(legend ? { legend_png: await blobBase64(await renderLegendPng(climateLegendModel(legend), { theme: 'parchment', scale: 2 })) } : {}),
    });
  }
  return out;
}

/** Build the book on the server and return it (does not download). */
export async function makeAtlasBook(editor: Editor, worldId: string, spec: BookSpec, onProgress: (p: BookProgress) => void, signal?: AbortSignal): Promise<ApiAtlasBook> {
  onProgress({ message: 'Finding every map of the world…', progress: 0.02 });
  const plan = (await getAtlasBookPlan(worldId, { player: spec.player })).filter((m) => m.has_render);
  if (!plan.length) throw new Error(spec.player ? 'No map has a players’ render yet - publish a map first.' : 'No map is published yet - publish a map first.');
  const maps: Array<{ project_id: string; legend_png?: string }> = [];
  for (const [i, item] of plan.entries()) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    onProgress({ message: `Legend for ${item.name}…`, progress: 0.05 + (i / plan.length) * 0.5 });
    let legend_png: string | undefined;
    if (spec.legends) {
      try {
        const doc = await documentFor(item, spec.player);
        const model = buildLegend({ doc, player: spec.player, regionColour: await regionColours(worldId, doc, spec.player) });
        if (!model.empty) legend_png = await blobBase64(await renderLegendPng(model, { theme: 'parchment', scale: 2, title: 'Legend' }));
      } catch {
        // A map whose document can't be read still gets its page, just without a key.
      }
    }
    maps.push({ project_id: item.id, ...(legend_png ? { legend_png } : {}) });
  }
  const views = spec.views && bookViewsAvailable(editor) && plan.some((m) => m.id === editor.projectId) ? await viewPages(editor, onProgress, signal) : [];
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
  onProgress({ message: `Printing ${plan.length} map${plan.length === 1 ? '' : 's'}${spec.index ? ' and the index' : ''}…`, progress: 0.72 });
  const res = await createAtlasBook({
    world_id: worldId,
    title: spec.title.trim() || 'Atlas',
    ...(spec.subtitle.trim() ? { subtitle: spec.subtitle.trim() } : {}),
    player: spec.player,
    paper: spec.paper,
    index: spec.index,
    maps,
    views,
  });
  onProgress({ message: `${res.pages} pages`, progress: 1 });
  return res;
}

export async function saveAtlasBook(book: ApiAtlasBook, title: string) {
  return saveUrlAs(apiUrl(book.url), { suggestedName: safeFileName(title || 'Atlas', 'pdf'), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
}
