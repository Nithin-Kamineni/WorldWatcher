/** The automation bridge's renderer half (Plan/04 §2.3, Phase 1b).
 *
 * The desktop shell's main process owns the HTTP/WS server; every request it gets arrives here
 * over IPC (`automation.onRequest`), runs against the editor core's command registry, and goes
 * back with `automation.respond`. Events (document changes, save status, export progress,
 * command log, errors) go out with `automation.emit`, throttled.
 *
 * In a dev build or an e2e build (VITE_EDITOR_SPIKE=1) the same code also answers
 * `window.worldwatcher.automation` - the browser fallback, used by the Playwright flow.
 *
 * Everything browser-specific the core commands need (routing via routes/paths.ts, the projects
 * API, the export job) is implemented here as an `AutomationHost`. */
import { apiUrl, assetFileUrl } from '../api/client';
import { apiMapProjectToSummary } from '../api/adapters';
import { getMapProject, listMapProjects } from '../api/resources/mapProjects';
import { uploadAsset } from '../api/resources/assets';
import { TRACE_ASSET_TYPE } from '../editor/core/overlay/traceActions';
import { getDesktopShell, type AutomationEvent, type AutomationRequest, type AutomationResponse } from '../desktop/shellApi';
import type { Editor } from '../editor/core/Editor';
import {
  AUTOMATION_API_VERSION,
  AutomationError,
  createAutomationRegistry,
  DOCUMENT_KEYS,
  queryDocument,
  type AutomationHost,
  type BatchResult,
  type CommandCall,
  type CreateProjectInput,
  type ExportOutcome,
  type NavigateTarget,
  type ProjectRow,
  type PublishOutcomeInfo,
  type VttExportInfo,
  type VttImportInfo,
} from '../editor/core/automation';
import { exportMap } from '../editor/io/exporter';
import { exportForAutomation } from '../editor/io/outputService';
import type { DetailMapRequest, ExportRequest } from '../editor/core/automation/registry';
import { publishMap } from '../editor/io/publisher';
import { setAtlasHero } from '../api/resources/atlas';
import { runWonderdraftImport } from '../api/resources/wonderdraft';
import { createDetailMap, repullTerrain } from '../editor/io/detailMapIo';
import { applyPushUp, exclusive, flowDown, planPushUp } from '../editor/io/parentSyncIo';
import type { ParentSyncHost } from '../editor/core/automation/parentSyncCommands';
import { exportVttFloor, importVttSource } from '../editor/io/vttIo';
import { libraryForAutomation, sendForAutomation } from '../editor/io/battlemapSend';
import type { SendToMapArgs } from '../editor/core/automation/sendCommands';
import { campaignPath, editorPath, worldPath } from '../routes/paths';
import { useMapProjectStore } from '../store/useMapProjectStore';
import type { MapProjectSummary } from '../types/mapProject';
import { getActiveEditor, subscribeActiveEditor, type ActiveEditor } from './activeEditor';
import type { UxHost } from '../editor/core/automation/uxCommands';
import { useEditorUiStore } from '../store/useEditorUiStore';
import { useShellStore } from '../store/useShellStore';
import { startEditorTour } from '../components/editor/editorTour';
import { loseSurfaceContext, soakSurface, surfaceGovernor } from './soakProbe';
import * as docOps from '../editor/io/docOps';
import type { DocOpsHost } from '../editor/core/automation/docopsCommands';
import type { LegendHost } from '../editor/core/automation/legendCommands';

/** How long navigation waits for a map to open (8K maps with many tiles take a while). */
const EDITOR_OPEN_TIMEOUT_MS = 90_000;
const DOC_EVENT_THROTTLE_MS = 250;
const PROGRESS_EVENT_THROTTLE_MS = 200;
const HOST_EXTRA_KEYS = ['route', 'canvasRect', 'devicePixelRatio'];

export interface AutomationBrowserApi {
  /** API version, the command list with JSON schemas, and the document keys. */
  schema(): Promise<unknown>;
  /** Run commands as one batch (one undo step). Rejects with the batch result on failure. */
  command(commands: CommandCall[] | CommandCall, opts?: { label?: string }): Promise<BatchResult>;
  document(select?: string[] | string): Promise<Record<string, unknown>>;
  /** Subscribe to bridge events (what WS /automation/events carries in the shell). */
  onEvent(handler: (event: AutomationEvent) => void): () => void;
}

