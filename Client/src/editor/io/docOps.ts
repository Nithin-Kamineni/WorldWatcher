/** Phase 9 document operations, the browser half: snapshots, rename, duplicate, templates and the
 * canvas resize. ONE implementation shared by the editor's UI (Snapshot button, title, Map menu,
 * New-map dialog) and the automation bridge (rendererHost -> docopsCommands.ts), so they can't
 * drift.
 *
 * Rule for everything that copies or replaces the server's document: save first. A snapshot, a
 * duplicate or a template is of what is SAVED, and a restore / resize must never lose an edit. */
import { apiMapProjectToSummary } from '../../api/adapters';
import {
  createMapProjectSnapshot,
  deleteMapProjectSnapshot,
  duplicateMapProject,
  instantiateMapTemplate,
  listMapProjectSnapshots,
  listMapTemplates,
  patchMapProject,
  renameMapProjectSnapshot,
  restoreMapProjectSnapshot,
  saveProjectAsTemplate,
  type ApiMapTemplate,
  type ApiSnapshot,
} from '../../api/resources/mapProjects';
import { useMapProjectStore } from '../../store/useMapProjectStore';
import { useEditorUiStore } from '../../store/useEditorUiStore';
import type { Editor } from '../core/Editor';
import type { AutomationHost, CommandCall } from '../core/automation/registry';
import type { SnapshotRow, TemplateRow } from '../core/automation/docopsCommands';
import { applyResize, type ResizeExtras, type ResizeOutcome } from '../core/canvas/resizeCommand';
import { applyGlobeReady, type GlobeReadyOptions, type GlobeReadyOutcome } from '../core/canvas/globeReadyCommand';
import type { ResizePlan } from '../core/canvas/resize';
import { builtinTemplate, type BuiltinTemplateId } from '../core/templates/builtins';
import { requestEditorReload } from './editorReload';

export const snapshotRow = (s: ApiSnapshot): SnapshotRow => ({ id: s.id, name: s.name, auto: s.auto, createdAt: s.created_at });
export const templateRow = (t: ApiMapTemplate): TemplateRow => ({ id: t.id, name: t.name, mode: t.mode, width: t.width, height: t.height, description: t.description, builtin: false, thumbnailAssetId: t.thumbnail_asset_id });

/** Snapshot list subscribers (the top-bar popover refreshes when automation changes the list). */
const snapshotListeners = new Set<(projectId: string) => void>();
export function onSnapshotsChanged(fn: (projectId: string) => void): () => void {
  snapshotListeners.add(fn);
  return () => snapshotListeners.delete(fn);
}
const snapshotsChanged = (projectId: string) => snapshotListeners.forEach((l) => l(projectId));

/** Save now if anything is unsaved; throws with the reason when the save fails. */
export async function saveFirst(editor: Editor): Promise<void> {
  if (editor.status === 'conflict') throw new Error('This map was changed in another tab - reload or keep a copy first.');
  await editor.idle();
  if (!editor.dirty && editor.status !== 'saving') return;
  const ok = await editor.save();
  if (!ok || editor.dirty) {
    // Another edit landed during the save: one more pass.
    const again = await editor.save();
    if (!again) throw new Error(`Saving failed: ${editor.lastError ?? editor.status}`);
  }
}

// ------------------------------------------------------------------------------ snapshots

export async function listSnapshots(editor: Editor): Promise<SnapshotRow[]> {
  return (await listMapProjectSnapshots(editor.projectId)).map(snapshotRow);
}

export async function createSnapshot(editor: Editor, name: string, auto = false): Promise<SnapshotRow> {
  await saveFirst(editor);
  const row = snapshotRow(await createMapProjectSnapshot(editor.projectId, name, auto));
  snapshotsChanged(editor.projectId);
  return row;
}

export async function renameSnapshot(editor: Editor, id: string, name: string): Promise<SnapshotRow> {
  const row = snapshotRow(await renameMapProjectSnapshot(editor.projectId, id, name));
  snapshotsChanged(editor.projectId);
  return row;
}

export async function deleteSnapshot(editor: Editor, id: string): Promise<void> {
  await deleteMapProjectSnapshot(editor.projectId, id);
  snapshotsChanged(editor.projectId);
}

/** Save, restore on the server (it keeps an automatic "Before restoring …" snapshot of what is
 * replaced), then reopen the editor on the restored document. Resolves the fresh editor. */
