import { useEffect, useRef } from 'react';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import Tooltip from '@mui/material/Tooltip';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import { LABEL_TOOL_ID, beginLabelEdit, endLabelEdit, hitLabel, labelBoxCorners, labelUi, nameKindFor, replaceEditText, setLabelEditText, worldPx } from '../../editor/core/labels/labelActions';
import { clearLabelGhost } from '../../editor/core/tools/labelTool';
import { canvasToImage, globeShown, globeUi, imageToCanvas } from '../../editor/core/globe/globeState';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';
import { NameGeneratorButton } from './NameGeneratorButton';

/** Tools from which a double-click on a label opens it for editing (the label tool handles its
 * own double-click; drawing tools use double-click to finish). */
const DOUBLE_CLICK_TOOLS = new Set(['select', 'pan']);

/** In-place label editing (Phase 6, Plan/06 "double-click a label to edit it in place"): no dialog.
 * A transparent textarea over the label owns typing, IME, selection and the clipboard; the canvas
 * shows the live edited copy (a draft - nothing is written per keystroke) with a caret and
 * selection drawn from the layout by the label tool overlay. Enter commits (ONE undo step),
 * Shift+Enter is a new line, Esc cancels; clicking away on the canvas commits (the label tool).
 * A small toolbar above the label offers the name generator, Done and Cancel.
 *
 * Positioning follows the camera in a rAF loop that writes styles directly while a session is
 * open (React re-renders only when a session starts or ends). Also: double-click a label with the
 * select / pan tool to edit it, and the label ghost clears when the pointer leaves the canvas. */
