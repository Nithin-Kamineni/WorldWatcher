/** The view cluster (Plan/11 §3.6, D2 a): everything that changes what you SEE, on the map
 * itself, bottom right.
 *
 * Zoom, fit, grid, minimap, flat/globe and the players eye used to be spread between the top bar,
 * the View menu and a floating globe panel - two to five places each (T8). They act on the map,
 * so they live on the map. The View menu keeps a by-name copy of each for finding them, and
 * every one of them still has its key.
 *
 * Cost: the zoom readout is written into a DOM node from a rAF loop, never React state - it
 * changes on every wheel notch. Each button that needs editor state is its own small component,
 * so a stroke's end re-renders a button, not the cluster. */
import { memo, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Tooltip from '@mui/material/Tooltip';
import AddIcon from '@mui/icons-material/Add';
import FitScreenIcon from '@mui/icons-material/FitScreen';
import GridOnIcon from '@mui/icons-material/GridOn';
import ListAltIcon from '@mui/icons-material/ListAlt';
import PictureInPictureIcon from '@mui/icons-material/PictureInPicture';
import RemoveIcon from '@mui/icons-material/Remove';
import { findUnexploredLayer } from '../../editor/core/document/unexplored';
import { globeAvailable, globeShown, globeUi } from '../../editor/core/globe/globeState';
import { toggleGrid } from '../../editor/core/overlay/gridActions';
import { useEditorChromeStore } from '../../store/useEditorChromeStore';
import { useEditorUiStore } from '../../store/useEditorUiStore';
import { EDITOR_VIEW_CLUSTER_HEIGHT } from '../../theme/layout';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';
import { useEditorKeymap, withKey } from './editorKeymap';
import { GlobeViewSwitch } from './GlobeChrome';
import { UnexploredPreviewButton } from './UnexploredControls';
import { LightingPreviewButton } from './EditorUxHost';
import { TOUR_TARGETS } from './tourTargets';

/** One button in the cluster. su(32) square, quiet until hovered. */
function ClusterButton({ label, testId, onClick, onContextMenu, selected, children }: { label: string; testId?: string; onClick: () => void; onContextMenu?: (e: React.MouseEvent) => void; selected?: boolean; children: React.ReactNode }) {
  return (
    <Tooltip title={label}>
      <IconButton
        size="small"
        aria-label={label}
        aria-pressed={selected}
        data-testid={testId}
        onClick={onClick}
        onContextMenu={onContextMenu}
        sx={{
          width: su(32),
          height: su(32),
          borderRadius: 1.5,
          color: selected ? 'primary.main' : 'text.secondary',
          bgcolor: selected ? 'action.selected' : 'transparent',
          '&:hover': { color: 'text.primary' },
        }}
      >
        {children}
      </IconButton>
    </Tooltip>
  );
}

function ClusterDivider() {
  return <Divider orientation="vertical" flexItem sx={{ my: 0.75, borderColor: 'editor.glassBorder' }} />;
}

/** − 125% + . The number is a rAF text write and opens the zoom menu. */
function ZoomGroup({ run }: { run: (binding: string) => void }) {
  const editor = useEditor();
  const keys = useEditorKeymap();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const readRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let raf = 0;
    let last = '';
    const loop = () => {
      const text = globeShown(editor) ? `×${globeUi(editor).camera.zoom.toFixed(1)}` : `${Math.round(editor.camera.zoom * 100)}%`;
      if (text !== last && readRef.current) {
        readRef.current.textContent = text;
        last = text;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [editor]);

  const zoomTo = (k: number) => {
    setAnchor(null);
    // Not a binding: an exact zoom, about the middle of the view, the way the camera's own
    // zoomAt works for the wheel.
    const el = document.querySelector<HTMLCanvasElement>('canvas[data-testid="editor-canvas"]');
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (globeShown(editor)) {
      const cam = globeUi(editor).camera;
      cam.zoomAt(r.width / 2, r.height / 2, k / cam.zoom);
      return;
    }
    editor.camera.zoomAt({ x: r.width / 2, y: r.height / 2 }, k / editor.camera.zoom);
  };

  return (
    <>
      <ClusterButton label={withKey('Zoom out', keys.keyFor('view.zoomOut'))} testId="view-zoom-out" onClick={() => run('view.zoomOut')}>
        <RemoveIcon fontSize="small" />
      </ClusterButton>
      <Tooltip title="Zoom: pick a size">
        <Box
          component="button"
          type="button"
          data-testid="view-zoom-level"
          aria-haspopup="menu"
          onClick={(e) => setAnchor(e.currentTarget)}
          sx={{
            minWidth: su(48),
            height: su(32),
            px: 0.5,
            border: 0,
            borderRadius: 1.5,
            bgcolor: 'transparent',
            color: 'text.primary',
            font: 'inherit',
            fontSize: su(12),
            fontVariantNumeric: 'tabular-nums',
            cursor: 'pointer',
            '&:hover': { bgcolor: 'action.hover' },
          }}
        >
          <Box component="span" ref={readRef}>
            100%
          </Box>
        </Box>
      </Tooltip>
      <ClusterButton label={withKey('Zoom in', keys.keyFor('view.zoomIn'))} testId="view-zoom-in" onClick={() => run('view.zoomIn')}>
        <AddIcon fontSize="small" />
      </ClusterButton>
      <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)}>
        <MenuItem
          data-testid="view-zoom-fit"
          onClick={() => {
            setAnchor(null);
            run('view.fit');
          }}
        >
          <ListItemText primary="Fit the whole map" />
        </MenuItem>
        {[0.5, 1, 2].map((k) => (
          <MenuItem key={k} data-testid={`view-zoom-${k * 100}`} onClick={() => zoomTo(k)}>
            <ListItemText primary={`${k * 100}%`} />
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

/** Grid on / off. Right-click opens the grid's settings. */
const GridButton = memo(function GridButton() {
  const editor = useEditor();
  useEditorVersion();
  const keys = useEditorKeymap();
  const openGrid = useEditorChromeStore((s) => s.openGridPanel);
  const g = editor.doc.canvas.grid;
  const on = g.kind !== 'none' && g.visible;
  return (
    <ClusterButton
      label={withKey(on ? 'Hide the grid (right-click for its settings)' : 'Show the grid (right-click for its settings)', keys.keyFor('grid.toggle'))}
      testId="view-grid"
      selected={on}
      onClick={() => void toggleGrid(editor)}
      onContextMenu={(e) => {
        e.preventDefault();
        openGrid();
      }}
    >
      <GridOnIcon fontSize="small" />
    </ClusterButton>
  );
});

function MinimapButton() {
  const visible = useEditorUiStore((s) => s.minimapVisible);
  const setVisible = useEditorUiStore((s) => s.setMinimapVisible);
  return (
    <ClusterButton label={visible ? 'Hide the minimap' : 'Show the minimap'} testId="view-minimap" selected={visible} onClick={() => setVisible(!visible)}>
      <PictureInPictureIcon fontSize="small" />
    </ClusterButton>
  );
}

/** F9: the automatic legend card on / off. */
function LegendButton() {
  const visible = useEditorUiStore((s) => s.legendVisible);
  const setVisible = useEditorUiStore((s) => s.setLegendVisible);
  return (
    <ClusterButton label={visible ? 'Hide the legend' : 'Show the legend'} testId="view-legend" selected={visible} onClick={() => setVisible(!visible)}>
      <ListAltIcon fontSize="small" />
    </ClusterButton>
  );
}

/** Flat|Globe, the players eye and (on battlemaps) Lighting: each only exists on some maps, so
 * the divider in front of them has to know the same thing they do. */
const ViewStateGroup = memo(function ViewStateGroup() {
  const editor = useEditor();
  useEditorVersion();
  const any = globeAvailable(editor) || (editor.doc.mode === 'atlas' && !!findUnexploredLayer(editor.doc)) || editor.doc.mode === 'battlemap';
  if (!any) return null;
  return (
    <>
      <ClusterDivider />
      <GlobeViewSwitch />
      <UnexploredPreviewButton />
      <LightingPreviewButton />
    </>
  );
});

export function EditorViewCluster({ run }: { run: (binding: string) => void }) {
  const keys = useEditorKeymap();
  return (
    <Box
      data-testid="editor-view-cluster"
      data-tour={TOUR_TARGETS.viewCluster}
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 0.25,
        height: EDITOR_VIEW_CLUSTER_HEIGHT,
        px: 0.5,
        borderRadius: `${su(10)}px`,
        bgcolor: 'editor.glass',
        backdropFilter: (t) => t.palette.editor.glassBlur,
        border: 1,
        borderColor: 'editor.glassBorder',
        boxShadow: (t) => t.palette.editor.glassShadow,
        pointerEvents: 'auto',
      }}
    >
      <ZoomGroup run={run} />
      <ClusterDivider />
      <ClusterButton label={withKey('Fit the map to the window', keys.keyFor('view.fit'))} testId="view-fit" onClick={() => run('view.fit')}>
        <FitScreenIcon fontSize="small" />
      </ClusterButton>
      <ClusterDivider />
      <GridButton />
      <MinimapButton />
      <LegendButton />
      <ViewStateGroup />
    </Box>
  );
}