export async function restoreSnapshot(editor: Editor, id: string): Promise<Editor> {
  await saveFirst(editor);
  const res = await restoreMapProjectSnapshot(editor.projectId, id);
  useMapProjectStore.getState().upsert(apiMapProjectToSummary(res));
  const fresh = await requestEditorReload(editor.projectId);
  snapshotsChanged(editor.projectId);
  return fresh;
}

// ------------------------------------------------------------------------------ project

/** A navigator the editor page installs, so a rename can move the address bar to the new slug. */
let replaceUrl: ((projectId: string) => void) | null = null;
export function setDocOpsUrlUpdater(fn: ((projectId: string) => void) | null): void {
  replaceUrl = fn;
}

export async function renameProject(editor: Editor, name: string): Promise<{ name: string; slug: string | null; revision: number }> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('The name cannot be empty.');
  if (trimmed === editor.name) return { name: trimmed, slug: useMapProjectStore.getState().projects.find((p) => p.id === editor.projectId)?.slug ?? null, revision: editor.revision };
  await saveFirst(editor);
  const res = await patchMapProject(editor.projectId, editor.revision, { name: trimmed });
  editor.revision = res.revision;
  editor.name = res.name;
  // The journal is keyed on the revision it builds on: nothing is unsaved, so start it afresh.
  if (!editor.dirty) await editor.journal.reset(editor.projectId, editor.revision);
  useMapProjectStore.getState().upsert(apiMapProjectToSummary(res));
  editor.emit();
  replaceUrl?.(editor.projectId);
  return { name: res.name, slug: res.slug, revision: res.revision };
}

export async function duplicateProject(editor: Editor, name?: string): Promise<{ projectId: string; name: string; worldId: string }> {
  await saveFirst(editor);
  const res = await duplicateMapProject(editor.projectId, { name: name?.trim() || `${editor.name} (copy)` });
  useMapProjectStore.getState().upsert(apiMapProjectToSummary(res));
  return { projectId: res.id, name: res.name, worldId: res.world_id };
}

/** Duplicate a project that is NOT open (the project lists). */
export async function duplicateProjectById(projectId: string, name: string): Promise<{ projectId: string; name: string; worldId: string }> {
  const res = await duplicateMapProject(projectId, { name });
  useMapProjectStore.getState().upsert(apiMapProjectToSummary(res));
  return { projectId: res.id, name: res.name, worldId: res.world_id };
}

// ------------------------------------------------------------------------------ templates

const templateListeners = new Set<() => void>();
export function onTemplatesChanged(fn: () => void): () => void {
  templateListeners.add(fn);
  return () => templateListeners.delete(fn);
}

export async function saveAsTemplate(editor: Editor, name: string, description?: string): Promise<TemplateRow> {
  await saveFirst(editor);
  const row = templateRow(await saveProjectAsTemplate(editor.projectId, { name, ...(description ? { description } : {}) }));
  templateListeners.forEach((l) => l());
  return row;
}

export async function saveProjectIdAsTemplate(projectId: string, name: string, description?: string): Promise<TemplateRow> {
  const row = templateRow(await saveProjectAsTemplate(projectId, { name, ...(description ? { description } : {}) }));
  templateListeners.forEach((l) => l());
  return row;
}

export async function listTemplates(mode?: 'atlas' | 'battlemap'): Promise<TemplateRow[]> {
  return (await listMapTemplates(mode)).map(templateRow);
}

export async function instantiateTemplate(templateId: string, input: { worldId: string; campaignId: string | null; name: string }): Promise<{ projectId: string; worldId: string }> {
  const res = await instantiateMapTemplate(templateId, { world_id: input.worldId, campaign_id: input.campaignId, name: input.name });
  useMapProjectStore.getState().upsert(apiMapProjectToSummary(res));
  return { projectId: res.id, worldId: res.world_id };
}

/** A recipe built by the New Map dialog itself (Plan/10 GLB-S3 "Generate land now"): commands run
 * over the fresh map as one undo step, then `done` is the editor's toast. */
export interface CreationRecipe {
  /** The undo step's label. */
  label: string;
  commands: CommandCall[];
  /** Shown once it ran ("Generated continents on the globe ..."). */
  done: string;
}

/** A recipe waiting for its new project's editor to open: a built-in (New map > From template) or
 * one the dialog built (`requestCreationRecipe`). */
const pendingRecipes = new Map<string, BuiltinTemplateId | CreationRecipe>();

/** New map, blank but with work to do on open (Plan/10 GLB-S3: generate land on the sphere). The
 * editor page runs it once the map is open and drawing (`runPendingRecipe`) - the same automation
 * commands the wizard and the AI bridge use, one undo step, then a save. Per tab. */
