import { useEffect, useRef } from 'react';
import { useTheme } from '@mui/material/styles';
import { PixiHost } from '../../engine/PixiHost';
import type { RendererPreference } from '../../engine/hardware';
import { EditorScene } from '../../editor/render/EditorScene';
import { attachCanvasInput } from '../../editor/render/CanvasInput';
import { useEditor } from './EditorContext';

export interface EditorCanvasHandle {
  scene: EditorScene;
  host: PixiHost;
}

declare global {
  interface Window {
    /** Dev/e2e handle on the open editor (Plan/04 §2.3 `window.worldwatcher.editor`). */
    __wwEditor?: { ready: boolean; editor: import('../../editor/core/Editor').Editor; scene: EditorScene; host: PixiHost };
  }
}

/** The Pixi host for the editor. Mounted once per open project; React renders it once and then
 * stays out of the way - the scene, camera and input run outside React (S1). */
export function EditorCanvas({
  renderer,
  gpuBudget,
  onReady,
  onGraphicsEvent,
}: {
  renderer: RendererPreference;
  gpuBudget: number;
  onReady: (handle: EditorCanvasHandle) => void;
  onGraphicsEvent: (message: string, severity: 'info' | 'warning' | 'success') => void;
}) {
  const editor = useEditor();
  const theme = useTheme();
  const desk = theme.palette.atlas.desk;
  const hostRef = useRef<HTMLDivElement>(null);
  // Callbacks change identity per render; the effect must not restart for that.
  const onReadyRef = useRef(onReady);
  const onEventRef = useRef(onGraphicsEvent);
  useEffect(() => {
    onReadyRef.current = onReady;
    onEventRef.current = onGraphicsEvent;
  });

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const scene = new EditorScene(editor, gpuBudget);
    let detach: (() => void) | null = null;
    let first = true;
    const host = new PixiHost(el, {
      preference: renderer,
      // useBackBuffer: overlay / soft-light layer blends read the frame drawn so far (WebGL only;
      // editor/render/blendModes.ts).
      // Plan/11 §3.13 (D4 a): the surround is the Atlas page's desk, so the editor and the Atlas
      // look like one app. It was a dark navy in both themes, which made the light theme read as
      // two. A clear colour cannot hold the desk's gradient, so this is its flat tone.
      appOptions: { background: desk, useBackBuffer: true },
      build: (app) => {
        scene.build(app);
        detach?.();
        detach = attachCanvasInput(app.canvas, editor, scene);
        app.canvas.setAttribute('data-testid', 'editor-canvas');
        app.canvas.setAttribute('aria-label', 'Map canvas');
        if (first) {
          first = false;
          const { width, height } = editor.doc.canvas;
          editor.camera.fit({ x: 0, y: 0, width, height }, app.screen.width, app.screen.height, 32);
        }
      },
      teardown: (app) => {
        detach?.();
        detach = null;
        scene.teardown(app);
      },
      onLost: (reason) => {
        scene.governor.contextLost(reason);
        onEventRef.current('Graphics restarting…', 'warning');
      },
      onRebuilt: () => {
        scene.governor.rebuilt();
        onEventRef.current('Graphics restarted, nothing was lost', 'success');
      },
    });
    const offGov = scene.governor.subscribe((c) => {
      scene.onGovernorChange(c);
      if (c.step === 3) onEventRef.current('Reduced quality to stay smooth', 'info');
    });
    let cancelled = false;
    host
      .start()
      .then(() => {
        if (cancelled) return;
        window.__wwEditor = { ready: true, editor, scene, host };
        onReadyRef.current({ scene, host });
      })
      .catch((e: unknown) => onEventRef.current(`Graphics failed to start: ${String(e)}`, 'warning'));
    return () => {
      cancelled = true;
      offGov();
      detach?.();
      host.destroy();
      scene.dispose();
      if (window.__wwEditor?.scene === scene) delete window.__wwEditor;
    };
    // `desk` is read at build time only - switching theme must not tear the scene down, so the
    // effect below repaints the clear colour instead.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, renderer, gpuBudget]);

  useEffect(() => {
    const app = window.__wwEditor?.host.app;
    if (app) app.renderer.background.color = desk;
  }, [desk]);

  return <div ref={hostRef} style={{ position: 'absolute', inset: 0, overflow: 'hidden' }} />;
}