declare global {
  interface Window {
    /** Dev/e2e builds: the automation bridge without the desktop shell (Plan/04 §2.3). */
    worldwatcher?: { automation?: AutomationBrowserApi };
  }
}

function toRow(p: MapProjectSummary): ProjectRow {
  return {
    id: p.id,
    worldId: p.worldId,
    campaignId: p.campaignId,
    name: p.name,
    slug: p.slug,
    mode: p.mode,
    width: p.width,
    height: p.height,
    revision: p.revision,
    renderedAssetId: p.renderedAssetId,
    updatedAt: p.updatedAt,
  };
}

/** Whether the "Use this PC's graphics card?" dialog is on screen, waiting for an answer. */
function consentDialogShown(): boolean {
  return typeof document !== 'undefined' && !!document.querySelector('[data-testid="hardware-consent-dialog"]');
}

export const CONSENT_WAITING =
  'The "Use this PC\'s graphics card?" dialog is waiting for an answer, so the map cannot open. Answer it in the window, or run app.answerConsent {"choice": "allowed"} (or "basic") - the map then opens by itself.';

/** ED1ba 7: navigation used to sit out the whole 90 s on an unanswered consent dialog. Now the
 * wait reports it (event `consent.required`, once) and keeps waiting - so `app.answerConsent`
 * from another request lets this one finish - but gives up after `CONSENT_GIVE_UP_MS` with a
 * message that says exactly what to do. */
const CONSENT_GIVE_UP_MS = 20_000;

function waitForEditor(projectId: string, timeoutMs: number, emit?: (type: string, data?: unknown) => void): Promise<Editor> {
  const ready = getActiveEditor();
  if (ready?.editor.projectId === projectId) return Promise.resolve(ready.editor);
  return new Promise((resolve, reject) => {
    let consentSince = 0;
    const finish = () => {
      clearTimeout(timer);
      clearInterval(poll);
      off();
    };
    const timer = setTimeout(() => {
      finish();
      reject(
        new AutomationError(
          consentDialogShown() ? CONSENT_WAITING : `The map did not open within ${Math.round(timeoutMs / 1000)} s. Did loading fail? (route: ${window.location.pathname})`,
        ),
      );
    }, timeoutMs);
    const poll = setInterval(() => {
      if (!consentDialogShown()) {
        consentSince = 0;
        return;
      }
      const now = Date.now();
      if (!consentSince) {
        consentSince = now;
        emit?.('consent.required', { projectId, answerWith: { name: 'app.answerConsent', args: { choice: 'allowed' } } });
      } else if (now - consentSince > CONSENT_GIVE_UP_MS) {
        finish();
        reject(new AutomationError(CONSENT_WAITING));
      }
    }, 250);
    const off = subscribeActiveEditor((active) => {
      if (active?.editor.projectId !== projectId) return;
      finish();
      resolve(active.editor);
    });
  });
}

/** The UI half of hotkey.* / palette.open / tour.start / app.answerConsent (uxCommands.ts). */
const browserUxHost: UxHost = {
  keymap: () => useEditorUiStore.getState().keymap,
  setKeymap: (next) => useEditorUiStore.getState().setKeymap(next),
  commandKeys: () => useEditorUiStore.getState().commandKeys,
  openPalette: (query) => useShellStore.getState().openPalette(query),
  startTour: () => {
    const active = getActiveEditor();
    return active ? startEditorTour(active.editor.doc.mode) : false;
  },
  consentPending: consentDialogShown,
  answerConsent: (choice, remember) => useEditorUiStore.getState().setConsent(choice, remember),
};

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

/** Resolves when no editor is published (or after `timeoutMs` - never rejects). */
function waitForNoEditor(timeoutMs: number): Promise<void> {
  if (!getActiveEditor()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      off();
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    const off = subscribeActiveEditor((active) => {
      if (!active) done();
    });
  });
}

class BrowserAutomationHost implements AutomationHost {
  private readonly navigateTo: (path: string) => void;
  private readonly emitter: (event: AutomationEvent) => void;

  constructor(navigateTo: (path: string) => void, emitter: (event: AutomationEvent) => void) {
    this.navigateTo = navigateTo;
    this.emitter = emitter;
  }

  /** Phase 9: hotkeys, palette, tour, consent (uxCommands.ts). */
  readonly ux = browserUxHost;

  editor(): Editor | null {
    return getActiveEditor()?.editor ?? null;
  }

