/** The automation command registry (Plan/04 §2.3, Phase 1b): the editor's command bus as an AI
 * client sees it. Each command is a name, a description, a JSON schema for its arguments and a
 * `run(ctx, args)` that does exactly what the UI does - through the same Editor methods, so the
 * same writeDoc/writeRaster funnel, journal and undo history.
 *
 * Later phases add commands with one line each:
 *     registry.register({ name: 'landmass.generate', description: '…', args: S.obj({...}), run: … });
 *
 * Batches: `runBatch` validates EVERY command first (nothing runs if any is malformed), then
 * runs them in order as ONE undo step, tagged "via automation". A `barrier` command (undo/redo,
 * opening or creating a project, navigation) closes the step before it runs and the next
 * command opens a new one - an undo inside a batch can't rewind a half-built step, and a step
 * never spans two editors. If a command fails, the step built so far is undone: a batch either
 * lands whole or not at all (per step).
 *
 * Pure TypeScript: no React, no Pixi, no fetch. Anything the browser has to do (routing, the
 * projects API, the export job) comes in through `AutomationHost`. */
import type { Editor } from '../Editor';
import { activityLogFor, batchLabel, type ActivityHistoryRef } from './activityLog';
import { assertSupported, validate, type JsonSchema } from './schema';
import type { WriteScope } from './writeScopes';
import type { GlobeFrame } from '../atlas/geoFrame';
import type { ChildMode, RungId } from '../atlas/scaleLadder';

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// ------------------------------------------------------------------------------ host

export interface ProjectRow {
  id: string;
  worldId: string;
  campaignId: string | null;
  name: string;
  slug: string | null;
  mode: 'atlas' | 'battlemap';
  width: number;
  height: number;
  revision: number;
  renderedAssetId?: string | null;
  updatedAt?: string;
}

export interface CreateProjectInput {
  worldId: string;
  campaignId: string | null;
  name: string;
  mode: 'atlas' | 'battlemap';
  width: number;
  height: number;
  units?: { name: 'mi' | 'km' | 'ft' | 'm'; perPixel: number };
  pxPerSquare?: number;
  feetPerSquare?: number;
  /** Plan/10 GLB3: 'equirect' = a 2:1 globe map (atlas only). */
  projection?: 'flat' | 'equirect';
}

export type NavigateTarget =
  | { to: 'home' }
  | { to: 'world' | 'atlas'; worldId: string; rest?: string }
  | { to: 'campaign' | 'maps' | 'play'; worldId: string; campaignId: string; rest?: string }
  | { to: 'editor'; worldId?: string; projectId: string };

export interface ExportProgressInfo {
  phase: string;
  progress: number;
  message: string;
}

/** Phase 9 `project.export` options (core/export/exportPlan.ts): none = the old full-size PNG. */
export interface ExportRequest {
  /** Output px per image px (0.05..2), or a preset on the long edge. */
  scale?: number;
  size?: 'native' | '1k' | '2k' | '4k' | '8k' | '16k';
  region?: { x: number; y: number; width: number; height: number } | null;
  /** Layer ids to INCLUDE (everything else is hidden). */
  layers?: string[];
  includeGrid?: boolean | null;
  experimental16k?: boolean;
  format?: 'png' | 'jpeg' | 'webp';
  quality?: number;
  floorId?: string | null;
  pyramid?: boolean | null;
  /** Draw the CC BY credit line (default true when the map uses credited art). */
  attribution?: boolean;
}

export interface ExportOutcome {
  assetId: string;
  url: string;
  width: number;
  height: number;
  pyramidLevels: number;
  ms: number;
  format?: string;
  region?: { x: number; y: number; width: number; height: number } | null;
  attribution?: string | null;
}

/** `detail.create`'s request to the host (= editor/io/detailMapIo.ts CreateDetailInput). */
export interface DetailMapRequest {
  rect: { x: number; y: number; width: number; height: number };
  name: string;
  resolution: '8k' | '2x' | '4x';
  /** Plan 12 S5: a globe parent's re-centred frame (atlas/geoFrame.ts). */
  frame?: GlobeFrame;
  mode?: ChildMode;
  kind?: RungId;
}

