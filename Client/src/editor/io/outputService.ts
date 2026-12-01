/** Phase 9 "output" in the browser: export with options, print tiles, save-as-stamp, custom
 * brush tips and saved themes - shared by the editor's dialogs and the automation commands
 * (core/automation/outputCommands.ts installs this as its OutputService on import).
 *
 * The export rule stays Plan/04 §4.4's: 2048² chunks streamed to the backend job, the browser
 * never holds the whole bitmap (editor/io/exporter.ts). Only a whole-map native PNG of every layer
 * is the project's own render (play-map pyramid + rendered_asset_id); anything else is a FILE
 * export (variant 'file': no project column, no pyramid unless asked). */
import { apiUrl, assetFileUrl } from '../../api/client';
import { getEditorAssetsByIds, listEditorAssets, toEditorAssetInfo, updateEditorAsset } from '../../api/resources/editorAssets';
import { createEditorTheme, listEditorThemes } from '../../api/resources/editorThemes';
import { createPrintJob } from '../../api/resources/exportJobs';
import { getActiveEditor } from '../../automation/activeEditor';
import { tipFromRgba, type DabTip } from '../../engine/dabTip';
import type { EditorAssetInfo } from '../core/assets/types';
import { attributionLine, usedCredits } from '../core/assets/credits';
import { AutomationError, type ExportOutcome } from '../core/automation';
import type { ExportRequest } from '../core/automation/registry';
import { setOutputService, type CustomBrushRow, type OutputService, type PrintOutcome, type PrintRequest, type SavedTheme } from '../core/automation/outputCommands';
import type { Editor } from '../core/Editor';
import { chunkOrigin, clampRegion, hiddenFromIncluded, isProjectRender, needsExperimental, outputSize, type ExportSettings, type OutputSize } from '../core/export/exportPlan';
import { objectSelection } from '../core/objects/objectSelection';
import { selectionBox } from '../core/objects/objectActions';
import { cleanCategory, cropRgba, stampAnchorImagePx, stampRenderRect, trimRect } from '../core/objects/stampFromSelection';
import { clampBrushParams, setActiveCustomBrush, type CustomBrush } from '../core/paint/customBrush';
import { battlemapPxPerInch } from '../core/print/printTiles';
import { decodeThemeFile, encodeThemeFile, type ThemeFile } from '../core/theme/themeFile';
import type { EditorScene } from '../render/EditorScene';
import { exportMap, type ExportProgress, type ExportResult } from './exporter';

// ------------------------------------------------------------------------------ export

export function mapCredits(editor: Editor): string[] {
  return usedCredits(editor.doc, editor.assets);
}

export interface PlannedExport {
  out: OutputSize;
  hidden: string[];
  variant: 'gm' | 'file';
  attribution: string | null;
  settings: ExportRequest;
}

/** ExportRequest (automation / dialog) -> what exportMap needs. Pure apart from reading the doc. */
export function planExport(editor: Editor, req: ExportRequest = {}, opts: { forceFile?: boolean } = {}): PlannedExport {
  const doc = editor.doc;
  const region = clampRegion(req.region ?? null, doc.canvas);
  const experimental = !!req.experimental16k;
  let out: OutputSize;
  if (typeof req.scale === 'number' && req.scale > 0) {
    const source = region ?? { x: 0, y: 0, width: doc.canvas.width, height: doc.canvas.height };
    const cap = (experimental ? 16384 : 8192) / Math.max(source.width, source.height);
    const k = Math.min(req.scale, 2, cap);
    const width = Math.max(1, Math.round(source.width * k));
    const height = Math.max(1, Math.round(source.height * k));
    out = { width, height, scale: width / source.width, source };
  } else {
    out = outputSize(doc.canvas, region, req.size ?? (experimental ? '16k' : 'native'), experimental);
  }
  if (needsExperimental(out) && !experimental) throw new AutomationError('Over 8192 px per side needs experimental16k.');
  const hidden = req.layers ? hiddenFromIncluded(doc, req.layers) : [];
  const credits = req.attribution === false ? [] : mapCredits(editor);
  const attribution = credits.length ? attributionLine(credits) : null;
  const settings: Pick<ExportSettings, 'format' | 'size' | 'region' | 'hiddenLayers' | 'floorId' | 'experimental' | 'attribution'> = {
    format: req.format ?? 'png',
    size: out.scale === 1 ? 'native' : '2k',
    region,
    hiddenLayers: hidden,
    floorId: req.floorId ?? null,
    experimental,
    attribution: !!attribution,
  };
  const variant = !opts.forceFile && isProjectRender(settings, doc, attribution ? [attribution] : []) ? 'gm' : 'file';
  return { out, hidden, variant, attribution, settings: req };
}

