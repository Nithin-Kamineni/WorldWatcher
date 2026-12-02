/** Pointer, wheel and Space handling on the editor canvas - DOM straight to the editor core, no
 * React (charter S1). Middle/right drag and Space+drag always pan whatever the tool (Plan/06 §2);
 * the wheel zooms to the cursor. Every OS sample is delivered (getCoalescedEvents, U1). */
import type { Editor } from '../core/Editor';
import { labelDoubleClickPress, type LabelPress } from '../core/labels/labelDoubleClick';
import { mapPick, mapPickPress } from '../core/tools/mapPick';
import { pressGuard } from '../core/tools/pressGuard';
import { probeArmed, probePress, setProbeHover } from '../core/view/mapView';
import type { PointerSample } from '../core/tools/types';
import type { EditorScene } from './EditorScene';

/** Where a screen point lands and how navigation moves the view (Plan/10 §4.6). Flat = the editor
 * camera (unchanged behaviour); the globe view supplies its own (render/GlobeView.ts `projector`):
 * image px from the ray-sphere hit, null off the sphere, drags rotate. Tools always get image px,
 * so the writeDoc / writeRaster funnel never knows which view it was. */
export interface InputProjector {
  /** Canvas px -> image px; null = nothing there (off the globe). */
  toWorld(p: { x: number; y: number }): { x: number; y: number } | null;
  zoomAt(p: { x: number; y: number }, factor: number): void;
  /** A pan / rotate drag moved by (dx, dy) screen px. */
  dragBy(dx: number, dy: number, time: number): void;
  dragEnd?(time: number): void;
  /** A plain left drag navigates here (no tool can use it). */
  leftNavigates?(): boolean;
  /** Double-click; true when handled (the globe centres the point). */
  doubleClick?(p: { x: number; y: number }): boolean;
  /** The Home key (the globe resets). */
  home?(): void;
  /** Whether the flat brush cursor is drawn. */
  brushCursor: boolean;
  /** The view draws its own brush cursor (the globe's projected sphere circle, GLB6): canvas px
   * and the brush radius in image px, or null to hide it. */
  drawBrushCursor?(p: { x: number; y: number } | null, worldRadius: number): void;
}