/** What the renderer (Client/src/automation) supplies. Tests supply a fake. */
export interface AutomationHost {
  /** The editor that is open AND drawing, or null. */
  editor(): Editor | null;
  /** The canvas viewport in CSS px (camera commands need it). */
  viewSize(): { width: number; height: number } | null;
  listProjects(filter: { worldId?: string; campaignId?: string }): Promise<ProjectRow[]>;
  createProject(input: CreateProjectInput): Promise<ProjectRow>;
  /** Route to the project's editor; resolve once it is open and drawing. */
  openProject(projectId: string, worldId?: string): Promise<Editor>;
  /** Route somewhere (built with routes/paths.ts); `editor` targets wait like openProject. */
  navigate(target: NavigateTarget): Promise<{ path: string }>;
  /** Where the app is now, and whether a play map is on screen with its background drawn. */
  location?(): { path: string; playMap: { mounted: boolean; backgroundReady: boolean } };
  /** Save, then run the export job for the open editor. */
  exportProject(editor: Editor, onProgress: (p: ExportProgressInfo) => void, opts?: ExportRequest): Promise<ExportOutcome>;
  /** Document keys only the host knows (route, canvasRect). */
  extras?(): Record<string, unknown>;
  emit?(type: string, data?: unknown): void;
  /** Phase 6 (`trace.add`): fetch an image URL / data URL, upload it as an asset (the normal asset
   * upload) and report its natural size. Optional: without it `trace.add` needs an assetId. */
  uploadImage?(source: string, name?: string): Promise<{ assetId: string; width: number | null; height: number | null }>;
  /** Phase 8 (`project.publish`, publishCommands.ts): save, then publish the open atlas map - the
   * GM render and the player render (editor/io/publisher.ts). */
  publishProject?(editor: Editor, opts: { wait: boolean; force: boolean }, onProgress: (p: ExportProgressInfo & { pass: string | null }) => void): Promise<PublishOutcomeInfo>;
  /** Phase 8 (`atlas.setHero`): the world's hero atlas map; null project = automatic. */
  setAtlasHero?(worldId: string | null, projectId: string | null): Promise<{ worldId: string; heroId: string | null; explicitHeroId: string | null }>;
  /** Phase 8 (`detail.create`, detailCommands.ts): crop the open atlas map into a child project
   * (editor/io/detailMapIo.ts createDetailMap). */
  createDetailMap?(editor: Editor, input: DetailMapRequest): Promise<{ projectId: string; width: number; height: number }>;
  /** Phase 8 (`detail.repullTerrain`): re-resample the child's terrain from its parent, one undo step. */
  repullTerrain?(editor: Editor): Promise<number>;
  /** Plan 12 S5 (`parent.*`, parentSyncCommands.ts): flow down / plan / push up the chain
   * (editor/io/parentSyncIo.ts). */
  parentSync?: import('./parentSyncCommands').ParentSyncHost;
  /** Phase 8 (`project.importWonderdraft`): run the server's import job; resolves the new project. */
  importWonderdraft?(input: { path?: string; worldId?: string; campaignId?: string | null; name?: string; onMissing?: string }): Promise<{ projectId: string; report: unknown }>;
  /** Phase 7 (`project.sendToMap`, sendCommands.ts): render every floor and send it to a campaign
   * map (editor/io/battlemapSend.ts). A conflict resolves `{status: 'conflict', conflicts}`. */
  sendToMap?(editor: Editor, args: import('./sendCommands').SendToMapArgs, onProgress: (p: ExportProgressInfo) => void): Promise<Record<string, unknown>>;
  /** Phase 7 (`project.saveToLibrary`): render every floor and create / update the library map. */
  saveToLibrary?(editor: Editor, args: { name?: string; description?: string; tags?: string[]; addTags?: string[]; gridSize?: number }, onProgress: (p: ExportProgressInfo) => void): Promise<Record<string, unknown>>;
  /** Phase 7 (`vtt.export`, vttCommands.ts): render one floor and write its .dd2vtt (editor/io/vttIo.ts). */
  exportVtt?(editor: Editor, opts: { floorId: string; pxPerGrid: number; grid: boolean }, onProgress: (p: ExportProgressInfo) => void): Promise<VttExportInfo>;
  /** Phase 9 (uxCommands.ts: hotkey.*, palette.open, tour.start, app.answerConsent): the app's UI
   * preferences and chrome. */
  ux?: import('./uxCommands').UxHost;
  /** Phase 7 (`vtt.import`): a .dd2vtt (a path on this PC, base64 or a URL) -> a new battlemap project. */
  importVtt?(input: { path?: string; base64?: string; url?: string; fileName?: string; name?: string; worldId?: string; campaignId?: string | null }): Promise<VttImportInfo>;
  /** Phase 9 (`soak.sample`, soakCommands.ts): heap, GPU, governor and frame numbers of the surface
   * on screen (the editor canvas, else the play map). */
  soakSurface?(opts: { gc: boolean; reset: boolean; uaMemory: boolean }): Promise<import('./soakCommands').SoakSurfaceStats>;
  /** Plan/11 UI9 (`land.fromImage`, chatCommands.ts): fetch an image (an `/api/...` path, an
   * http(s) URL or a data: URL) and return it as a grayscale mask, one byte per px (0..255, the
   * red channel). */
  loadImageMask?(url: string): Promise<{ width: number; height: number; data: Uint8Array }>;
  /** Plan/11 UI10 (`colour.fromImage`): the same fetch, as straight (not premultiplied) RGBA, 4
   * bytes per px. */
  loadImageRgba?(url: string): Promise<{ width: number; height: number; data: Uint8Array | Uint8ClampedArray }>;
  /** Plan/11 UI9 (`view.screenshot`, "Let Claude look"): the whole open map rendered so its long
   * edge is `size` px, as a PNG (base64, no data: prefix). */
  screenshot?(size: number): Promise<{ mediaType: 'image/png'; data: string; width: number; height: number }>;
  /** Phase 9 (`debug.loseContext`): drop that surface's GPU context; resolves after the rebuild when `wait`. */
  loseContext?(opts: { wait: boolean; timeoutMs: number }): Promise<import('./soakCommands').LoseContextResult>;
  /** Plan/11 Session 10 (`quality.restore`, `debug.allocationFailure`): the surface's Memory
   * Governor - restore full quality (the status bar's button) or report a failed GPU allocation
   * the way an out-of-memory would. Returns the step after. */
  governor?(action: 'get' | 'restore' | 'allocationFailure'): import('./soakCommands').GovernorState;
}

