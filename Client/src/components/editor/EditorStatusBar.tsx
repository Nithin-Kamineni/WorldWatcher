import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Popover from '@mui/material/Popover';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import SearchIcon from '@mui/icons-material/Search';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import { STEP_EFFECTS, STEP_LABELS, type GovernorStep } from '../../engine/MemoryGovernor';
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
export function EditorStatusBar({ governor, onRestoreQuality }: { governor: { step: GovernorStep; reason: string } | null; onRestoreQuality: () => void }) {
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
      <GovernorWarning governor={governor} onRestore={onRestoreQuality} />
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

/** Plan/11 §3.8: the Memory Governor's warning, clickable for the reason and "Restore quality".
 * It shows only while the map is drawing below full quality (steps 2-3). The popover keeps what
 * it said after the warning goes (a restore, or performance mode ending with the drag), so the
 * DM can read the result instead of watching it vanish. */
function GovernorWarning({ governor, onRestore }: { governor: { step: GovernorStep; reason: string } | null; onRestore: () => void }) {
  // Anchored by POSITION, not by the button: the button goes the moment quality is back, and the
  // popover has to stay to say so.
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const [shown, setShown] = useState<{
    step: GovernorStep;
    reason: string;
  } | null>(null);
  const [restored, setRestored] = useState(false);
  const open = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setShown(governor);
    setRestored(false);
    setAt({ top: r.top, left: r.left + r.width / 2 });
  };
  return (
    <>
      {governor && (
        <Tooltip title="Why the map is drawing simpler - click for the reason and to restore quality">
          <Button
            size="small"
            color="warning"
            onClick={(e) => open(e.currentTarget)}
            data-testid="status-governor"
            data-step={governor.step}
            aria-haspopup="dialog"
            startIcon={<WarningAmberIcon sx={{ fontSize: su(14) }} />}
            sx={{ minWidth: 0, py: 0, px: 0.75, fontSize: su(12), fontWeight: 400, textTransform: 'none', '& .MuiButton-startIcon': { mr: 0.5 } }}
          >
            {STEP_LABELS[governor.step]}
          </Button>
        </Tooltip>
      )}
      <Popover
        open={!!at && !!shown}
        anchorReference="anchorPosition"
        anchorPosition={at ?? undefined}
        onClose={() => setAt(null)}
        transformOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        slotProps={{
          paper: {
            'data-testid': 'status-governor-popover',
            sx: { p: 1.5, maxWidth: su(340) },
          } as object,
        }}
      >
        {shown && (
          <Stack spacing={1}>
            <Typography variant="subtitle2">{STEP_LABELS[shown.step]}</Typography>
            <Typography variant="body2" data-testid="status-governor-reason">
              <b>Why:</b> {shown.reason || 'The editor was falling behind.'}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {STEP_EFFECTS[shown.step]}
            </Typography>
            {restored ? (
              <Typography variant="body2" color="success.main" data-testid="status-governor-restored">
                Full quality is back. Slow frames will not switch it off again for a minute
                {shown.step === 3 ? ', but if memory is still short it steps down again straight away' : ''}.
              </Typography>
            ) : (
              <Box>
                <Button
                  size="small"
                  variant="contained"
                  onClick={() => {
                    onRestore();
                    setRestored(true);
                  }}
                  data-testid="status-governor-restore"
                >
                  Restore quality
                </Button>
              </Box>
            )}
          </Stack>
        )}
      </Popover>
    </>
  );
}
