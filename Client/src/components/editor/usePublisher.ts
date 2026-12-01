/** Publish to the Atlas (Phase 8) - the state machine behind EditorPublish.tsx's chrome. Knows
 * whether the map is behind its last publish (render keys vs the server's publish state,
 * recomputed after each save while the browser is idle - never per frame), runs a publish, and
 * `leave(go)` publishes on the way out when the PICTURE changed (a pin-only session just stamps -
 * one request). Unless the DM turned that off under Publish ▾ (`publishOnLeave`). */
import { useCallback, useEffect, useRef, useState } from 'react';
import { connectRoom } from '../../api/ws';
import { getPublishState, mapProjectRoom, stampPublish, type ApiPublishState } from '../../api/resources/mapPublish';
import type { Editor } from '../../editor/core/Editor';
import { planPublish, type PublishVariant } from '../../editor/core/atlas/publishPlan';
import { renderKeys } from '../../editor/core/atlas/renderKey';
import type { EditorScene } from '../../editor/render/EditorScene';
import { publishMap, type PublishOutcome, type PublishProgress } from '../../editor/io/publisher';
import { useEditorUiStore } from '../../store/useEditorUiStore';

export type PublishNeed = 'unknown' | 'never' | 'render' | 'stamp' | 'current';

export interface PublishRun {
  progress: PublishProgress | null;
  /** Passes seen so far, in order, with their last progress (for one bar each). */
  passes: Array<{ variant: PublishVariant; progress: number; message: string; done: boolean }>;
  outcome: PublishOutcome | null;
  error: string | null;
  abort: AbortController;
  leaving: boolean;
}

export interface Publisher {
  enabled: boolean;
  need: PublishNeed;
  state: ApiPublishState | null;
  run: PublishRun | null;
  publish(opts?: { force?: boolean }): void;
  cancel(): void;
  dismiss(): void;
  /** Publish if the picture changed, then call `go` (also on Skip / failure). */
  leave(go: () => void): void;
}

const idle = (fn: () => void) => {
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  if (w.requestIdleCallback) w.requestIdleCallback(fn, { timeout: 3000 });
  else window.setTimeout(fn, 200);
};

function needOf(editor: Editor, state: ApiPublishState | null): PublishNeed {
  if (!state) return 'unknown';
  if (!state.rendered_asset_id && !state.gm) return 'never';
  const steps = planPublish(renderKeys(editor.doc), state, editor.revision);
  if (steps.some((s) => s.kind === 'render')) return 'render';
  return steps.length ? 'stamp' : 'current';
}