/** Phase 7 `vtt.export`, per floor. */
export interface VttExportInfo {
  floorId: string;
  url: string;
  fileName: string;
  bytes: number;
  width: number;
  height: number;
  summary: { walls: number; doors: number; secretDoors: number; lights: number; pxPerGrid: number; squares: { x: number; y: number } };
  /** Where the desktop shell saved it, when the host saved it. */
  savedTo?: string;
}

/** Phase 7 `vtt.import`. */
export interface VttImportInfo {
  projectId: string;
  name: string;
  width: number;
  height: number;
  summary: { walls: number; doors: number; lights: number; skipped: number; squares: { x: number; y: number }; pxPerSquare: number; night: number };
}

export interface PublishOutcomeInfo {
  /** What ran: `render:gm`, `render:player`, `render:both`, `stamp:...`. Empty = already current. */
  steps: string[];
  renderedAssetId: string | null;
  playerAssetId: string | null;
  /** `wait: false`: renders still encoding on the server (the ids are the previous ones). */
  pending: boolean;
  revision: number;
  ms: number;
}

export interface AutomationContext {
  host: AutomationHost;
  /** The open editor; throws a clear error when none is. */
  editor(): Editor;
}

// ------------------------------------------------------------------------------ commands

export interface AutomationCommand<A = never> {
  name: string;
  description: string;
  /** Phase 9: a short human name for the command palette ("Generate landmass"); default derived
   * from `name` (paletteForms.commandTitle). */
  title?: string;
  /** An object schema (S.obj). */
  args: JsonSchema;
  /** Closes the current undo step before running (see the header). */
  barrier?: boolean;
  /** Needs an open editor. Default true. */
  needsEditor?: boolean;
  /** Plan/11 UI6 (ED9a 2): a question the command palette asks INSIDE the palette before running
   * ("This resets 4 custom keys."), or null to run straight away. UI only - `runBatch` never asks,
   * so the automation bridge is never blocked by it. */
  confirm?: (args: A, editor: Editor | null, env: ConfirmEnv) => string | null;
  /** Plan 12 S1 (NM2): what the command writes (writeScopes.ts) - [] for a read-only command.
   * Every map-chat vocabulary command declares it (chatVocabulary.test.ts). */
  writes?: readonly WriteScope[];
  /** Optional per-call refinement of `writes` (e.g. `layer.add` by kind). Must not throw. */
  writesFor?: (args: A) => readonly WriteScope[];
  run(ctx: AutomationContext, args: A): unknown;
}