  viewSize(): { width: number; height: number } | null {
    const active = getActiveEditor();
    if (!active) return null;
    const v = active.scene.viewSize;
    return v.width && v.height ? { width: v.width, height: v.height } : null;
  }

  async listProjects(filter: { worldId?: string; campaignId?: string }): Promise<ProjectRow[]> {
    const page = await listMapProjects({ world_id: filter.worldId, campaign_id: filter.campaignId, limit: 500 });
    return page.items.map((p) => toRow(apiMapProjectToSummary(p)));
  }

  async createProject(input: CreateProjectInput): Promise<ProjectRow> {
    const { worldId, campaignId, name, ...opts } = input;
    // The store's create: same document defaults as the New-map dialog, and the row lands in
    // the store so editorPath can spell the slug.
    return toRow(await useMapProjectStore.getState().create({ worldId, campaignId, name, ...opts }));
  }

  async openProject(projectId: string, worldId?: string): Promise<Editor> {
    const open = getActiveEditor();
    if (open?.editor.projectId === projectId) return open.editor;
    let world = worldId ?? useMapProjectStore.getState().projects.find((p) => p.id === projectId)?.worldId;
    if (!world) {
      const p = await getMapProject(projectId);
      useMapProjectStore.getState().upsert(apiMapProjectToSummary(p));
      world = p.world_id;
    }
    const waiting = waitForEditor(projectId, EDITOR_OPEN_TIMEOUT_MS, (type, data) => this.emit(type, data));
    this.navigateTo(editorPath(world, projectId));
    return waiting;
  }

  location(): { path: string; playMap: { mounted: boolean; backgroundReady: boolean } } {
    const pm = window.__wwPlayMap;
    return { path: window.location.pathname, playMap: { mounted: !!pm, backgroundReady: !!pm && pm.view.backgroundReady() } };
  }

  /** Phase 9 soak (`soak.sample` / `debug.loseContext`, soakProbe.ts). */
  soakSurface(opts: { gc: boolean; reset: boolean; uaMemory: boolean }) {
    return soakSurface(opts);
  }

  loseContext(opts: { wait: boolean; timeoutMs: number }) {
    return loseSurfaceContext(opts);
  }

  governor(action: 'get' | 'restore' | 'allocationFailure') {
    return surfaceGovernor(action);
  }

  async navigate(target: NavigateTarget): Promise<{ path: string }> {
    if (target.to === 'editor') {
      await this.openProject(target.projectId, target.worldId);
      return { path: window.location.pathname };
    }
    let path: string;
    switch (target.to) {
      case 'home':
        path = '/dashboard';
        break;
      case 'world':
        path = worldPath(target.worldId, target.rest ?? '');
        break;
      case 'atlas':
        path = worldPath(target.worldId, `/atlas${target.rest ?? ''}`);
        break;
      case 'campaign':
        path = campaignPath(target.worldId, target.campaignId, target.rest ?? '');
        break;
      case 'maps':
        path = campaignPath(target.worldId, target.campaignId, `/maps${target.rest ?? ''}`);
        break;
      case 'play':
        path = campaignPath(target.worldId, target.campaignId, `/play${target.rest ?? ''}`);
        break;
    }
    const leaving = getActiveEditor();
    this.navigateTo(path);
    await tick();
    // Leaving the editor: resolve once it has actually closed (the router renders the next lazy
    // page in a transition, so the URL changes before the editor unmounts).
    if (leaving) await waitForNoEditor(10_000);
    return { path };
  }

  async exportProject(editor: Editor, onProgress: (p: { phase: string; progress: number; message: string }) => void, opts?: ExportRequest): Promise<ExportOutcome> {
    const active = getActiveEditor();
    if (!active || active.editor !== editor) throw new AutomationError('The map is not on screen; open it first.');
    // Phase 9 export options (region, size, layers, format, 16K...): editor/io/outputService.ts.
    if (opts) return exportForAutomation(editor, active.scene, onProgress, opts);
    if (editor.dirty) {
      const saved = await editor.save();
      if (!saved) throw new AutomationError(`Save before export failed (${editor.status}): ${editor.lastError ?? ''}`);
    }
    const res = await exportMap(active.scene, editor.projectId, editor.doc.canvas, onProgress, new AbortController().signal);
    return { assetId: res.assetId, url: assetFileUrl(res.assetId), width: res.width, height: res.height, pyramidLevels: res.pyramidLevels, ms: Math.round(res.ms) };
  }

