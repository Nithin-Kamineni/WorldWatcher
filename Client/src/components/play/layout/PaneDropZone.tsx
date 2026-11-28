import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import SwapHorizIcon from '@mui/icons-material/SwapHoriz';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import { alpha, type Theme } from '@mui/material/styles';
import type { DragEvent } from 'react';
import { usePaneDrag, PANE_DRAG_TYPE } from './paneDrag';
import type { PaneSlot, SplitSide } from './playLayoutTrees';

interface PaneDropZoneProps {
  slot: PaneSlot;
  /** Shown in the snap hint - "Swap with DM Notes". */
  label: string;
}

/** How far in from each edge (as a fraction of the pane) counts as "the edge". A quarter
 * leaves the middle half as a generous swap target, which stays the common case, while an
 * edge band is still wide enough to hit without aiming. */
const EDGE_BAND = 0.25;

const SIDE_WORD: Record<SplitSide, string> = { left: 'left of', right: 'right of', up: 'above', down: 'below' };
const SIDE_ICON = { left: ArrowBackIcon, right: ArrowForwardIcon, up: ArrowUpwardIcon, down: ArrowDownwardIcon };

/** The edge the pointer is nearest, if it is inside that edge's band; null means the centre. */
function sideAt(e: DragEvent<HTMLElement>): SplitSide | null {
  const rect = e.currentTarget.getBoundingClientRect();
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  const fx = (e.clientX - rect.left) / rect.width;
  const fy = (e.clientY - rect.top) / rect.height;
  const distances: [SplitSide, number][] = [
    ['left', fx],
    ['right', 1 - fx],
    ['up', fy],
    ['down', 1 - fy],
  ];
  const [side, distance] = distances.reduce((best, next) => (next[1] < best[1] ? next : best));
  return distance < EDGE_BAND ? side : null;
}

/** Where the dragged pane would land: the half of this pane on that side, or all of it for a
 * swap. An edge drop makes an even split, so the preview is exactly the space it will take. */
function previewRect(side: SplitSide | null) {
  switch (side) {
    case 'left':
      return { top: 0, bottom: 0, left: 0, width: '50%' };
    case 'right':
      return { top: 0, bottom: 0, right: 0, width: '50%' };
    case 'up':
      return { left: 0, right: 0, top: 0, height: '50%' };
    case 'down':
      return { left: 0, right: 0, bottom: 0, height: '50%' };
    default:
      return { inset: 0 };
  }
}

/** The snap target for pane drag-and-drop. It exists only while a pane is actually in flight,
 * so it never sits on top of a window the DM is trying to use, and it covers the whole pane -
 * the panes *are* the snap grid here.
 *
 * Two kinds of drop (checklist P1b). The CENTRE trades the two windows' places, as it always
 * has. An EDGE moves the dragged window to that side of this one, splitting this pane and
 * giving the dragged one's old space back to its neighbours - how a DM builds a layout no
 * preset offers by dragging, instead of only through "Split" then "Swap". Hovering previews
 * exactly the space the window will take before the mouse is released. */
export function PaneDropZone({ slot, label }: PaneDropZoneProps) {
  const { draggingSlot, hoverSlot, hoverSide, setHoverSlot, dropOn, labelForSlot } = usePaneDrag();
  if (draggingSlot === null || draggingSlot === slot) return null;
  const over = hoverSlot === slot;
  const side = over ? hoverSide : null;
  const SideIcon = side ? SIDE_ICON[side] : SwapHorizIcon;
  const hint = side ? `Put ${labelForSlot(draggingSlot)} ${SIDE_WORD[side]} ${label}` : `Swap with ${label}`;

  // Mode-aware: the same 22% primary that reads as a clear snap tint over a light pane barely
  // registers over a dark one, so dark mode gets a stronger wash (checklist I-U5).
  const tint = (theme: Theme) => alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.34 : 0.2);

  return (
    <Box
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setHoverSlot(slot, sideAt(e));
      }}
      onDragLeave={(e) => {
        // dragleave also fires when crossing into a child; only a real exit clears the hover.
        if (over && !e.currentTarget.contains(e.relatedTarget as Node | null)) setHoverSlot(null);
      }}
      onDrop={(e) => {
        e.preventDefault();
        // Only a drag that started on a pane header may rearrange the workspace.
        if (!e.dataTransfer.types.includes(PANE_DRAG_TYPE)) return;
        dropOn(slot, sideAt(e));
      }}
      sx={{ position: 'absolute', inset: 0, zIndex: 6, borderRadius: 1.5 }}
    >
      {over && (
        <Box
          sx={{
            position: 'absolute',
            ...previewRect(side),
            borderRadius: 1.5,
            pointerEvents: 'none',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            transition: 'all .12s',
            bgcolor: tint,
            boxShadow: (theme) => `inset 0 0 0 2px ${theme.palette.primary.main}`,
          }}
        >
          <Stack
            direction="row"
            spacing={0.75}
            sx={{
              alignItems: 'center',
              px: 1.25,
              py: 0.75,
              mx: 1,
              borderRadius: 2,
              bgcolor: 'primary.main',
              color: 'primary.contrastText',
              boxShadow: 3,
              maxWidth: '100%',
            }}
          >
            <SideIcon fontSize="small" />
            <Typography variant="caption" noWrap sx={{ fontWeight: 700, minWidth: 0 }}>
              {hint}
            </Typography>
          </Stack>
        </Box>
      )}
    </Box>
  );
}