/** What a `confirm` may read besides the editor (the app's preferences). */
export interface ConfirmEnv {
  /** The hotkey overrides, binding id -> per-mode keys (useEditorUiStore). */
  keymap?(): Record<string, unknown>;
}

export interface CommandCall {
  name: string;
  args?: unknown;
}

export interface CommandResult {
  name: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface BatchResult {
  ok: boolean;
  results: CommandResult[];
  /** Index of the command that failed. */
  failedIndex?: number;
  error?: string;
  /** True when the failing step's earlier commands were undone. */
  rolledBack?: boolean;
  /** Undo steps the batch recorded. */
  steps: number;
  /** The batch's `signal` was aborted before `failedIndex` ran (error 'Stopped'). */
  stopped?: boolean;
}

export class AutomationError extends Error {
  readonly details?: unknown;
  constructor(message: string, details?: unknown) {
    super(message);
    this.details = details;
  }
}

export const NO_EDITOR = 'No map is open in the editor. Run project.open or project.create first.';

export class CommandRegistry {
  private readonly commands = new Map<string, AutomationCommand<unknown>>();

  register<A>(cmd: AutomationCommand<A>): void {
    if (this.commands.has(cmd.name)) throw new Error(`Automation command "${cmd.name}" is already registered`);
    if (cmd.args.type !== 'object') throw new Error(`"${cmd.name}": args must be an object schema`);
    assertSupported(cmd.args, cmd.name);
    this.commands.set(cmd.name, cmd as AutomationCommand<unknown>);
  }

  has(name: string): boolean {
    return this.commands.has(name);
  }

  get names(): string[] {
    return [...this.commands.keys()];
  }

  /** The palette's confirm question for this call, or null (no `confirm`, or it has nothing to
   * ask). A throwing `confirm` asks nothing - the command's own errors still apply. */
  confirmFor(name: string, args: unknown, editor: Editor | null, env: ConfirmEnv = {}): string | null {
    const cmd = this.commands.get(name);
    if (!cmd?.confirm) return null;
    try {
      return cmd.confirm(args ?? {}, editor, env);
    } catch {
      return null;
    }
  }

  /** `GET /automation/schema`. `writes` is present only when the command declares it. */
  schema(): Array<{ name: string; title?: string; description: string; args: JsonSchema; barrier: boolean; needsEditor: boolean; writes?: WriteScope[] }> {
    return [...this.commands.values()].map((c) => ({
      name: c.name,
      ...(c.title ? { title: c.title } : {}),
      description: c.description,
      args: c.args,
      barrier: !!c.barrier,
      needsEditor: c.needsEditor !== false,
      ...(c.writes ? { writes: [...c.writes] } : {}),
    }));
  }

  /** Plan 12 S1: what this call writes - `writesFor(args)` when the command refines it, else its
   * `writes`; undefined for an unknown command or one that declares nothing. */
  writesOf(name: string, args?: unknown): readonly WriteScope[] | undefined {
    const cmd = this.commands.get(name);
    if (!cmd) return undefined;
    if (cmd.writesFor) {
      try {
        return cmd.writesFor((args ?? {}) as never);
      } catch {
        // fall back to the static declaration
      }
    }
    return cmd.writes;
  }

  /** Every problem with a batch, before anything runs. */
  check(calls: CommandCall[]): string[] {
    const errors: string[] = [];
    calls.forEach((c, i) => {
      const cmd = c && typeof c.name === 'string' ? this.commands.get(c.name) : undefined;
      if (!cmd) {
        errors.push(`commands[${i}]: unknown command ${JSON.stringify(c?.name)}`);
        return;
      }
      for (const e of validate(cmd.args, c.args ?? {}, `commands[${i}](${c.name})`)) errors.push(e);
    });
    return errors;
  }