  /** Phase 8 `project.publish`: the editor's Publish (GM + player renders, editor/io/publisher.ts). */
  async publishProject(editor: Editor, opts: { wait: boolean; force: boolean }, onProgress: (p: { pass: string | null; phase: string; progress: number; message: string }) => void): Promise<PublishOutcomeInfo> {
    const active = getActiveEditor();
    if (!active || active.editor !== editor) throw new AutomationError('The map is not on screen; open it first.');
    const res = await publishMap(active.scene, editor, (p) => onProgress({ pass: p.pass, phase: p.phase, progress: p.progress, message: p.message }), new AbortController().signal, opts);
    return { steps: res.steps.map((s) => `${s.kind}:${s.variant}`), renderedAssetId: res.renderedAssetId, playerAssetId: res.playerAssetId, pending: res.pending, revision: res.revision, ms: Math.round(res.ms) };
  }

  /** Phase 8 `atlas.setHero`. */
  async setAtlasHero(worldId: string | null, projectId: string | null): Promise<{ worldId: string; heroId: string | null; explicitHeroId: string | null }> {
    const world = worldId ?? getActiveEditor()?.worldId;
    if (!world) throw new AutomationError('Pass worldId (no map is open).');
    const o = await setAtlasHero(world, projectId);
    return { worldId: o.worldId, heroId: o.heroId, explicitHeroId: o.explicitHeroId };
  }

  /** `detail.create` (Phase 8): the editor's "Detail map from selection" path, without the dialog. */
  async createDetailMap(editor: Editor, input: DetailMapRequest): Promise<{ projectId: string; width: number; height: number }> {
    const active = getActiveEditor();
    if (!active || active.editor !== editor) throw new AutomationError('The map is not on screen; open it first.');
    return createDetailMap(editor, active.scene, { worldId: active.worldId, campaignId: active.campaignId }, input, (p) => this.emit('detail.progress', { projectId: editor.projectId, ...p }));
  }

  async repullTerrain(editor: Editor): Promise<number> {
    return repullTerrain(editor, (p) => this.emit('detail.progress', { projectId: editor.projectId, ...p }));
  }

  /** Plan 12 S5 (`parent.*`): the Map menu's sync, one at a time per editor (parentSyncIo.exclusive). */
  readonly parentSync: ParentSyncHost = {
    pull: (editor) => exclusive(editor, () => flowDown(editor)),
    plan: (editor, decisions) => exclusive(editor, () => planPushUp(editor, decisions)),
    push: (editor, decisions) => exclusive(editor, () => applyPushUp(editor, decisions)),
  };

  /** `project.importWonderdraft` (Phase 8): the server job, polled; the row lands in the store. */
  async importWonderdraft(input: { path?: string; worldId?: string; campaignId?: string | null; name?: string; onMissing?: string }): Promise<{ projectId: string; report: unknown }> {
    const worldId = input.worldId ?? getActiveEditor()?.worldId;
    if (!worldId) throw new AutomationError('Pass worldId (no map is open).');
    const res = await runWonderdraftImport({ ...input, worldId }, (job) => this.emit('import.progress', { phase: job.phase, progress: job.progress, message: job.message }));
    try {
      useMapProjectStore.getState().upsert(apiMapProjectToSummary(await getMapProject(res.projectId)));
    } catch {
      /* the store is a nicety (slug URLs); the import itself succeeded */
    }
    return res;
  }

  /** Phase 7 `vtt.export`: one floor's .dd2vtt (editor/io/vttIo.ts). */
  /** Phase 7 `project.sendToMap`: the editor's "Send to map" without the dialog. */
  async sendToMap(editor: Editor, args: SendToMapArgs, onProgress: (p: { phase: string; progress: number; message: string }) => void): Promise<Record<string, unknown>> {
    const active = getActiveEditor();
    if (!active || active.editor !== editor) throw new AutomationError('The map is not on screen; open it first.');
    try {
      return await sendForAutomation(active.scene, editor, active.campaignId, args, onProgress);
    } catch (e) {
      throw e instanceof AutomationError ? e : new AutomationError(e instanceof Error ? e.message : String(e));
    }
  }

