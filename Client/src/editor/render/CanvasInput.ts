/** Pointer, wheel and Space handling on the editor canvas - DOM straight to the editor core, no
 * React (charter S1). Middle/right drag and Space+drag always pan whatever the tool (Plan/06 §2);
 * the wheel zooms to the cursor. Every OS sample is delivered (getCoalescedEvents, U1). */
import type { Editor } from '../core/Editor';
import type { PointerSample } from '../core/tools/types';
import type { EditorScene } from './EditorScene';

export function attachCanvasInput(canvas: HTMLCanvasElement, editor: Editor, scene: EditorScene): () => void {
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
  const toSample = (e: PointerEvent): PointerSample => {
    const p = local(e);
    const w = editor.camera.screenToWorld(p);
    return { x: w.x, y: w.y, sx: p.x, sy: p.y, pressure: e.pressure, pointerType: e.pointerType, time: e.timeStamp, button: e.button, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey };
  };
  const cursor = () => {
    const tool = editor.activeTool;
    canvas.style.cursor = panning
      ? 'grabbing'
      : space || tool?.cursor === 'grab'
        ? 'grab'
        : tool?.cursor === 'zoom'
          ? 'zoom-in'
          : tool?.cursor === 'brush'
            ? 'none'
            : tool?.cursor === 'crosshair'
              ? 'crosshair'
              : 'default';
    if (tool?.cursor === 'brush' && hover && !panning && !space) scene.drawCursor(hover, editor.toolOptions().size / 2);
    else scene.drawCursor(null, 0);
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    lastWheel = performance.now();
    const p = local(e);
    // Trackpads send small fractional deltas; mice send ±100-ish per notch.
    editor.camera.zoomAt(p, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
    hover = p;
    cursor();
  };

  const onDown = (e: PointerEvent) => {
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(e.pointerId);
    if (e.button === 1 || e.button === 2 || space) {
      e.preventDefault();
      panning = local(e);
    } else if (e.button === 0) {
      toolDown = true;
      editor.pointerDown(toSample(e));
    }
    cursor();
  };

  const onMove = (e: PointerEvent) => {
    hover = local(e);
    if (panning) {
      editor.camera.panBy(hover.x - panning.x, hover.y - panning.y);
      panning = hover;
    } else if (toolDown) {
      const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
      for (const ev of events.length ? events : [e]) editor.pointerMove(toSample(ev));
    } else if (!space && editor.activeTool?.onHover) {
      editor.pointerHover(toSample(e)); // lasso rubber band / paste ghost
    }
    cursor();
  };

  const onUp = (e: PointerEvent) => {
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    if (toolDown) {
      toolDown = false;
      editor.pointerUp(toSample(e));
    }
    panning = null;
    cursor();
  };

  const onLeave = () => {
    hover = null;
    // Hover previews (the lake outline, ED3a 8) must not stick at the edge the pointer left by.
    if (!toolDown && !panning) editor.pointerLeave();
    cursor();
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.code !== 'Space') return;
    const target = e.target as HTMLElement | null;
    if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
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
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('keyup', onKey);
  };
}
