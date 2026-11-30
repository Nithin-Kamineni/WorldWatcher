import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import CloseIcon from '@mui/icons-material/Close';
import type { EditorScene } from '../../editor/render/EditorScene';
import {
  cameraForDrag,
  cameraForMinimapPoint,
  hitsViewport,
  minimapSize,
  nextRefreshDelay,
  viewportRect,
  MINIMAP_SETTLE_MS,
  MINIMAP_SIZE,
  type Box as MiniBox,
} from '../../editor/core/view/minimap';
import { useEditorUiStore } from '../../store/useEditorUiStore';
import { EDITOR_MINIMAP_SIZE } from '../../theme/layout';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';

type IdleWindow = Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };

/** The editor minimap (Phase 9): bottom-right of the canvas, the whole map at 256 px with the
 * camera's view as a rectangle. Drag the rectangle to pan; click elsewhere to jump there.
 *
 * Cost rules (charter S1): the map is re-rendered on IDLE, at most every 2 s and only after an
 * edit (`nextRefreshDelay`) - never per frame. Following the camera is a per-frame number compare
 * plus a style write only when the camera moved; React renders this component once. */
export function EditorMinimap({ scene }: { scene: () => EditorScene | null | undefined }) {
  const editor = useEditor();
  const visible = useEditorUiStore((s) => s.minimapVisible);
  const setVisible = useEditorUiStore((s) => s.setMinimapVisible);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rectRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [{ width: cw, height: ch }, setCanvasSize] = useState(() => ({ width: editor.doc.canvas.width, height: editor.doc.canvas.height }));
  const mini = minimapSize({ width: cw, height: ch });
  // On-screen size: long edge EDITOR_MINIMAP_SIZE, the render's aspect.
  const k = EDITOR_MINIMAP_SIZE / MINIMAP_SIZE;
  const shown = { width: Math.round(mini.width * k), height: Math.round(mini.height * k) };
  const drag = useRef<{ id: number; x: number; y: number; cam: { x: number; y: number; zoom: number } } | null>(null);
  const rectNow = useRef<MiniBox | null>(null);

  useEffect(() => {
    if (!visible) return;
    let raf = 0;
    let idle = 0;
    let timer = 0;
    let lastCam = -1;
    let lastView = '';
    let lastSeq = -1;
    let lastEditAt = performance.now();
    let lastRenderAt = -Infinity;
    let rendering = false;
    const w = window as IdleWindow;

    const draw = () => {
      rendering = false;
      const sc = scene();
      const cv = canvasRef.current;
      if (!sc || !cv || sc.stale) return;
      // Never mid-gesture: renderRegion is a synchronous GPU readback (~25 ms at 8K), which showed
      // as one dropped frame per light drag in battlemap.perf. Wait for the gesture to end.
      if (sc.interacting()) {
        lastEditAt = performance.now();
        return;
      }
      // Nor while edits are still arriving (a scripted / automation stroke never sets
      // interacting): the timer was armed before them. labels.perf's 3 s drag on the Iris Xe hit
      // exactly one ~29 ms frame here. tick() re-arms once the edits settle.
      if (performance.now() - lastEditAt < MINIMAP_SETTLE_MS) return;
      const { width, height } = editor.doc.canvas;
      const m = minimapSize({ width, height });
      try {
        const px = sc.renderRegion(0, 0, m.width, m.height, m.scale);
        cv.width = m.width;
        cv.height = m.height;
        const ctx = cv.getContext('2d');
        if (ctx) ctx.putImageData(new ImageData(new Uint8ClampedArray(px.buffer as ArrayBuffer, px.byteOffset, m.width * m.height * 4), m.width, m.height), 0, 0);
        lastRenderAt = performance.now();
        cv.dataset.renders = String(Number(cv.dataset.renders ?? 0) + 1);
      } catch {
        // Graphics restarting / a resize landing: try again on the next edit or tick.
        lastEditAt = performance.now();
      }
    };

    const schedule = () => {
      if (rendering || timer) return;
      const delay = nextRefreshDelay(performance.now(), lastEditAt, lastRenderAt);
      if (delay === null) return;
      timer = window.setTimeout(() => {
        timer = 0;
        rendering = true;
        if (w.requestIdleCallback) idle = w.requestIdleCallback(draw, { timeout: 1000 });
        else draw();
      }, delay);
    };

    const tick = () => {
      raf = requestAnimationFrame(tick);
      const sc = scene();
      if (!sc) return;
      // Edits: writeSeq bumps on every write (doc, raster, objects, vector).
      if (editor.writeSeq !== lastSeq) {
        lastSeq = editor.writeSeq;
        lastEditAt = performance.now();
        const c = editor.doc.canvas;
        setCanvasSize((s) => (s.width === c.width && s.height === c.height ? s : { width: c.width, height: c.height }));
      }
      schedule();
      // The viewport rectangle follows the camera.
      const view = sc.viewSize;
      const vkey = `${view.width}x${view.height}x${editor.doc.canvas.width}x${editor.doc.canvas.height}`;
      if (editor.camera.version === lastCam && vkey === lastView) return;
      lastCam = editor.camera.version;
      lastView = vkey;
      const m = minimapSize(editor.doc.canvas);
      const { clipped } = viewportRect(editor.camera, view, editor.doc.canvas, m);
      rectNow.current = clipped;
      const el = rectRef.current;
      if (!el) return;
      const kk = EDITOR_MINIMAP_SIZE / MINIMAP_SIZE;
      if (!clipped) el.style.display = 'none';
      else {
        el.style.display = 'block';
        el.style.transform = `translate(${clipped.x * kk}px, ${clipped.y * kk}px)`;
        el.style.width = `${Math.max(2, clipped.width * kk)}px`;
        el.style.height = `${Math.max(2, clipped.height * kk)}px`;
      }
    };
    raf = requestAnimationFrame(tick);
    // A second pass once textures / fonts have had time to arrive (the first render may show the
    // flat mean colours).
    const settle = window.setTimeout(() => {
      lastEditAt = performance.now();
    }, 3000);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      clearTimeout(settle);
      if (idle) w.cancelIdleCallback?.(idle);
    };
  }, [visible, editor, scene]);

  if (!visible) return null;

  const toMini = (e: ReactPointerEvent) => {
    const r = wrapRef.current!.getBoundingClientRect();
    const m = minimapSize(editor.doc.canvas);
    return { x: ((e.clientX - r.left) / r.width) * m.width, y: ((e.clientY - r.top) / r.height) * m.height };
  };
  const onDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    const sc = scene();
    if (!sc) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const p = toMini(e);
    const m = minimapSize(editor.doc.canvas);
    if (!hitsViewport(p, rectNow.current)) {
      // Jump: centre the view here, then keep dragging from there.
      const c = cameraForMinimapPoint(p, editor.camera, sc.viewSize, editor.doc.canvas, m);
      editor.camera.set(c.x, c.y, c.zoom);
    }
    drag.current = { id: e.pointerId, x: p.x, y: p.y, cam: { x: editor.camera.x, y: editor.camera.y, zoom: editor.camera.zoom } };
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    const sc = scene();
    if (!d || d.id !== e.pointerId || !sc) return;
    const p = toMini(e);
    const c = cameraForDrag(d.cam, p.x - d.x, p.y - d.y, sc.viewSize, editor.doc.canvas, minimapSize(editor.doc.canvas));
    editor.camera.set(c.x, c.y, c.zoom);
  };
  const onUp = (e: ReactPointerEvent) => {
    if (drag.current?.id === e.pointerId) drag.current = null;
  };

  return (
    <Box
      data-testid="editor-minimap"
      sx={{
        // Position is EditorCanvasChrome's job now (Plan/11 T7: one column, so the publish card
        // can never land on top of this again).
        position: 'relative',
        p: '3px',
        borderRadius: `${su(10)}px`,
        bgcolor: 'editor.glass',
        backdropFilter: (t) => t.palette.editor.glassBlur,
        border: 1,
        borderColor: 'editor.glassBorder',
        boxShadow: (t) => t.palette.editor.glassShadow,
        '&:hover .minimap-close': { opacity: 1 },
      }}
    >
      <Box
        ref={wrapRef}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onWheel={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
        role="img"
        aria-label="Minimap: drag the rectangle to pan, click to jump"
        sx={{ position: 'relative', width: shown.width, height: shown.height, overflow: 'hidden', borderRadius: 1, cursor: 'crosshair', touchAction: 'none', bgcolor: editor.doc.background.colour }}
      >
        <canvas ref={canvasRef} width={mini.width} height={mini.height} style={{ width: '100%', height: '100%', display: 'block', imageRendering: 'auto' }} data-testid="editor-minimap-canvas" />
        <div
          ref={rectRef}
          data-testid="editor-minimap-view"
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            display: 'none',
            boxSizing: 'border-box',
            border: '1.5px solid rgba(255, 214, 102, 0.95)',
            background: 'rgba(255, 214, 102, 0.12)',
            boxShadow: '0 0 0 1px rgba(0,0,0,0.55)',
            borderRadius: 2,
            cursor: 'grab',
            pointerEvents: 'none',
          }}
        />
      </Box>
      <Tooltip title="Hide the minimap (it comes back from the view cluster's ▣, or View > Minimap)">
        <IconButton
          className="minimap-close"
          size="small"
          aria-label="Hide the minimap"
          onClick={() => setVisible(false)}
          sx={{ position: 'absolute', top: 4, right: 4, opacity: 0, transition: 'opacity 120ms', p: '2px', bgcolor: 'rgba(0,0,0,0.55)', color: '#fff', '&:hover': { bgcolor: 'rgba(0,0,0,0.75)' } }}
        >
          <CloseIcon sx={{ fontSize: 14 }} />
        </IconButton>
      </Tooltip>
    </Box>
  );
}