  /** Phase 7 `project.saveToLibrary`. */
  async saveToLibrary(editor: Editor, args: { name?: string; description?: string; tags?: string[]; addTags?: string[]; gridSize?: number }, onProgress: (p: { phase: string; progress: number; message: string }) => void): Promise<Record<string, unknown>> {
    const active = getActiveEditor();
    if (!active || active.editor !== editor) throw new AutomationError('The map is not on screen; open it first.');
    try {
      return await libraryForAutomation(active.scene, editor, args, onProgress);
    } catch (e) {
      throw e instanceof AutomationError ? e : new AutomationError(e instanceof Error ? e.message : String(e));
    }
  }

  async exportVtt(editor: Editor, opts: { floorId: string; pxPerGrid: number; grid: boolean }, onProgress: (p: { phase: string; progress: number; message: string }) => void): Promise<VttExportInfo> {
    const active = getActiveEditor();
    if (!active || active.editor !== editor) throw new AutomationError('The map is not on screen; open it first.');
    return exportVttFloor(editor, active.scene, opts, onProgress, new AbortController().signal);
  }

  /** Phase 7 `vtt.import`: a new battlemap from a .dd2vtt; defaults to the open map's world / campaign. */
  async importVtt(input: { path?: string; base64?: string; url?: string; fileName?: string; name?: string; worldId?: string; campaignId?: string | null }): Promise<VttImportInfo> {
    const active = getActiveEditor();
    const worldId = input.worldId ?? active?.worldId;
    if (!worldId) throw new AutomationError('Pass worldId (no map is open).');
    return importVttSource(input, { worldId, campaignId: input.campaignId !== undefined ? input.campaignId : (active?.campaignId ?? null), name: input.name });
  }

  /** Plan/11 UI9 `land.fromImage`: fetch a picture (an `/api/...` path against the API base,
   * http(s) or data:) and return its red channel, one byte per px. */
  async loadImageMask(url: string): Promise<{ width: number; height: number; data: Uint8Array }> {
    const { width, height, data: rgba } = await this.loadImageRgba(url);
    const data = new Uint8Array(width * height);
    for (let i = 0; i < data.length; i++) data[i] = rgba[i * 4];
    return { width, height, data };
  }

  /** Plan/11 UI10 `colour.fromImage`: the same fetch, as straight RGBA (getImageData). */
  async loadImageRgba(url: string): Promise<{ width: number; height: number; data: Uint8ClampedArray }> {
    const src = url.startsWith('/api/') ? apiUrl(url.slice(4)) : url;
    const res = await fetch(src);
    if (!res.ok) throw new AutomationError(`Could not fetch the image (HTTP ${res.status}).`);
    let bmp: ImageBitmap;
    try {
      bmp = await createImageBitmap(await res.blob());
    } catch {
      throw new AutomationError('That is not an image this browser can read.');
    }
    const { width, height } = bmp;
    try {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new AutomationError('Could not decode the image (no 2D canvas).');
      ctx.drawImage(bmp, 0, 0);
      return { width, height, data: ctx.getImageData(0, 0, width, height).data };
    } finally {
      bmp.close();
    }
  }

