/** Universal VTT (`.dd2vtt`) - the browser half of export and import (Phase 7, decision 7).
 *
 * Export, per floor: build the file minus its picture (core/battle/dd2vtt.ts, pure), render the
 * floor through the normal chunked export (variant `file`: no project column, no pyramid - a floor
 * render must never become the project's render), then let the backend resize it to the chosen px
 * per grid, base64 it into the JSON and write the file (`POST /vtt/export`). The result is a URL
 * the desktop shell / save picker streams straight to disk, so neither the 8K bitmap nor the
 * base64 string ever sits in this tab.
 *
 * The render leaves out the floor's NIGHT filters: night is the file's `ambient_light` (like the
 * play map's ambient darkness), so baking it in as well would darken the map twice. Mist,
 * underwater, vignette and grade are baked, as on send.
 *
 * Import: stream the file to `POST /vtt/import` (the server files the picture as a `map-image`
 * editor asset and answers the rest), build the new battlemap (core/battle/dd2vtt.ts) and create
 * the project. Creation is not an undo step - it is a new project. */
import { createMapProject } from '../../api/resources/mapProjects';
import { createVttFile, importVttFile, importVttPath, vttFileUrl, type ApiVttImportResult } from '../../api/resources/vtt';
import { apiMapProjectToSummary } from '../../api/adapters';
import { useMapProjectStore } from '../../store/useMapProjectStore';
import type { Editor } from '../core/Editor';
import type { EditorScene } from '../render/EditorScene';
import { buildDd2vtt, buildVttImportDocument, parseDd2vtt, vttFileStem, type Dd2VttExport, type VttImportPlan } from '../core/battle/dd2vtt';
import { docFloors, filterParams, layerFloor } from '../core/document/battle';
import { exportMap, type ExportProgress } from './exporter';

export interface VttExportOptions {
  floorId: string;
  pxPerGrid: number;
  /** Paint the editor's grid into the picture. Default false: VTTs draw their own grid. */
  grid?: boolean;
}

export interface VttExportOutcome {
  floorId: string;
  /** The download (kept on the backend for an hour). */
  url: string;
  fileName: string;
  bytes: number;
  width: number;
  height: number;
  summary: Dd2VttExport['summary'];
  ms: number;
}

/** Night filters on `floorId` (drawn as ambient_light instead of being baked in). */
export function nightFilterLayerIds(editor: Editor, floorId: string): string[] {
  const out: string[] = [];
  for (const g of editor.doc.groups)
    for (const l of g.layers) if (l.kind === 'filter' && layerFloor(editor.doc, l) === floorId && filterParams(l).filter === 'night') out.push(l.id);
  return out;
}

export async function exportVttFloor(editor: Editor, scene: EditorScene, opts: VttExportOptions, onProgress: (p: ExportProgress) => void, signal: AbortSignal): Promise<VttExportOutcome> {
  const t0 = performance.now();
  if (editor.doc.mode !== 'battlemap') throw new Error('Universal VTT export is for battlemaps.');
  if (!docFloors(editor.doc).some((f) => f.id === opts.floorId)) throw new Error(`No floor "${opts.floorId}".`);
  const built = buildDd2vtt(editor.doc, opts.floorId, opts.pxPerGrid);
  const hidden = new Set(nightFilterLayerIds(editor, opts.floorId));
  const savedFloor = scene.exportFloorId;
  const savedGrid = scene.exportGrid;
  scene.exportFloorId = opts.floorId;
  scene.exportGrid = opts.grid === true;
  let render;
  try {
    render = await exportMap(scene, editor.projectId, editor.doc.canvas, (p) => onProgress({ ...p, phase: p.phase === 'done' ? 'encoding' : p.phase, progress: p.progress * 0.85 }), signal, { variant: 'file', hiddenLayers: hidden });
  } finally {
    scene.exportFloorId = savedFloor;
    scene.exportGrid = savedGrid;
  }
  if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
  onProgress({ phase: 'encoding', progress: 0.9, message: `Writing the .dd2vtt at ${built.summary.pxPerGrid} px per square…` });
  const file = await createVttFile({ asset_id: render.assetId, width: built.imageWidth, height: built.imageHeight, document: built.file });
  const stem = vttFileStem(editor.name, editor.doc, opts.floorId);
  onProgress({ phase: 'done', progress: 1, message: 'Universal VTT file ready' });
  return { floorId: opts.floorId, url: vttFileUrl(file, stem), fileName: `${stem}.dd2vtt`, bytes: file.bytes, width: file.width, height: file.height, summary: built.summary, ms: Math.round(performance.now() - t0) };
}

// ------------------------------------------------------------------------------ import

export interface VttImportInput {
  worldId: string;
  campaignId: string | null;
  /** Default: the file name. */
  name?: string;
}

export interface VttImportOutcome {
  projectId: string;
  name: string;
  width: number;
  height: number;
  summary: VttImportPlan['summary'];
}

const stemOf = (fileName: string) => fileName.replace(/\.(dd2vtt|uvtt|df2vtt|json)$/i, '').trim() || 'Imported map';

/** The server's answer -> a new project. */
export async function createVttProject(res: ApiVttImportResult, input: VttImportInput & { name: string }): Promise<VttImportOutcome> {
  const parsed = parseDd2vtt({ ...res.document, image: undefined });
  const plan = buildVttImportDocument(parsed, {
    editorAssetId: res.editor_asset_id,
    imageWidth: res.image_width,
    imageHeight: res.image_height,
    sourceWidth: res.source_width,
    sourceHeight: res.source_height,
  });
  const created = await createMapProject({
    world_id: input.worldId,
    campaign_id: input.campaignId,
    mode: 'battlemap',
    name: input.name,
    width: plan.doc.canvas.width,
    height: plan.doc.canvas.height,
    document: plan.doc,
  });
  useMapProjectStore.getState().upsert(apiMapProjectToSummary(created));
  return { projectId: created.id, name: created.name, width: plan.doc.canvas.width, height: plan.doc.canvas.height, summary: plan.summary };
}

/** Import a picked / dropped / fetched `.dd2vtt`. */
export async function importVttBlob(file: File, input: VttImportInput): Promise<VttImportOutcome> {
  const res = await importVttFile(file);
  return createVttProject(res, { ...input, name: input.name?.trim() || stemOf(file.name) });
}

/** Import a `.dd2vtt` on this PC by path (automation). */
export async function importVttFromPath(path: string, input: VttImportInput): Promise<VttImportOutcome> {
  const base = path.split(/[\\/]/).pop() ?? path;
  const res = await importVttPath(path, base);
  return createVttProject(res, { ...input, name: input.name?.trim() || stemOf(base) });
}

/** `vtt.import` (automation): exactly one of a path on this PC, the file as base64 / a data: URL,
 * or a URL to fetch. */
export async function importVttSource(src: { path?: string; base64?: string; url?: string; fileName?: string }, input: VttImportInput): Promise<VttImportOutcome> {
  if (src.path) return importVttFromPath(src.path, input);
  let blob: Blob;
  if (src.base64) {
    const b64 = src.base64.startsWith('data:') ? src.base64.slice(src.base64.indexOf(',') + 1) : src.base64;
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    blob = new Blob([bytes], { type: 'application/json' });
  } else if (src.url) {
    const res = await fetch(src.url);
    if (!res.ok) throw new Error(`Could not fetch the file (HTTP ${res.status}).`);
    blob = await res.blob();
  } else throw new Error('Give a path, base64 or a url.');
  return importVttBlob(new File([blob], src.fileName || 'Imported map.dd2vtt', { type: 'application/json' }), input);
}
