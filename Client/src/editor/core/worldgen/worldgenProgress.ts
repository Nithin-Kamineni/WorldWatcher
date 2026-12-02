/** Plan 12 S2: the world engine's progress, per editor, for the progress card (preview 2: each
 * stage named, its time when done, a bar for the 8K write, Stop). Outside React: the engine
 * publishes, `WorldgenProgressCard` subscribes. Pure. */
import type { Editor } from '../Editor';
import { WORLD_STAGE_LABELS, type WorldStageId } from './record';

export interface StageState {
  /** A world stage id, or another run's own row id (`startStagesProgress`, e.g. the people stage). */
  id: WorldStageId | (string & {});
  label: string;
  /** Share of the bar (custom runs); world stages use their built-in weights. */
  weight?: number;
  state: 'waiting' | 'running' | 'done';
  ms: number;
  /** 0..1 within the stage (the tile write). */
  fraction: number;
}

export interface WorldgenProgressState {
  stages: StageState[];
  startedAt: number;
  /** null while running; '' when finished cleanly; 'cancelled'; or an error message. */
  ended: string | null;
  abort: AbortController;
  /** The card's title while running / when done (default: the world's). */
  titles?: { running: string; done: string };
}

export interface ProgressHandle {
  editor: Editor;
  state: WorldgenProgressState;
}

const current = new WeakMap<Editor, WorldgenProgressState | null>();
const listeners = new WeakMap<Editor, Set<() => void>>();

function emit(editor: Editor): void {
  for (const l of listeners.get(editor) ?? []) l();
}

export function onWorldgenProgress(editor: Editor, l: () => void): () => void {
  let set = listeners.get(editor);
  if (!set) listeners.set(editor, (set = new Set()));
  set.add(l);
  return () => set!.delete(l);
}

export const worldgenProgressOf = (editor: Editor): WorldgenProgressState | null => current.get(editor) ?? null;

export function startProgress(editor: Editor, ids: WorldStageId[], abort: AbortController, size: string): ProgressHandle {
  const state: WorldgenProgressState = {
    stages: ids.map((id) => ({ id, label: id === 'raster' ? `${WORLD_STAGE_LABELS.raster} at ${size}` : WORLD_STAGE_LABELS[id], state: 'waiting', ms: 0, fraction: 0 })),
    startedAt: Date.now(),
    ended: null,
    abort,
  };
  current.set(editor, state);
  emit(editor);
  return { editor, state };
}

export function stageProgress(h: ProgressHandle, id: StageState['id'], phase: 'start' | 'tick' | 'done', value: number): void {
  // a late tick from the pool after Stop / the end must not revive the run
  if (current.get(h.editor) !== h.state || h.state.ended !== null) return;
  const st = h.state.stages.find((s) => s.id === id);
  if (!st) return;
  const next: StageState = phase === 'start' ? { ...st, state: 'running', fraction: 0 } : phase === 'tick' ? { ...st, state: 'running', fraction: value } : { ...st, state: 'done', ms: value, fraction: 1 };
  h.state = { ...h.state, stages: h.state.stages.map((s) => (s.id === id ? next : s)) };
  current.set(h.editor, h.state);
  emit(h.editor);
}

/** Plan 12 S6: a run with its own rows (the people stage: Settlements, Roads, Kingdoms, ...) on the
 * same card. `weight` = each row's share of the bar. */
export function startStagesProgress(editor: Editor, rows: Array<{ id: string; label: string; weight: number }>, abort: AbortController, titles?: { running: string; done: string }): ProgressHandle {
  const state: WorldgenProgressState = {
    stages: rows.map((r) => ({ id: r.id, label: r.label, weight: r.weight, state: 'waiting', ms: 0, fraction: 0 })),
    startedAt: Date.now(),
    ended: null,
    abort,
    ...(titles ? { titles } : {}),
  };
  current.set(editor, state);
  emit(editor);
  return { editor, state };
}

/** End the run: '' / null = done, 'cancelled', or an error. A clean finish clears the card after a
 * moment (the caller's toast says what was made). */
export function finishProgress(h: ProgressHandle, ended: string | null): void {
  if (current.get(h.editor) !== h.state) return;
  h.state = { ...h.state, ended: ended ?? '' };
  current.set(h.editor, h.state);
  emit(h.editor);
  if (!ended || ended === 'cancelled') {
    const s = h.state;
    setTimeout(() => {
      if (current.get(h.editor) === s) {
        current.set(h.editor, null);
        emit(h.editor);
      }
    }, ended === 'cancelled' ? 1500 : 2500);
  }
}

export function dismissProgress(editor: Editor): void {
  current.set(editor, null);
  emit(editor);
}

/** Overall 0..1 for the bar, each stage weighted by its usual share of the time. */
export function overallFraction(s: WorldgenProgressState): number {
  const w: Record<string, number> = { plates: 0.1, relief: 0.22, climate: 0.08, water: 0.13, biomes: 0.06, raster: 0.26, paint: 0.05, rivers: 0.1 };
  let total = 0;
  let done = 0;
  for (const st of s.stages) {
    const wt = st.weight ?? w[st.id] ?? 0;
    total += wt;
    done += wt * (st.state === 'done' ? 1 : st.state === 'running' ? Math.max(0.1, st.fraction) : 0);
  }
  return total ? done / total : 0;
}