export function usePublisher(editor: Editor, getScene: () => EditorScene | null | undefined, show: (m: string, s?: 'info' | 'warning' | 'error' | 'success') => void): Publisher {
  const enabled = editor.doc.mode === 'atlas';
  const [state, setState] = useState<ApiPublishState | null>(null);
  const [need, setNeed] = useState<PublishNeed>('unknown');
  const [run, setRun] = useState<PublishRun | null>(null);
  const runRef = useRef<PublishRun | null>(null);
  runRef.current = run;
  const stateRef = useRef<ApiPublishState | null>(null);
  stateRef.current = state;

  const refreshState = useCallback(async () => {
    try {
      const s = await getPublishState(editor.projectId);
      setState(s);
      return s;
    } catch {
      return null;
    }
  }, [editor]);

  // Server state on open and whenever anything publishes this map (another tab, automation).
  useEffect(() => {
    if (!enabled) return;
    void refreshState();
    return connectRoom(mapProjectRoom(editor.projectId), (m) => {
      if (m.type === 'project-published') void refreshState();
    });
  }, [editor, enabled, refreshState]);

  // Recompute "behind the publish?" after each save (and when the state changes), in idle time.
  // Render keys are incremental (core/atlas/renderKey.ts), so this is cheap even at 50k stamps.
  useEffect(() => {
    if (!enabled) return;
    let lastSeen = '';
    let pending = false;
    const check = () => {
      const tag = `${editor.status}:${editor.revision}:${stateRef.current?.revision ?? ''}:${stateRef.current?.gm?.key ?? ''}:${stateRef.current?.player?.key ?? ''}`;
      if (editor.status !== 'saved' || tag === lastSeen || pending) return;
      lastSeen = tag;
      pending = true;
      idle(() => {
        pending = false;
        const st = stateRef.current;
        const n = needOf(editor, st);
        setNeed(n);
        // Only the revision moved (pins, layer names...): the published picture IS current, so
        // say so right away - one request, no render - and the Atlas's "edited since last
        // publish" never lights up for a pin edit. A real change waits for Publish / leaving.
        if (n === 'stamp' && st && !runRef.current) {
          const keys = renderKeys(editor.doc);
          const revision = editor.revision;
          void (async () => {
            try {
              for (const step of planPublish(keys, st, revision)) {
                if (step.kind !== 'stamp') continue;
                await stampPublish(editor.projectId, {
                  variant: step.variant,
                  revision,
                  render_key: step.variant === 'player' ? keys.player : keys.gm,
                  ...(step.variant === 'both' ? { player_render_key: keys.player } : {}),
                });
              }
              await refreshState();
            } catch {
              // A stale key (another tab published) - the next check sorts it out.
            }
          })();
        }
      });
    };
    check();
    return editor.subscribe(check);
  }, [editor, enabled, state, refreshState]);

  const start = useCallback(
    (opts: { force?: boolean; leaving?: boolean; wait?: boolean }, after?: (ok: boolean) => void) => {
      const scene = getScene();
      const busy = !!runRef.current && !runRef.current.outcome && !runRef.current.error;
      if (!enabled || !scene || busy) return;
      const abort = new AbortController();
      const fresh: PublishRun = { progress: null, passes: [], outcome: null, error: null, abort, leaving: !!opts.leaving };
      setRun(fresh);
      void (async () => {
        try {
          const outcome = await publishMap(
            scene,
            editor,
            (p) =>
              setRun((r) => {
                if (!r || r.abort !== abort) return r;
                const passes = [...r.passes];
                if (p.pass) {
                  const i = passes.findIndex((x) => x.variant === p.pass);
                  const local = p.passCount ? Math.min(1, Math.max(0, p.progress * p.passCount - (p.passIndex - 1))) : 0;
                  const row = { variant: p.pass, progress: local, message: p.message, done: p.phase === 'done' };
                  if (i < 0) {
                    for (const x of passes) x.done = true;
                    passes.push(row);
                  } else passes[i] = row;
                }
                return { ...r, progress: p, passes };
              }),
            abort.signal,
            { force: opts.force, wait: opts.wait },
          );
          setRun((r) => (r && r.abort === abort ? { ...r, outcome, passes: r.passes.map((x) => ({ ...x, done: true, progress: 1 })) } : r));
          const s = await refreshState();
          if (s) setNeed(needOf(editor, s));
          after?.(true);
        } catch (e) {
          const cancelled = e instanceof DOMException && e.name === 'AbortError';
          const msg = cancelled ? 'Publish cancelled.' : e instanceof Error ? e.message : String(e);
          setRun((r) => (r && r.abort === abort ? { ...r, error: msg } : r));
          if (!cancelled && !opts.leaving) show(`Publish failed: ${msg}`, 'error');
          after?.(false);
        }
      })();
    },
    [editor, enabled, getScene, refreshState, show],
  );

  // A finished publish card fades out by itself; errors stay until dismissed.
  useEffect(() => {
    if (!run?.outcome || run.leaving) return;
    const t = window.setTimeout(() => setRun((r) => (r === run ? null : r)), 3500);
    return () => window.clearTimeout(t);
  }, [run]);

  const leave = useCallback(
    (go: () => void) => {
      if (!enabled || !getScene()) return go();
      const current = runRef.current;
      if (current && !current.outcome && !current.error) {
        // A publish is already rendering: let it finish its upload, then go.
        setRun({ ...current, leaving: true });
        const t = window.setInterval(() => {
          const r = runRef.current;
          if (!r || r.outcome || r.error) {
            window.clearInterval(t);
            go();
          }
        }, 100);
        return;
      }
      // The DM switched publish-on-leave off (Publish ▾): leaving never renders.
      if (!useEditorUiStore.getState().publishOnLeave) return go();
      // Nothing changed since the last publish and nothing unsaved: leave right away.
      if (!editor.dirty && (need === 'current' || need === 'unknown')) return go();
      start({ leaving: true, wait: false }, () => go());
    },
    [editor, enabled, getScene, need, start],
  );

  return {
    enabled,
    need,
    state,
    run,
    publish: (opts) => start({ force: opts?.force, wait: true }),
    cancel: () => runRef.current?.abort.abort(),
    dismiss: () => setRun(null),
    leave,
  };
}
