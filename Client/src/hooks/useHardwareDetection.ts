import { useCallback, useEffect, useRef, useState } from 'react';
import { detectHardware, pickProfile, preferredRenderer } from '../engine/hardware';
import { useEditorUiStore } from '../store/useEditorUiStore';

/** Runs hardware detection + the 2-second benchmark and stores the result (once per PC unless
 * asked again). Shared by the consent dialog and Settings > Performance. */
export function useHardwareDetection(autoRun: boolean) {
  const facts = useEditorUiStore((s) => s.facts);
  const setDetection = useEditorUiStore((s) => s.setDetection);
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);

  const run = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    try {
      const detected = await detectHardware();
      const canRender = detected.webgpu || detected.webgl2;
      // Pixi loads only when the benchmark actually runs, so Settings does not ship the engine.
      const runBenchmark = canRender ? (await import('../engine/benchmark')).runBenchmark : null;
      const bench = runBenchmark ? await runBenchmark(preferredRenderer(detected, useEditorUiStore.getState().forceWebGL2)) : null;
      const pick = pickProfile(detected, bench);
      setDetection(detected, bench, pick.id, pick.reasons);
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  }, [setDetection]);

  useEffect(() => {
    if (autoRun && !facts) void run();
  }, [autoRun, facts, run]);

  return { running, run };
}