export async function runExport(
  editor: Editor,
  scene: EditorScene,
  req: ExportRequest,
  onProgress: (p: ExportProgress) => void,
  signal: AbortSignal,
  opts: { forceFile?: boolean } = {},
): Promise<{ result: ExportResult; plan: PlannedExport }> {
  const plan = planExport(editor, req, opts);
  // Export what is saved: flush first so the export and the project agree.
  if (editor.dirty) {
    const saved = await editor.save();
    if (!saved) throw new Error(`Save before export failed (${editor.status}): ${editor.lastError ?? ''}`);
  }
  const { out } = plan;
  const result = await exportMap(scene, editor.projectId, { width: out.width, height: out.height }, onProgress, signal, {
    variant: plan.variant === 'gm' ? undefined : 'file',
    hiddenLayers: plan.hidden.length ? new Set(plan.hidden) : undefined,
    scale: out.scale,
    origin: chunkOrigin(out, { x: 0, y: 0 }),
    includeGrid: req.includeGrid ?? null,
    floorId: req.floorId ?? null,
    format: req.format ?? 'png',
    quality: req.quality,
    pyramid: req.pyramid ?? (plan.variant === 'gm' ? null : false),
    attribution: plan.attribution,
    experimental: !!req.experimental16k,
  });
  return { result, plan };
}

/** AutomationHost.exportProject with options (automation/rendererHost.ts). */
export async function exportForAutomation(editor: Editor, scene: EditorScene, onProgress: (p: ExportProgress) => void, req?: ExportRequest): Promise<ExportOutcome> {
  const { result, plan } = await runExport(editor, scene, req ?? {}, onProgress, new AbortController().signal);
  return {
    assetId: result.assetId,
    url: assetFileUrl(result.assetId),
    width: result.width,
    height: result.height,
    pyramidLevels: result.pyramidLevels,
    ms: Math.round(result.ms),
    format: req?.format ?? 'png',
    region: clampRegion(req?.region ?? null, editor.doc.canvas),
    attribution: plan.attribution,
  };
}

// ------------------------------------------------------------------------------ print

function activeScene(editor: Editor): EditorScene {
  const active = getActiveEditor();
  if (!active || active.editor !== editor) throw new AutomationError('The map is not on screen; open it first.');
  return active.scene;
}

export async function printTiles(editor: Editor, req: PrintRequest, onProgress: (p: { phase: string; progress: number; message: string }) => void, signal = new AbortController().signal): Promise<PrintOutcome> {
  const scene = activeScene(editor);
  const battle = editor.doc.mode === 'battlemap';
  const mode = req.mode ?? (battle ? 'scale' : 'fit');
  const pxPerSquare = editor.doc.canvas.grid.pxPerSquare > 0 ? editor.doc.canvas.grid.pxPerSquare : 140;
  if (mode === 'scale' && !battle) throw new AutomationError('Fixed-scale printing is for battlemaps (1 inch per 5 ft square); atlas maps use mode "fit".');
  // JPEG keeps the intermediate small; the PDF pages are JPEG anyway.
  const { result, plan } = await runExport(
    editor,
    scene,
    { scale: req.scale ?? 1, includeGrid: req.includeGrid ?? (battle ? true : null), floorId: req.floorId ?? null, format: 'jpeg', quality: 95, pyramid: false },
    (p) => onProgress({ phase: p.phase, progress: p.progress * 0.75, message: p.message }),
    signal,
    { forceFile: true },
  );
  onProgress({ phase: 'print', progress: 0.8, message: 'Cutting pages…' });
  const pdf = await createPrintJob({
    asset_id: result.assetId,
    paper: req.paper,
    overlap_mm: req.overlapMm ?? 10,
    margin_mm: req.marginMm ?? 6,
    mode,
    ...(mode === 'scale' ? { px_per_inch: battlemapPxPerInch(pxPerSquare, plan.out.scale) } : { pages_x: req.pagesX ?? 2, pages_y: req.pagesY ?? 2 }),
    orientation: req.orientation ?? 'auto',
    crop_marks: req.cropMarks ?? true,
    labels: req.labels ?? true,
    overview: req.overview ?? true,
    title: editor.name,
  });
  onProgress({ phase: 'done', progress: 1, message: `${pdf.pages} pages` });
  return { assetId: pdf.asset_id, url: apiUrl(pdf.url), pages: pdf.pages, tiles: pdf.tiles, labels: pdf.plan.labels, orientation: pdf.plan.orientation };
}

// ------------------------------------------------------------------------------ save as stamp

async function encodePng(rgba: Uint8Array, w: number, h: number): Promise<Blob> {
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No 2D canvas');
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, rgba.byteLength), w, h), 0, 0);
  return canvas.convertToBlob({ type: 'image/png' });
}

