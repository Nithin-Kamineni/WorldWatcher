/** The bottom-right corner of the canvas, as ONE column (Plan/11 §3.6, target T7).
 *
 * The publish progress card used to be `position: absolute; right: 16; bottom: 40` and the
 * minimap `right: 12; bottom: 12`, so publishing covered the minimap - two pieces of floating
 * chrome, each certain it owned the corner. They are a flex column now: progress cards on top,
 * then the minimap, then the globe options row, then the view cluster at the bottom. Nothing can
 * overlap anything, whatever is or isn't showing.
 *
 * The column itself takes no pointer events; each piece turns them back on, so the map is still
 * draggable through the gaps. */
import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import { EDITOR_ASSET_DRAWER_WIDTH, EDITOR_CANVAS_CHROME_GAP, EDITOR_CANVAS_CHROME_INSET } from '../../theme/layout';
import { useAssetBrowserStore } from '../../store/useAssetBrowserStore';
import { su } from '../../theme/uiScale';
import { GlobeOptionsRow } from './GlobeChrome';
import { EditorViewCluster } from './EditorViewCluster';
import { MapViewLegend } from './MapViewChrome';
import { EditorLegendCard } from './EditorLegendCard';

/** The progress-card stack (publish, export, print, and the chat's apply from UI8). */
export function EditorToasts({ children }: { children?: ReactNode }) {
  return (
    <Stack spacing={`${EDITOR_CANVAS_CHROME_GAP}px`} sx={{ alignItems: 'flex-end', width: su(380), maxWidth: '100%' }} data-testid="editor-toasts">
      {children}
    </Stack>
  );
}

export function EditorCanvasChrome({ run, toasts, minimap }: { run: (binding: string) => void; toasts?: ReactNode; minimap?: ReactNode }) {
  // Plan/11 UI5: the asset drawer owns the canvas's right edge while it is open.
  const drawerOpen = useAssetBrowserStore((s) => s.open);
  return (
    <Box
      data-testid="editor-canvas-chrome"
      sx={{
        position: 'absolute',
        right: `${EDITOR_CANVAS_CHROME_INSET + (drawerOpen ? EDITOR_ASSET_DRAWER_WIDTH : 0)}px`,
        transition: 'right 160ms ease-out',
        bottom: `${EDITOR_CANVAS_CHROME_INSET}px`,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        gap: `${EDITOR_CANVAS_CHROME_GAP}px`,
        zIndex: 20,
        pointerEvents: 'none',
        maxHeight: `calc(100% - ${EDITOR_CANVAS_CHROME_INSET * 2}px)`,
        '& > *': { pointerEvents: 'auto' },
      }}
    >
      <EditorToasts>{toasts}</EditorToasts>
      {/* Plan 12 S4: the data map's / season's key (nothing on Physical / Political). */}
      <MapViewLegend />
      {/* F9: the automatic legend (off by default) - under the data key, above the minimap. */}
      <EditorLegendCard />
      {minimap}
      <GlobeOptionsRow />
      <EditorViewCluster run={run} />
    </Box>
  );
}