export function LabelTextEditor() {
  const editor = useEditor();
  useEditorVersion();
  const ui = labelUi(editor);
  const session = ui.edit;
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  /** The text + selection the textarea and the session last agreed on. */
  const agreed = useRef<{ text: string; selStart: number; selEnd: number } | null>(null);
  const sessionId = session?.id ?? null;

  // Double-click with select / pan; ghost clearing on leave.
  useEffect(() => {
    const isCanvas = (t: EventTarget | null) => t instanceof HTMLCanvasElement && t.dataset.testid === 'editor-canvas';
    const onDbl = (e: MouseEvent) => {
      if (!isCanvas(e.target) || !DOUBLE_CLICK_TOOLS.has(editor.activeToolId)) return;
      const r = (e.target as HTMLCanvasElement).getBoundingClientRect();
      const w = canvasToImage(editor, e.clientX - r.left, e.clientY - r.top);
      const hit = w ? hitLabel(editor, w.x, w.y, worldPx(editor, 6)) : null;
      if (!hit) return;
      editor.setTool(LABEL_TOOL_ID);
      beginLabelEdit(editor, hit.id);
    };
    const onOver = (e: PointerEvent) => {
      if (editor.activeToolId === LABEL_TOOL_ID && !isCanvas(e.target)) clearLabelGhost(editor);
    };
    window.addEventListener('dblclick', onDbl, true);
    window.addEventListener('pointerover', onOver, true);
    return () => {
      window.removeEventListener('dblclick', onDbl, true);
      window.removeEventListener('pointerover', onOver, true);
    };
  }, [editor]);

  // While a session is open: follow the camera, take focus on request, mirror outside changes
  // (caret clicks on the canvas, a generated name) into the textarea.
  useEffect(() => {
    if (!sessionId) return;
    agreed.current = null;
    let raf = 0;
    let lastFocus = -1;
    let lastKey = '';
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const s = labelUi(editor);
      const e = s.edit;
      const ta = areaRef.current;
      if (!e || !ta) return;
      // Push only what changed OUTSIDE the textarea since the two last agreed (a caret click on the
      // canvas, a generated name). Comparing the textarea with the session directly would undo a
      // key the textarea has applied but not yet reported (End moves the caret before 'select').
      const a = agreed.current;
      if (!a || a.text !== e.text || a.selStart !== e.selStart || a.selEnd !== e.selEnd) {
        if (ta.value !== e.text) ta.value = e.text;
        const dir = e.selEnd < e.selStart ? 'backward' : 'forward';
        ta.setSelectionRange(Math.min(e.selStart, e.selEnd), Math.max(e.selStart, e.selEnd), dir);
        agreed.current = { text: e.text, selStart: e.selStart, selEnd: e.selEnd };
      }
      if (s.focusRequest !== lastFocus) {
        lastFocus = s.focusRequest;
        ta.focus({ preventScroll: true });
        ta.setSelectionRange(Math.min(e.selStart, e.selEnd), Math.max(e.selStart, e.selEnd));
      }
      const cam = editor.camera;
      const globe = globeShown(editor);
      const key = `${cam.version}|${s.version}|${globe ? globeUi(editor).camera.version : -1}`;
      if (key === lastKey) return;
      lastKey = key;
      const box = labelBoxCorners({ ...e.base, text: e.text || ' ' });
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      for (let i = 0; i < box.length; i += 2) {
        // On the globe, the corners' projection (GLB-S1) - the flat camera is only its tangent.
        const p = globe ? imageToCanvas(editor, box[i], box[i + 1]) : { x: box[i] * cam.zoom + cam.x, y: box[i + 1] * cam.zoom + cam.y };
        if (!p) continue;
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y);
      }
      if (!Number.isFinite(minX)) return; // the label is on the globe's far side
      // The textarea sits on the label (the IME candidate window opens there).
      ta.style.left = `${(minX + maxX) / 2}px`;
      ta.style.top = `${minY}px`;
      const bar = barRef.current;
      if (bar) {
        bar.style.left = `${(minX + maxX) / 2}px`;
        bar.style.top = `${minY - 8}px`;
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [editor, sessionId]);

  if (!session) return null;

  const sync = () => {
    const ta = areaRef.current;
    if (!ta) return;
    const back = ta.selectionDirection === 'backward';
    const selStart = back ? ta.selectionEnd : ta.selectionStart;
    const selEnd = back ? ta.selectionStart : ta.selectionEnd;
    setLabelEditText(editor, ta.value, selStart, selEnd);
    const e = labelUi(editor).edit;
    agreed.current = e ? { text: e.text, selStart: e.selStart, selEnd: e.selEnd } : null;
  };

  return (
    <>
      <textarea
        ref={areaRef}
        aria-label="Label text"
        data-testid="label-text-input"
        defaultValue={session.text}
        spellCheck={false}
        autoComplete="off"
        onInput={sync}
        onSelect={sync}
        onKeyUp={sync}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void endLabelEdit(editor, true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            void endLabelEdit(editor, false);
          }
        }}
        style={{
          position: 'absolute',
          width: 4,
          height: 24,
          transform: 'translateX(-50%)',
          opacity: 0,
          padding: 0,
          border: 0,
          resize: 'none',
          overflow: 'hidden',
          pointerEvents: 'none',
          fontSize: 16,
          whiteSpace: 'pre',
        }}
      />
      <Paper ref={barRef} elevation={3} data-testid="label-edit-toolbar" onMouseDown={(e) => e.preventDefault()} sx={{ position: 'absolute', transform: 'translate(-50%, -100%)', display: 'flex', alignItems: 'center', gap: 0.25, px: 0.5, borderRadius: 1, zIndex: 2 }}>
        <NameGeneratorButton kind={nameKindFor(editor, session.base)} onAccept={(text) => replaceEditText(editor, text)} testId="label-edit-name" />
        <Box sx={{ width: '1px', alignSelf: 'stretch', bgcolor: 'divider', my: 0.5 }} />
        <Tooltip title="Done (Enter) - Shift+Enter for a new line">
          <IconButton size="small" aria-label="Done editing" data-testid="label-edit-done" onClick={() => void endLabelEdit(editor, true)} sx={{ width: su(30), height: su(30) }}>
            <CheckIcon fontSize="small" />
          </IconButton>
        </Tooltip>
        <Tooltip title="Cancel (Esc)">
          <IconButton size="small" aria-label="Cancel editing" data-testid="label-edit-cancel" onClick={() => void endLabelEdit(editor, false)} sx={{ width: su(30), height: su(30) }}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Paper>
    </>
  );
}