export function attachCanvasInput(canvas: HTMLCanvasElement, editor: Editor, scene: EditorScene): () => void {
  const flat: InputProjector = {
    toWorld: (p) => editor.camera.screenToWorld(p),
    zoomAt: (p, factor) => editor.camera.zoomAt(p, factor),
    dragBy: (dx, dy) => editor.camera.panBy(dx, dy),
    brushCursor: true,
  };
  /** The globe's projector while it shows, else the flat camera's. */
  const proj = (): InputProjector => (scene.globe.active ? scene.globe.projector : flat);
  let panning: { x: number; y: number } | null = null;
  let toolDown = false;
  let space = false;
  let lastWheel = -1e9;
  let hover: { x: number; y: number } | null = null;

  scene.interacting = () => toolDown || !!panning || performance.now() - lastWheel < 200;

  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  /** null = the point is off the globe (no tool sample there). */
  const toSample = (e: PointerEvent): PointerSample | null => {
    const p = local(e);
    const w = proj().toWorld(p);
    if (!w) return null;
    return { x: w.x, y: w.y, sx: p.x, sy: p.y, pressure: e.pressure, pointerType: e.pointerType, time: e.timeStamp, button: e.button, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey };
  };
  let hoverOff = false;
  const cursor = () => {
    const tool = editor.activeTool;
    const pr = proj();
    // Plan 12 S4: while "what's here" is armed a click pins the readout, not the tool.
    const picking = !!mapPick(editor) || probeArmed(editor);
    canvas.style.cursor = panning
      ? 'grabbing'
      : picking && !space
        ? 'crosshair'
      : space || tool?.cursor === 'grab' || pr.leftNavigates?.()
        ? 'grab'
        : tool?.cursor === 'zoom'
          ? 'zoom-in'
          : tool?.cursor === 'brush'
            ? 'none'
            : tool?.cursor === 'crosshair'
              ? 'crosshair'
              : 'default';
    const brush = tool?.cursor === 'brush' && hover && !panning && !space && !picking ? hover : null;
    // W14's cursors are drawn from the point in IMAGE px (the tip's rotation and the scatter's
    // candidates are both hashed from where the dab would land), so hand it over as well.
    if (brush && pr.brushCursor) scene.drawCursor(brush, editor.toolOptions().size / 2, pr.toWorld(brush));
    else scene.drawCursor(null, 0);
    pr.drawBrushCursor?.(brush && !pr.leftNavigates?.() ? brush : null, editor.toolOptions().size / 2);
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    lastWheel = performance.now();
    const p = local(e);
    // Trackpads send small fractional deltas; mice send ±100-ish per notch.
    proj().zoomAt(p, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
    hover = p;
    cursor();
  };

  let lastSample: PointerSample | null = null;

  /** The last press that landed on a label - the cross-tool double-click rule (ED6a 5) keeps its
   * state here and decides in `core/labels/labelDoubleClick.ts`. */
  let labelDown: LabelPress | null = null;

  const onDown = (e: PointerEvent) => {
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(e.pointerId);
    const pr = proj();
    const s = e.button === 0 && !space && !pr.leftNavigates?.() ? toSample(e) : null;
    if (e.button === 1 || e.button === 2 || space || (e.button === 0 && !s)) {
      // Off the globe, or a tool that can't work on it: a left drag rotates it, like panning.
      e.preventDefault();
      panning = local(e);
    } else if (e.button === 0 && s) {
      // Plan/11 UI9: while the map chat applies a plan, a stroke would join its undo step.
      const guard = pressGuard(editor);
      if (guard) {
        editor.notify(guard, 'warning');
        cursor();
        return;
      }
      // Plan/11 UI6: the palette's "Pick on the map…" takes the click before any tool.
      if (mapPickPress(editor, s)) {
        cursor();
        return;
      }
      // Plan 12 S4 (F3): a data view's "what's here" pins its readout - the tool never sees it.
      if (probePress(editor, { x: s.x, y: s.y, sx: s.sx, sy: s.sy })) {
        cursor();
        return;
      }
      // ED6a 5: a double-click on a label opens it for typing from any tool, before the tool
      // sees the press - so the click that opens it does not also paint or stamp.
      const lbl = labelDoubleClickPress(editor, s, labelDown);
      labelDown = lbl.last;
      if (lbl.consumed) {
        cursor();
        return;
      }
      toolDown = true;
      lastSample = s;
      editor.pointerDown(s);
    }
    cursor();
  };

  const onMove = (e: PointerEvent) => {
    hover = local(e);
    // Plan 12 S4: the probe readout follows the pointer (the page coalesces it to a frame).
    if (!panning && !toolDown && probeArmed(editor)) {
      const w = space ? null : proj().toWorld(hover);
      setProbeHover(editor, w ? { x: w.x, y: w.y, sx: hover.x, sy: hover.y } : null);
    }
    if (panning) {
      proj().dragBy(hover.x - panning.x, hover.y - panning.y, e.timeStamp);
      panning = hover;
    } else if (toolDown) {
      const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
      for (const ev of events.length ? events : [e]) {
        const s = toSample(ev);
        if (!s) continue; // dragged off the globe's edge: hold the last point
        lastSample = s;
        editor.pointerMove(s);
      }
    } else if (!space && editor.activeTool?.onHover && !mapPick(editor)) {
      const s = toSample(e);
      if (s) {
        hoverOff = false;
        editor.pointerHover(s); // lasso rubber band / paste ghost
      } else if (!hoverOff) {
        hoverOff = true;
        editor.pointerLeave(); // off the globe: hover previews go, like leaving the canvas
      }
    }
    cursor();
  };

  const onUp = (e: PointerEvent) => {
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    if (toolDown) {
      toolDown = false;
      const s = toSample(e) ?? (lastSample ? { ...lastSample, time: e.timeStamp } : null);
      if (s) editor.pointerUp(s);
    }
    if (panning) proj().dragEnd?.(e.timeStamp);
    panning = null;
    lastSample = null;
    cursor();
  };

  const onDblClick = (e: MouseEvent) => {
    if (proj().doubleClick?.(local(e))) e.preventDefault();
  };

  const onLeave = () => {
    hover = null;
    setProbeHover(editor, null);
    // Hover previews (the lake outline, ED3a 8) must not stick at the edge the pointer left by.
    if (!toolDown && !panning) editor.pointerLeave();
    cursor();
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.code !== 'Space' && e.code !== 'Home') return;
    const target = e.target as HTMLElement | null;
    if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
    if (e.code === 'Home') {
      // The globe's Home: back to the default view (the flat view has no Home).
      const home = proj().home;
      if (home && e.type === 'keydown' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        home();
      }
      return;
    }
    if (e.type === 'keydown') e.preventDefault();
    space = e.type === 'keydown';
    cursor();
  };
  const onContext = (e: Event) => e.preventDefault();
  const unsub = editor.subscribe(cursor); // tool or brush size changed

  canvas.tabIndex = 0;
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('contextmenu', onContext);
  canvas.addEventListener('dblclick', onDblClick);
  window.addEventListener('keydown', onKey);
  window.addEventListener('keyup', onKey);
  return () => {
    unsub();
    canvas.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('pointercancel', onUp);
    canvas.removeEventListener('pointerleave', onLeave);
    canvas.removeEventListener('contextmenu', onContext);
    canvas.removeEventListener('dblclick', onDblClick);
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('keyup', onKey);
  };
}
