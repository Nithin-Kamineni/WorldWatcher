/** Small EditorPage hooks (Phase 9), kept out of the page file so several agents' edits there stay
 * one line each. */
import { useCallback, useContext, useEffect, useRef, useSyncExternalStore } from 'react';
import { UNSAFE_NavigationContext } from 'react-router-dom';
import type { Editor } from '../../editor/core/Editor';

/** `${width}x${height}` of the map canvas; re-renders only when that changes (a canvas resize).
 * EditorPage keys the canvas on it: a resized map gets a fresh scene built for its new size. */
export function useEditorCanvasKey(editor: Editor): string {
  return useSyncExternalStore(
    (cb) => editor.subscribe(cb),
    () => `${editor.doc.canvas.width}x${editor.doc.canvas.height}`,
  );
}

type NavFn = (...args: unknown[]) => void;
interface PatchableNavigator {
  push: NavFn;
  replace: NavFn;
}

/** Navigation API (Chromium): what we use of it. */
interface NavigateEventLike extends Event {
  navigationType: 'push' | 'replace' | 'reload' | 'traverse';
  cancelable: boolean;
  destination: { url: string; key: string | null; sameDocument: boolean };
}
interface NavigationLike extends EventTarget {
  traverseTo(key: string): { finished: Promise<unknown> };
}

function pathOf(to: unknown): string | null {
  if (typeof to === 'string') return new URL(to, window.location.href).pathname;
  if (to && typeof to === 'object' && 'pathname' in to) return String((to as { pathname?: string }).pathname ?? window.location.pathname);
  return null;
}

/** ED8a 1: leaving the editor by ANY route - an in-app link or `navigate()` (React Router's
 * navigator, patched while mounted: BrowserRouter has no data-router `useBlocker`), or the
 * browser's Back / Forward (the Navigation API's cancelable traverse, Chromium) - first runs
 * `leave(go)` (the publisher's quick publish-on-leave, `wait: false`), then goes. Navigation within
 * the editor (same path, ?query changes) is never held.
 *
 * Returns `bypass(fn)`: run `fn` with the guard off (the top bar's own Back already ran `leave`, a
 * rename's URL update is not leaving). */
export function useLeaveBlocker(active: boolean, leave: (go: () => void) => void): (fn: () => void) => void {
  const ctx = useContext(UNSAFE_NavigationContext) as unknown as { navigator: PatchableNavigator } | null;
  const navigator = ctx?.navigator ?? null;
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  const bypassing = useRef(false);
  const holding = useRef(false);

  const bypass = useCallback((fn: () => void) => {
    bypassing.current = true;
    try {
      fn();
    } finally {
      bypassing.current = false;
    }
  }, []);

  // In-app navigation: React Router's push / replace.
  useEffect(() => {
    if (!active || !navigator || typeof navigator.push !== 'function') return;
    const push = navigator.push;
    const replace = navigator.replace;
    const wrap =
      (orig: NavFn): NavFn =>
      (...args) => {
        const dest = pathOf(args[0]);
        if (bypassing.current || holding.current || !dest || dest === window.location.pathname) return orig.apply(navigator, args);
        holding.current = true;
        leaveRef.current(() => {
          holding.current = false;
          bypass(() => orig.apply(navigator, args));
        });
      };
    navigator.push = wrap(push);
    navigator.replace = wrap(replace);
    return () => {
      navigator.push = push;
      navigator.replace = replace;
    };
  }, [active, navigator, bypass]);

  // Browser Back / Forward: hold the traversal while the publish-on-leave runs, then redo it.
  useEffect(() => {
    const nav = (window as unknown as { navigation?: NavigationLike }).navigation;
    if (!active || !nav) return;
    let redoing = false;
    const onNavigate = (ev: Event) => {
      const e = ev as NavigateEventLike;
      if (e.navigationType !== 'traverse' || redoing || bypassing.current || holding.current || !e.cancelable || !e.destination?.sameDocument || !e.destination.key) return;
      if (new URL(e.destination.url).pathname === window.location.pathname) return;
      const key = e.destination.key;
      e.preventDefault();
      holding.current = true;
      leaveRef.current(() => {
        holding.current = false;
        redoing = true;
        // Next task: never start a navigation from inside the navigate event's dispatch.
        window.setTimeout(() => {
          try {
            nav
              .traverseTo(key)
              .finished.catch(() => undefined)
              .finally(() => {
                redoing = false;
              });
          } catch {
            redoing = false;
          }
        }, 0);
      });
    };
    nav.addEventListener('navigate', onNavigate);
    return () => nav.removeEventListener('navigate', onNavigate);
  }, [active]);

  return bypass;
}
