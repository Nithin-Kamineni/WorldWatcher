/** The map chat's hands on the editor (Plan/11 UI9): the `PlanRunner` a PlanPreview drives, the
 * backend's read-only `editor_query`, plan validation and the compact map summary sent with each
 * message. Everything runs through the SAME registry path as the command palette and the desktop
 * bridge (`runCommandsInApp` - one batch = one undo step, the bridge's queue when it is mounted),
 * with source 'chat', so the Activity log and History show ✦ for it. */
import type { Editor } from '../../../editor/core/Editor';
import type { BatchResult, CommandCall } from '../../../editor/core/automation/registry';
import type { PlanRunner } from '../../../editor/core/chat/planPreview';
import { isReadOnlyQuery, vocabularyText } from '../../../editor/core/chat/chatVocabulary';
import { getActiveEditor } from '../../../automation/activeEditor';
import { paletteRegistry } from '../paletteRun';
import type { MapChatPlan, WireImage } from './mapChatProtocol';
import type { ChatScope } from './chatSession';

const noNavigate = () => undefined;

async function runInApp(calls: CommandCall[], opts: { label?: string; signal?: AbortSignal; log?: boolean }): Promise<BatchResult> {
  const { runCommandsInApp } = await import('../../../automation/rendererHost');
  return runCommandsInApp(calls, { label: opts.label, source: 'chat', navigate: noNavigate, ...(opts.signal ? { signal: opts.signal } : {}), ...(opts.log === false ? { log: false } : {}) });
}

let seeded: Set<string> | null = null;
/** Commands with a `seed` argument (a step of them can be re-rolled). */
function takesSeed(name: string): boolean {
  seeded ??= new Set(paletteRegistry().schema().filter((c) => !!c.args.properties?.seed).map((c) => c.name));
  return seeded.has(name);
}

/** The PlanRunner for this editor: batches through the app's registry (the bridge's queue when it
 * is mounted - the same path as the palette), history ops on the editor. */
export function createChatRunner(editor: Editor): PlanRunner {
  return {
    takesSeed,
    historyCursor: () => editor.history.snapshot().cursor,
    run: (calls, opts) => runInApp(calls, { label: opts.label, signal: opts.signal }),
    undo: async () => {
      const before = editor.history.snapshot().cursor;
      await editor.undo();
      return editor.history.snapshot().cursor < before;
    },
    discardRedo: () => editor.history.discardRedo(),
    idle: () => editor.idle(),
    mergeLast: async (n, label) => {
      await editor.history.mergeLast(n, { label, source: 'chat' });
    },
    snapshot: async (name) => {
      await runInApp([{ name: 'snapshot.create', args: { name, auto: true } }], { log: false });
    },
  };
}

/** The backend's `editor_query`: a read-only registry command, never a write. */
export async function runChatQuery(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (!isReadOnlyQuery(name)) throw new Error(`${name} is not a read-only query the map chat may run`);
  const res = await runInApp([{ name, args: args ?? {} }], { log: false });
  if (!res.ok) throw new Error(res.error ?? `${name} failed`);
  return res.results[0]?.result ?? null;
}

/** Every problem with a plan, per step ("Step 3 (Rivers): …"), before anything runs. [] = fine. */
export function checkPlan(plan: MapChatPlan): string[] {
  const registry = paletteRegistry();
  const out: string[] = [];
  if (!plan || !Array.isArray(plan.steps) || !plan.steps.length) return ['The plan has no steps.'];
  plan.steps.forEach((step, i) => {
    const calls = Array.isArray(step?.commands) ? step.commands : [];
    if (!calls.length) {
      out.push(`Step ${i + 1} (${step?.label ?? '?'}): no commands`);
      return;
    }
    for (const e of registry.check(calls)) out.push(`Step ${i + 1} (${step.label}): ${e}`);
  });
  return out;
}

let vocabCache: string | null = null;
/** The curated map-chat vocabulary as text (sent with each message; the server uses it once per
 * Claude session). */
export function chatVocabulary(): string {
  if (vocabCache === null) vocabCache = vocabularyText(paletteRegistry());
  return vocabCache;
}

const MAX_PLACES = 80;

/** A compact text summary of the open map (Plan/11 §5.10b): what Claude reads instead of a
 * picture. A few hundred characters, not the document. */
export function mapSummary(editor: Editor, scope: ChatScope): string {
  const doc = editor.doc;
  const c = doc.canvas;
  const lines: string[] = [];
  lines.push(`Map "${editor.name}" · ${doc.mode} · ${c.width}x${c.height} px · ${c.units.perPixel} ${c.units.name}/px${c.projection === 'equirect' ? ' · globe (equirect)' : ''}`);
  const overrides = Object.keys(doc.themeOverrides ?? {}).length;
  lines.push(`Theme: ${doc.themeId}${overrides ? ` (+${overrides} overrides)` : ''}`);
  const layers = doc.groups.flatMap((g) => g.layers.map((l) => `${g.id}/${l.kind} "${l.name}" (${l.id})${l.visible ? '' : ' hidden'}${l.locked ? ' locked' : ''}${editor.raster.get(l.id) ? ` ${editor.raster.get(l.id)!.tileCount} tiles` : ''}`));
  lines.push(`Layers: ${layers.join('; ')}`);
  const objects = Object.values(doc.objects).reduce((s, a) => s + a.length, 0);
  lines.push(
    `Counts: labels ${doc.labels.length}, paths ${doc.paths.length}, territories ${doc.regions.length}, shapes ${doc.shapes?.length ?? 0}, pins ${doc.pins.length}, rivers ${(doc.rivers ?? []).length}, stamps ${objects}, overlays ${doc.overlays?.length ?? 0}`,
  );
  const places = [...new Set(doc.labels.map((l) => l.text.replace(/\s+/g, ' ').trim()).filter(Boolean))];
  if (places.length) lines.push(`Places: ${places.slice(0, MAX_PLACES).join(', ')}${places.length > MAX_PLACES ? `, … (+${places.length - MAX_PLACES})` : ''}`);
  if (scope === 'visible') {
    const view = getActiveEditor()?.scene.viewSize;
    const r = view ? editor.camera.visibleWorldRect(view.width, view.height) : null;
    lines.push(r ? `Scope: the visible area x ${Math.round(r.x)}, y ${Math.round(r.y)}, ${Math.round(r.width)}x${Math.round(r.height)} px - keep changes inside it` : 'Scope: the visible area');
  } else if (scope === 'selection') {
    lines.push('Scope: the current selection only (editor_query select.get lists it)');
  } else lines.push('Scope: the whole map');
  return lines.join('\n');
}

/** "Let Claude look": one 512 px render of the map through `view.screenshot`. */
export async function lookAtMap(size: number): Promise<WireImage> {
  const res = await runInApp([{ name: 'view.screenshot', args: { size } }], { log: false });
  if (!res.ok) throw new Error(res.error ?? 'Could not take a picture of the map');
  const shot = res.results[0]?.result as { mediaType?: string; data?: string } | null;
  if (!shot?.data) throw new Error('Could not take a picture of the map');
  const mediaType = shot.mediaType === 'image/jpeg' || shot.mediaType === 'image/webp' ? shot.mediaType : 'image/png';
  return { name: 'map view.png', role: 'view', mediaType, data: shot.data.replace(/^data:[^,]*,/, '') };
}
