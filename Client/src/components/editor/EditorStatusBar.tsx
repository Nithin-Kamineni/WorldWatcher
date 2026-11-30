import { useEffect, useRef } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { EDITOR_STATUS_HEIGHT } from '../../theme/layout';
import { su } from '../../theme/uiScale';
import { cellLabel } from '../../editor/core/overlay/grid';
import { useEditorKeymap } from './editorKeymap';
import { useEditor, useEditorVersion } from './EditorContext';

/** Status bar (Plan/06 §1). The cursor position and zoom change on every pointer move, so they
 * are written straight into DOM nodes from a rAF loop - never through React state (S1). */
export function EditorStatusBar({ governorLabel }: { governorLabel: string | null }) {
  const editor = useEditor();
  useEditorVersion();
  const keys = useEditorKeymap();
  const liveRef = useRef<HTMLSpanElement>(null);
  const doc = editor.doc;

  useEffect(() => {
    let raf = 0;
    let last = '';
    let pointer: { x: number; y: number } | null = null;
    const onMove = (e: PointerEvent) => {
      const canvas = document.querySelector('[data-testid="editor-canvas"]');
      if (!canvas || e.target !== canvas) {
        pointer = null;
        return;
      }
      const r = canvas.getBoundingClientRect();
      pointer = { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const loop = () => {
      const cam = editor.camera;
      let text = `zoom ${Math.round(cam.zoom * 100)}%`;
      if (pointer) {
        const w = cam.screenToWorld(pointer);
        const grid = editor.doc.canvas.grid;
        const cell = cellLabel(grid, w.x, w.y);
        text = `x ${Math.round(w.x)}  y ${Math.round(w.y)}` + (cell ? `  · ${cell}` : '') + `  · ${text}`;
      }
      if (text !== last && liveRef.current) {
        liveRef.current.textContent = text;
        last = text;
      }
      raf = requestAnimationFrame(loop);
    };
    window.addEventListener('pointermove', onMove);
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', onMove);
    };
  }, [editor]);

  const { width, height, units, grid } = doc.canvas;
  const scale =
    doc.mode === 'battlemap' && grid.kind === 'square'
      ? `${Math.floor(width / grid.pxPerSquare)} × ${Math.floor(height / grid.pxPerSquare)} squares · ${grid.pxPerSquare} px/sq · ${grid.feetPerSquare} ft/sq`
      : `1 px = ${units.perPixel} ${units.name}`;
  const layer = editor.activeLayer;
  const tool = editor.activeTool;
  const h = editor.history.snapshot();
  const mb = (b: number) => `${Math.round(b / 1048576)} MB`;
  return (
    <Box
      component="footer"
      sx={{ height: EDITOR_STATUS_HEIGHT, flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 2, px: 1.5, borderTop: 1, borderColor: 'divider', bgcolor: 'background.paper', fontSize: su(12) }}
    >
      <Typography variant="caption">
        {width}×{height} · {scale}
      </Typography>
      <Typography variant="caption" component="span" ref={liveRef} data-testid="status-live" />
      <Box sx={{ flex: 1 }} />
      {governorLabel && (
        <Typography variant="caption" color="warning.main">
          {governorLabel}
        </Typography>
      )}
      <Typography variant="caption" color="text.secondary" title={`Undo: ${mb(h.ramBytes)} in memory, ${mb(h.diskBytes)} on disk`}>
        {h.labels.length} undo step{h.labels.length === 1 ? '' : 's'}
        {h.spilled ? ` (${h.spilled} on disk)` : ''}
      </Typography>
      {editor.journal.failed && (
        <Typography variant="caption" color="warning.main" title="This browser refused the private file system, so a crash would lose unsaved work. Saving still works.">
          Crash recovery off
        </Typography>
      )}
      <Typography variant="caption">
        {layer ? `Layer: ${layer.name}` : 'No layer'} · {tool ? `${keys.toolKey(tool.id)} ${tool.label}`.trim() : ''}
      </Typography>
    </Box>
  );
}