  /** `log: false` keeps a batch out of the map's Activity log (the palette's read-only picker
   * queries - snapshot.list for a dropdown is not something the DM did).
   *
   * `signal` (Plan/11 UI9, the map chat's Stop): checked before each command. Once it is aborted
   * the command in flight finishes, the next one does not start, and the unfinished step is
   * rolled back exactly like a failure - `{ ok: false, error: 'Stopped', stopped: true }`. */
  async runBatch(host: AutomationHost, calls: CommandCall[], opts: { label?: string; source?: string; log?: boolean; signal?: AbortSignal } = {}): Promise<BatchResult> {
    if (!Array.isArray(calls) || !calls.length) throw new AutomationError('Send { "commands": [ { "name": ..., "args": {...} } ] } with at least one command.');
    const problems = this.check(calls);
    if (problems.length) throw new AutomationError(`Invalid batch - nothing was run:\n${problems.join('\n')}`, problems);

    const source = opts.source ?? 'automation';
    // Plan/11 §5.6 (ED1ba 5): what the Activity log keeps of this batch - per command its
    // arguments, outcome and time, and the history step it left (for the row's "Undo").
    const t0 = now();
    const timings: Array<{ name: string; args?: unknown; ok: boolean; ms: number; error?: string }> = [];
    let seen: Editor | null = host.editor();
    let lastStep: ActivityHistoryRef | undefined;
    const log = (res: BatchResult): BatchResult => {
      if (opts.log === false) return res;
      const ed = host.editor() ?? seen;
      if (!ed) return res;
      const recorded = res.ok && res.steps > 0 ? lastStep : undefined;
      activityLogFor(ed).add({
        at: Date.now(),
        source,
        label: recorded?.label ?? opts.label ?? batchLabel(calls.map((c) => c.name)),
        calls: timings,
        ok: res.ok,
        ...(res.error ? { error: res.error } : {}),
        ...(res.failedIndex !== undefined ? { failedIndex: res.failedIndex } : {}),
        ...(res.rolledBack ? { rolledBack: true } : {}),
        steps: res.steps,
        ms: now() - t0,
        ...(recorded ? { history: recorded } : {}),
      });
      return res;
    };
    const ctx: AutomationContext = {
      host,
      editor: () => {
        const ed = host.editor();
        if (!ed) throw new AutomationError(NO_EDITOR);
        return ed;
      },
    };
    let grouped: Editor | null = null;
    let steps = 0;
    const close = async (): Promise<boolean> => {
      const ed = grouped;
      grouped = null;
      if (!ed) return false;
      await ed.idle();
      const recorded = await ed.history.endGroup();
      if (recorded) {
        steps++;
        const h = ed.history.snapshot();
        lastStep = { cursor: h.cursor, at: h.times[h.cursor - 1], label: h.labels[h.cursor - 1] };
      }
      return recorded;
    };
    const results: CommandResult[] = [];
    /** Roll the unfinished step back (it never stays redoable, ED1ba 8). */
    const rollBack = async (): Promise<boolean> => {
      const ed = grouped as Editor | null;
      if (!ed) return false;
      const recorded = await close().catch(() => false);
      if (!recorded) return false;
      steps--;
      await ed.undo();
      await ed.history.discardRedo();
      return true;
    };
    for (let i = 0; i < calls.length; i++) {
      const call = calls[i];
      const cmd = this.commands.get(call.name)!;
      if (opts.signal?.aborted) {
        const rolledBack = await rollBack();
        return log({ ok: false, results, failedIndex: i, error: 'Stopped', stopped: true, rolledBack, steps });
      }
      const tc = now();
      try {
        if (cmd.barrier) await close();
        else {
          const ed = host.editor();
          if (grouped && grouped !== ed) await close();
          if (ed && !grouped && !ed.history.grouping) {
            ed.history.beginGroup({ label: opts.label, source });
            grouped = ed;
          }
        }
        if (cmd.needsEditor !== false) ctx.editor();
        const result = await cmd.run(ctx, (call.args ?? {}) as never);
        results.push({ name: call.name, ok: true, result: result === undefined ? null : result });
        timings.push({ name: call.name, args: call.args, ok: true, ms: now() - tc });
        seen = host.editor() ?? seen;
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        results.push({ name: call.name, ok: false, error });
        timings.push({ name: call.name, args: call.args, ok: false, ms: now() - tc, error });
        // Roll the unfinished step back: the batch lands whole or not at all.
        const rolledBack = await rollBack();
        return log({ ok: false, results, failedIndex: i, error: `${call.name}: ${error}`, rolledBack, steps });
      }
    }
    await close();
    return log({ ok: true, results, steps });
  }
}
