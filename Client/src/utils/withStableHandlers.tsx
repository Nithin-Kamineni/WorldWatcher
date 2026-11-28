import { memo, useRef, type ComponentType } from 'react';

type AnyFn = (...args: never[]) => unknown;

/**
 * `memo(Inner)` that also survives a parent passing fresh closures on every render.
 *
 * MapPage rebuilds every handler on every render (they close over the floor), so plain `memo`
 * never skips and a token drop re-rendered the toolbar, sidebar and initiative bar - ~20 ms of
 * MUI reconciliation per drop (Phase P perf proof). The wrapper is cheap and always renders; it
 * swaps each function prop for a proxy with a stable identity that calls the LATEST function,
 * so the memoised inner component re-renders only when a non-function prop changes.
 *
 * Rules: function props must be event handlers (called after render, never during it), and a
 * prop that holds a function on one render and `undefined` on another keeps that distinction.
 */
export function withStableHandlers<P extends object>(Inner: ComponentType<P>): ComponentType<P> {
  const MemoInner = memo(Inner) as unknown as ComponentType<P>;
  function StableHandlers(props: P) {
    const latest = useRef(props);
    // Assigned during render on purpose: a child's layout effect may call a handler before this
    // component's own effects would run.
    latest.current = props;
    const proxies = useRef(new Map<string, AnyFn>());
    const passed: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      if (typeof value !== 'function') {
        passed[key] = value;
        continue;
      }
      let proxy = proxies.current.get(key);
      if (!proxy) {
        proxy = ((...args: never[]) => (latest.current as Record<string, AnyFn>)[key](...args)) as AnyFn;
        proxies.current.set(key, proxy);
      }
      passed[key] = proxy;
    }
    return <MemoInner {...(passed as P)} />;
  }
  StableHandlers.displayName = `Stable(${Inner.displayName ?? Inner.name ?? 'Component'})`;
  return StableHandlers;
}
