import { useEffect, useRef } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import SearchIcon from '@mui/icons-material/Search';
import { EDITOR_STATUS_HEIGHT } from '../../theme/layout';
import { su } from '../../theme/uiScale';
import { cellLabel } from '../../editor/core/overlay/grid';
import { globeShown } from '../../editor/core/globe/globeState';
import { PALETTE_KEY } from '../../editor/core/keymap/bindings';
import { useShellStore } from '../../store/useShellStore';
import { GlobeStatusReadout } from './GlobeChrome';
import { EditorHelpButton } from './EditorUxHost';
import { useEditor, useEditorVersion } from './EditorContext';
import { TOUR_TARGETS } from './tourTargets';

/** Status bar (Plan/06 §1, trimmed by Plan/11 §3.8). What it says is: where the map is, where the
 * pointer is, anything wrong right now - and the two ways to find anything, Ctrl+K and `?`.
 *
 * "Layer · tool" left because the inspector's own header says both, and "N undo steps" left
 * because nobody reads a number they cannot act on; it is in the History popover with the undo
 * memory beside it. Warnings appear only while they are true.
 *
 * The cursor position and zoom change on every pointer move, so they are written straight into
 * DOM nodes from a rAF loop - never through React state (S1). */
export function EditorStatusBar({ governorLabel }: { governorLabel: string | null }) {
  const editor = useEditor();
  useEditorVersion();
  const openPalette = useShellStore((s) => s.openPalette);
  const liveRef = useRef<HTMLSpanElement>(null);
  const doc = editor.doc;
  const onGlobe = globeShown(editor);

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
  return (
    <Box
      component="footer"
      sx={{ height: EDITOR_STATUS_HEIGHT, flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 2, px: 1.5, borderTop: 1, borderColor: 'editor.chromeBorder', bgcolor: 'editor.chrome', fontSize: su(12) }}
    >
      <Typography variant="caption">
        {width}×{height} · {scale}
      </Typography>
      {/* On the globe, degrees say more than stage pixels do - and it is the same slot either way. */}
      {onGlobe ? <GlobeStatusReadout /> : <Typography variant="caption" component="span" ref={liveRef} data-testid="status-live" />}
      <Box sx={{ flex: 1 }} />
      {governorLabel && (
        <Typography variant="caption" color="warning.main" data-testid="status-governor">
          {governorLabel}
        </Typography>
      )}
      {editor.journal.failed && (
        <Tooltip title="This browser refused the private file system, so a crash would lose unsaved work. Saving still works.">
          <Typography variant="caption" color="warning.main" data-testid="status-crash-recovery">
            Crash recovery off
          </Typography>
        </Tooltip>
      )}
      <Tooltip title="Search every tool, setting and command by name">
        <Button
          size="small"
          onClick={() => openPalette()}
          data-testid="editor-palette-button"
          data-tour={TOUR_TARGETS.palette}
          startIcon={<SearchIcon sx={{ fontSize: su(14) }} />}
          sx={{ minWidth: 0, py: 0, px: 0.75, fontSize: su(12), fontWeight: 400, textTransform: 'none', color: 'text.secondary', '& .MuiButton-startIcon': { mr: 0.5 } }}
        >
          Search {PALETTE_KEY}
        </Button>
      </Tooltip>
      <EditorHelpButton />
    </Box>
  );
}