export function requestCreationRecipe(projectId: string, recipe: CreationRecipe): void {
  pendingRecipes.set(projectId, recipe);
}

/** New map from a built-in (UI path): create the blank project and remember the recipe; the
 * editor page runs it once the map is open (`runPendingRecipe`). Resolves the new project. */
export async function createFromBuiltin(id: BuiltinTemplateId, input: { worldId: string; campaignId: string | null; name: string }): Promise<{ projectId: string; worldId: string }> {
  const t = builtinTemplate(id);
  if (!t) throw new Error(`No built-in template "${id}".`);
  const row = await useMapProjectStore.getState().create({
    worldId: input.worldId,
    campaignId: input.campaignId,
    name: input.name.trim() || t.name,
    mode: t.mode,
    width: t.create.width,
    height: t.create.height,
    ...(t.create.units ? { units: t.create.units } : {}),
    ...(t.create.pxPerSquare ? { pxPerSquare: t.create.pxPerSquare, feetPerSquare: 5 } : {}),
  });
  pendingRecipes.set(row.id, id);
  return { projectId: row.id, worldId: row.worldId };
}

/** EditorPage, once the editor is open and drawing: run the recipe this project was created
 * with, as one undo step ("Template: <name>", or a creation recipe's own label), then save.
 * Resolves the toast to show, or null for other projects. */
export async function runPendingRecipe(editor: Editor, host: AutomationHost): Promise<string | null> {
  const pending = pendingRecipes.get(editor.projectId);
  if (!pending) return null;
  pendingRecipes.delete(editor.projectId);
  const { createAutomationRegistry } = await import('../core/automation');
  if (typeof pending !== 'string') {
    const res = await createAutomationRegistry().runBatch(host, pending.commands, { label: pending.label, source: 'new-map' });
    if (!res.ok) throw new Error(`${pending.label} stopped at step ${res.failedIndex}: ${res.error}`);
    await editor.save();
    return pending.done;
  }
  const t = builtinTemplate(pending)!;
  const res = await createAutomationRegistry().runBatch(host, t.commands, { label: `Template: ${t.name}`, source: 'template' });
  if (!res.ok) throw new Error(`The "${t.name}" template stopped at step ${res.failedIndex}: ${res.error}`);
  await editor.save();
  return `Started from the “${t.name}” template - undo (Ctrl+Z) takes it back to a blank map`;
}

/** The smallest AutomationHost for running a recipe on an open editor (no navigation). */
export function editorOnlyHost(editor: Editor, viewSize: () => { width: number; height: number } | null): AutomationHost {
  const no = () => Promise.reject(new Error('Not available while applying a template.'));
  return { editor: () => editor, viewSize, listProjects: no, createProject: no, openProject: async () => editor, navigate: no, exportProject: no };
}

// ------------------------------------------------------------------------------ canvas

/** "Before canvas size · 29 Nov 14:32" - the automatic snapshot's name. */
function autoName(label: string): string {
  const d = new Date();
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `Before ${label.toLowerCase()} · ${d.getDate()} ${months[d.getMonth()]} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Save, keep an automatic snapshot, resize as one undo step, then save the new size (the server's
 * width / height columns follow the document). */
export async function resizeCanvas(editor: Editor, plan: ResizePlan, label: string, extras?: ResizeExtras): Promise<ResizeOutcome> {
  await saveFirst(editor);
  await createMapProjectSnapshot(editor.projectId, autoName(label), true);
  snapshotsChanged(editor.projectId);
  const out = await applyResize(editor, plan, label, extras);
  await editor.save();
  const row = useMapProjectStore.getState().projects.find((p) => p.id === editor.projectId);
  if (row) useMapProjectStore.getState().upsert({ ...row, width: editor.doc.canvas.width, height: editor.doc.canvas.height, revision: editor.revision });
  return out;
}

/** Plan/10 GLB3 "Make globe-ready": pad to 2:1 through `resizeCanvas` (save + automatic snapshot
 * first, one undo step), or just flip the projection on a map that is already 2:1; saves after. */
export async function makeGlobeReady(editor: Editor, opts: GlobeReadyOptions): Promise<GlobeReadyOutcome> {
  const out = await applyGlobeReady(editor, opts, resizeCanvas);
  if (out.action === 'flipped') await editor.save();
  return out;
}

export function setMinimapVisible(visible: boolean): void {
  useEditorUiStore.getState().setMinimapVisible(visible);
}