  /** Plan/11 UI9 `view.screenshot`: the whole map through the scene's renderRegion (like the
   * minimap), long edge `size` px, as base64 PNG. */
  async screenshot(size: number): Promise<{ mediaType: 'image/png'; data: string; width: number; height: number }> {
    const active = getActiveEditor();
    if (!active) throw new AutomationError('No map is open in the editor.');
    const { scene, editor } = active;
    if (scene.stale) throw new AutomationError('The map is being redrawn - try again in a moment.');
    const { width: cw, height: ch } = editor.doc.canvas;
    const scale = size / Math.max(cw, ch);
    const width = Math.max(1, Math.round(cw * scale));
    const height = Math.max(1, Math.round(ch * scale));
    await editor.idle();
    const px = scene.renderRegion(0, 0, width, height, scale);
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new AutomationError('Could not encode the screenshot (no 2D canvas).');
    ctx.putImageData(new ImageData(new Uint8ClampedArray(px.buffer as ArrayBuffer, px.byteOffset, width * height * 4), width, height), 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { mediaType: 'image/png', data: btoa(bin), width, height };
  }

  /** `trace.add` with a URL: fetch the picture (http(s) or data:), upload it through the normal
   * asset upload, and report its natural size. */
  async uploadImage(source: string, name?: string): Promise<{ assetId: string; width: number | null; height: number | null }> {
    const res = await fetch(source);
    if (!res.ok) throw new AutomationError(`Could not fetch the image (HTTP ${res.status}).`);
    const blob = await res.blob();
    let width: number | null = null;
    let height: number | null = null;
    try {
      const bmp = await createImageBitmap(blob);
      width = bmp.width;
      height = bmp.height;
      bmp.close();
    } catch {
      throw new AutomationError('That is not an image this browser can read.');
    }
    const ext = (blob.type.split('/')[1] ?? 'png').replace('jpeg', 'jpg');
    const file = new File([blob], name ?? `trace.${ext}`, { type: blob.type || 'image/png' });
    const asset = await uploadAsset(file, TRACE_ASSET_TYPE);
    return { assetId: asset.id, width, height };
  }

  // Phase 9 docops (editor/core/automation/docopsCommands.ts): the UI's own code paths.
  listSnapshots: DocOpsHost['listSnapshots'] = (ed) => docOps.listSnapshots(ed);
  createSnapshot: DocOpsHost['createSnapshot'] = (ed, name, auto) => docOps.createSnapshot(ed, name, auto);
  renameSnapshot: DocOpsHost['renameSnapshot'] = (ed, id, name) => docOps.renameSnapshot(ed, id, name);
  deleteSnapshot: DocOpsHost['deleteSnapshot'] = (ed, id) => docOps.deleteSnapshot(ed, id);
  restoreSnapshot: DocOpsHost['restoreSnapshot'] = async (ed, id) => ({ revision: (await docOps.restoreSnapshot(ed, id)).revision });
  renameProject: DocOpsHost['renameProject'] = (ed, name) => docOps.renameProject(ed, name);
  duplicateProject: DocOpsHost['duplicateProject'] = (ed, name) => docOps.duplicateProject(ed, name);
  saveAsTemplate: DocOpsHost['saveAsTemplate'] = (ed, name, description) => docOps.saveAsTemplate(ed, name, description);
  listTemplates: DocOpsHost['listTemplates'] = (mode) => docOps.listTemplates(mode);
  instantiateTemplate: DocOpsHost['instantiateTemplate'] = (id, input) => docOps.instantiateTemplate(id, input);
  resizeCanvas: DocOpsHost['resizeCanvas'] = (ed, plan, label, extras) => docOps.resizeCanvas(ed, plan, label, extras);
  setMinimap: DocOpsHost['setMinimap'] = (visible) => docOps.setMinimapVisible(visible);
  // F9 (legendCommands.ts): the legend card's switch and scope.
  legendState: LegendHost['legendState'] = () => {
    const s = useEditorUiStore.getState();
    return { visible: s.legendVisible, scope: s.legendScope };
  };
  setLegend: LegendHost['setLegend'] = (visible, scope) => {
    const s = useEditorUiStore.getState();
    if (scope) s.setLegendScope(scope);
    s.setLegendVisible(visible);
  };
  editorScope: DocOpsHost['editorScope'] = () => {
    const a = getActiveEditor();
    return a ? { worldId: a.worldId, campaignId: a.campaignId } : null;
  };

  extras(): Record<string, unknown> {
    const el = document.querySelector('[data-testid="editor-canvas"]');
    const r = el?.getBoundingClientRect();
    return {
      route: window.location.pathname + window.location.search,
      canvasRect: r && r.width && r.height ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } : null,
      devicePixelRatio: window.devicePixelRatio,
    };
  }

  emit(type: string, data?: unknown): void {
    this.emitter({ type, data });
  }
}

/** A trailing throttle: at most one call per `ms`, always delivering the latest value. */
function throttle<T>(ms: number, fn: (v: T) => void): { push: (v: T) => void; flush: () => void; cancel: () => void } {
  let last = 0;
  let pending: { v: T } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const fire = () => {
    timer = null;
    if (!pending) return;
    const { v } = pending;
    pending = null;
    last = Date.now();
    fn(v);
  };
  return {
    push(v) {
      pending = { v };
      if (timer) return;
      timer = setTimeout(fire, Math.max(0, last + ms - Date.now()));
    },
    flush() {
      if (timer) clearTimeout(timer);
      fire();
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = null;
    },
  };
}

// ---------------------------------------------------------------------------- in-app runs

let sharedRunner: ((calls: CommandCall[], opts: { label?: string; source?: string; log?: boolean; signal?: AbortSignal }) => Promise<BatchResult>) | null = null;
let fallback: { registry: ReturnType<typeof createAutomationRegistry>; host: BrowserAutomationHost; queue: Promise<unknown>; nav: { navigate: (path: string) => void } } | null = null;