export async function saveSelectionAsStamp(editor: Editor, opts: { name: string; category: string }): Promise<{ asset: EditorAssetInfo; anchor: { x: number; y: number } }> {
  const scene = activeScene(editor);
  const sel = objectSelection(editor);
  if (!sel.size) throw new AutomationError('Select the objects to save first (V, then click or drag).');
  const box = selectionBox(editor);
  if (!box) throw new AutomationError('The selection has no size.');
  const catalog = editor.assets as { upload?: (f: File, o: object) => Promise<EditorAssetInfo> };
  if (typeof catalog.upload !== 'function') throw new AutomationError('This editor cannot upload stamps.');
  await scene.objects.settled();
  const r = stampRenderRect(box);
  const px = scene.renderObjectsOnly(new Map(sel.entries().map(([layerId, ids]) => [layerId, new Set(ids)])), r.x, r.y, r.w, r.h, r.scale);
  const trim = trimRect(px, r.w, r.h);
  if (!trim) throw new AutomationError('Nothing visible to save (has the objects art loaded?).');
  const png = await encodePng(cropRgba(px, r.w, trim), trim.w, trim.h);
  const name = opts.name.trim() || 'My stamp';
  const file = new File([png], `${name.replace(/[\\/:*?"<>|]+/g, ' ')}.png`, { type: 'image/png' });
  let asset = await catalog.upload(file, { name, category: cleanCategory(opts.category), anchorX: 0.5, anchorY: 1, tags: ['from-map'] });
  if (r.scale < 1) {
    // Rendered smaller than the originals: place it at their size.
    asset = toEditorAssetInfo(await updateEditorAsset(asset.id, { default_scale: 1 / r.scale }));
    void editor.assets.ensure([asset.id]);
  }
  return { asset, anchor: stampAnchorImagePx(r, trim) };
}

// ------------------------------------------------------------------------------ brushes

function brushRow(a: EditorAssetInfo): CustomBrushRow {
  const p = clampBrushParams(a.brush ?? {});
  return { id: a.id, name: a.name, ...p, thumbUrl: a.thumbUrl };
}

export async function listBrushes(): Promise<CustomBrushRow[]> {
  const page = await listEditorAssets({ kind: 'brush', limit: 500 });
  return page.items.map(toEditorAssetInfo).map(brushRow);
}

export async function addBrush(assetId: string, params: { spacing: number; scatter: number; rotationJitter: number }): Promise<CustomBrushRow> {
  return brushRow(toEditorAssetInfo(await updateEditorAsset(assetId, { brush: clampBrushParams(params) })));
}

const tipCache = new Map<string, Promise<DabTip>>();

async function loadTip(a: EditorAssetInfo): Promise<DabTip> {
  const key = `${a.id}:${a.image.kind === 'single' ? a.image.url : ''}`;
  let p = tipCache.get(key);
  if (!p) {
    p = (async () => {
      if (a.image.kind !== 'single') throw new Error('Brush tips must be single images.');
      const res = await fetch(a.image.url);
      if (!res.ok) throw new Error(`Could not load the brush tip (${res.status}).`);
      const bmp = await createImageBitmap(await res.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      const side = Math.min(512, Math.max(bmp.width, bmp.height));
      const k = side / Math.max(bmp.width, bmp.height);
      const w = Math.max(1, Math.round(bmp.width * k));
      const h = Math.max(1, Math.round(bmp.height * k));
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('No 2D canvas');
      ctx.drawImage(bmp, 0, 0, w, h);
      bmp.close();
      return tipFromRgba(ctx.getImageData(0, 0, w, h).data, w, h, 128);
    })();
    tipCache.set(key, p);
    p.catch(() => tipCache.delete(key));
  }
  return p;
}

export async function useBrush(editor: Editor, id: string | null): Promise<CustomBrushRow | null> {
  if (!id) {
    setActiveCustomBrush(editor, null);
    editor.emit();
    return null;
  }
  const [dto] = await getEditorAssetsByIds([id]);
  if (!dto || dto.kind !== 'brush') throw new AutomationError(`No custom brush "${id}". brush.list lists them.`);
  const a = toEditorAssetInfo(dto);
  const tip = await loadTip(a);
  const row = brushRow(a);
  const brush: CustomBrush = { ...row, imageUrl: a.image.kind === 'single' ? a.image.url : undefined };
  setActiveCustomBrush(editor, { brush, tip });
  editor.emit();
  return row;
}

// ------------------------------------------------------------------------------ themes

export async function listThemes(): Promise<SavedTheme[]> {
  const rows = await listEditorThemes();
  const out: SavedTheme[] = [];
  for (const r of rows) {
    try {
      out.push({ id: r.id, name: r.name, data: { ...decodeThemeFile(r.data, r.name).theme, name: r.name } });
    } catch {
      // An unreadable saved theme is skipped, never fatal.
    }
  }
  return out;
}

export async function createTheme(t: ThemeFile): Promise<SavedTheme> {
  const data = JSON.parse(encodeThemeFile(t)) as Record<string, unknown>;
  const row = await createEditorTheme(t.name, data);
  return { id: row.id, name: row.name, data: t };
}

export const browserOutputService: OutputService = {
  printTiles: (editor, req, onProgress) => printTiles(editor, req, onProgress),
  saveSelectionAsStamp,
  listBrushes,
  addBrush,
  useBrush,
  listThemes,
  createTheme,
};

setOutputService(browserOutputService);