/** Run automation commands from inside the app - the command palette (Phase 9). The same registry
 * and the same path as the bridge (one batch = one undo step), through the bridge's own queue when
 * it is mounted (desktop shell / dev builds) and a private registry otherwise. `source` 'palette'
 * keeps the undo label plain (no "(via automation)"). */
export function runCommandsInApp(calls: CommandCall[], opts: { label?: string; source?: string; log?: boolean; signal?: AbortSignal; navigate: (path: string) => void }): Promise<BatchResult> {
  // `signal` (Plan/11 UI9): the map chat's Stop - the registry finishes the running command, then stops.
  const src = { label: opts.label, source: opts.source ?? 'palette', ...(opts.log === false ? { log: false } : {}), ...(opts.signal ? { signal: opts.signal } : {}) };
  if (sharedRunner) return sharedRunner(calls, src);
  if (!fallback) {
    const nav = { navigate: opts.navigate };
    fallback = { registry: createAutomationRegistry(), host: new BrowserAutomationHost((path) => nav.navigate(path), () => undefined), queue: Promise.resolve(), nav };
  }
  fallback.nav.navigate = opts.navigate;
  const f = fallback;
  const run = f.queue.then(() => f.registry.runBatch(f.host, calls, src));
  f.queue = run.catch(() => undefined);
  return run;
}

/** Start the renderer half. `navigate` is React Router's; returns a stop function. */
export function startAutomationRenderer(opts: { navigate: (path: string) => void; exposeBrowserApi: boolean }): () => void {
  const shell = getDesktopShell();
  const desktop = shell?.capabilities.automation ? shell.automation : null;
  const registry = createAutomationRegistry();
  const eventListeners = new Set<(e: AutomationEvent) => void>();

  const progress = throttle<AutomationEvent>(PROGRESS_EVENT_THROTTLE_MS, (e) => send(e));
  function send(event: AutomationEvent): void {
    try {
      desktop?.emit(event);
    } catch {
      /* the shell went away; nothing to tell */
    }
    for (const l of eventListeners) {
      try {
        l(event);
      } catch {
        /* a listener's problem, not ours */
      }
    }
  }
  const emit = (event: AutomationEvent) => {
    if (event.type === 'export.progress') {
      const d = event.data as { phase?: string } | undefined;
      if (d?.phase === 'done') {
        progress.cancel();
        send(event);
      } else progress.push(event);
    } else send(event);
  };

  const host = new BrowserAutomationHost(opts.navigate, emit);

  // ---- editor events: open/close, document changes (throttled), save status (immediate)
  const docChanged = throttle<AutomationEvent>(DOC_EVENT_THROTTLE_MS, send);
  let offEditor: (() => void) | null = null;
  const watch = (active: ActiveEditor | null) => {
    offEditor?.();
    offEditor = null;
    docChanged.flush();
    if (!active) {
      emit({ type: 'editor.closed' });
      return;
    }
    const ed = active.editor;
    emit({ type: 'editor.opened', data: { projectId: ed.projectId, name: ed.name, worldId: active.worldId, revision: ed.revision } });
    let seq = ed.writeSeq;
    let cursor = ed.history.snapshot().cursor;
    let status = ed.status;
    offEditor = ed.subscribe(() => {
      if (ed.status !== status) {
        status = ed.status;
        emit({ type: 'save.status', data: { projectId: ed.projectId, status, revision: ed.revision, lastError: ed.lastError } });
      }
      const h = ed.history.snapshot();
      if (ed.writeSeq !== seq || h.cursor !== cursor) {
        seq = ed.writeSeq;
        cursor = h.cursor;
        docChanged.push({ type: 'doc.changed', data: { projectId: ed.projectId, writeSeq: seq, historyCursor: cursor, historyLength: h.labels.length, lastLabel: h.labels[cursor - 1] ?? null } });
      }
      if (ed.notice && ed.notice.severity === 'error') emit({ type: 'error', data: { source: 'editor', message: ed.notice.message } });
    });
  };
  const offActive = subscribeActiveEditor(watch);
  if (getActiveEditor()) watch(getActiveEditor());

  // ---- request handling. Commands run one batch at a time; queries don't wait for them.
  let queue: Promise<unknown> = Promise.resolve();
  const schema = () => ({
    version: AUTOMATION_API_VERSION,
    commands: registry.schema(),
    document: { keys: [...DOCUMENT_KEYS, 'editorOpen', ...HOST_EXTRA_KEYS] },
    batch: 'POST /automation/command {commands:[{name,args}], label?} runs in order as ONE undo step tagged "via automation". Barrier commands (history.*, project.open/create, app.navigate) split the step. A failing command undoes the step it was building.',
    events: ['editor.opened', 'editor.closed', 'doc.changed', 'save.status', 'export.progress', 'command', 'error'],
  });
  const normalizeSelect = (select: unknown): string[] | undefined =>
    typeof select === 'string' ? select.split(',').map((s) => s.trim()).filter(Boolean) : Array.isArray(select) ? select.map(String) : undefined;

  const runCommands = (payload: unknown): Promise<BatchResult> => {
    const p = (payload ?? {}) as { commands?: CommandCall[]; label?: string; source?: string; log?: boolean; signal?: AbortSignal; name?: string; args?: unknown };
    const calls = Array.isArray(p.commands) ? p.commands : p.name ? [{ name: p.name, args: p.args }] : [];
    const run = queue.then(async () => {
      const t0 = performance.now();
      try {
        const res = await registry.runBatch(host, calls, { label: p.label, source: p.source, ...(p.log === false ? { log: false } : {}), ...(p.signal ? { signal: p.signal } : {}) });
        emit({ type: 'command', data: { names: calls.map((c) => c.name), ok: res.ok, error: res.error, steps: res.steps, ms: Math.round(performance.now() - t0) } });
        return res;
      } catch (e) {
        emit({ type: 'command', data: { names: calls.map((c) => c?.name), ok: false, error: e instanceof Error ? e.message : String(e), ms: Math.round(performance.now() - t0) } });
        throw e;
      }
    });
    queue = run.catch(() => undefined);
    return run;
  };
  // The command palette runs through this same queue / registry while the bridge is mounted.
  sharedRunner = (calls, o) => runCommands({ commands: calls, label: o.label, source: o.source, log: o.log, signal: o.signal });

  const handle = async (req: AutomationRequest): Promise<AutomationResponse> => {
    try {
      switch (req.method) {
        case 'schema':
          return { id: req.id, ok: true, result: schema() };
        case 'document': {
          const select = normalizeSelect((req.payload as { select?: unknown } | undefined)?.select);
          return { id: req.id, ok: true, result: queryDocument(host, select) };
        }
        case 'command': {
          const res = await runCommands(req.payload);
          return res.ok ? { id: req.id, ok: true, result: res } : { id: req.id, ok: false, error: res.error, result: res };
        }
        default:
          return { id: req.id, ok: false, error: `Unknown method ${JSON.stringify((req as { method?: unknown }).method)}` };
      }
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      if (!(e instanceof AutomationError)) emit({ type: 'error', data: { source: 'bridge', message: error } });
      return { id: req.id, ok: false, error };
    }
  };

  const offRequest = desktop?.onRequest((req) => {
    // ED1ba 3: tell the bridge it arrived - a request it never sees acked is re-sent after a reload.
    try {
      desktop.emit({ type: 'bridge.ack', data: { id: req.id } });
    } catch {
      /* an older shell ignores it */
    }
    void handle(req).then((res) => desktop.respond(res));
  });
  // ...and that this page is ready for requests (first load or a reload).
  try {
    desktop?.emit({ type: 'bridge.ready' });
  } catch {
    /* no shell */
  }

  // ---- browser fallback (dev / e2e builds): same handler, promise-shaped
  const call = async (method: AutomationRequest['method'], payload?: unknown) => {
    const res = await handle({ id: `local-${Date.now()}`, method, payload });
    if (!res.ok) throw Object.assign(new Error(res.error ?? 'automation request failed'), { result: res.result });
    return res.result;
  };
  if (opts.exposeBrowserApi) {
    window.worldwatcher = {
      ...window.worldwatcher,
      automation: {
        schema: () => call('schema'),
        command: (commands, o) => call('command', { commands: Array.isArray(commands) ? commands : [commands], label: o?.label }) as Promise<BatchResult>,
        document: (select) => call('document', { select }) as Promise<Record<string, unknown>>,
        onEvent: (handler) => {
          eventListeners.add(handler);
          return () => eventListeners.delete(handler);
        },
      },
    };
  }

  return () => {
    sharedRunner = null;
    offRequest?.();
    offActive();
    offEditor?.();
    docChanged.cancel();
    progress.cancel();
    eventListeners.clear();
    if (opts.exposeBrowserApi && window.worldwatcher) delete window.worldwatcher.automation;
  };
}
