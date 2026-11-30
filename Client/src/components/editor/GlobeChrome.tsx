/** The Globe view's chrome (Plan/10 §4.5, GLB5): the Flat | Globe switch in the top bar, and the
 * compass + controls over the canvas while the globe shows. The globe itself (camera, texture,
 * input) runs outside React (editor/render/GlobeView.ts); these only read `globeUi` and re-render
 * on a switch / option change, plus a 4 Hz poll of the centre readout while it shows - never per
 * frame. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import RemoveIcon from '@mui/icons-material/Remove';
import HomeIcon from '@mui/icons-material/Home';
import PublicIcon from '@mui/icons-material/Public';
import MapIcon from '@mui/icons-material/Map';
import GridOnIcon from '@mui/icons-material/GridOn';
import WbSunnyIcon from '@mui/icons-material/WbSunny';
import type { Editor } from '../../editor/core/Editor';
import { formatLonLat } from '../../editor/core/globe/globeMath';
import { globeAvailable, globeShown, globeUi, hideGlobe, onGlobeChange, setGlobeOptions, showGlobe } from '../../editor/core/globe/globeState';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { useEditorKeymap, withKey } from './editorKeymap';

/** A scaled CSS length: MUI reads a bare number in spacing props as theme.spacing units. */
const spx = (n: number) => `${su(n)}px`;

function useGlobeVersion(editor: Editor): number {
  return useSyncExternalStore(
    (cb) => onGlobeChange(editor, cb),
    () => globeUi(editor).version,
    () => globeUi(editor).version,
  );
}

/** The view cluster's Flat | Globe (Plan/11 §3.6; it was in the top bar until UI1) - only on maps
 * that have a globe (2:1 equirectangular atlas maps). */
export function GlobeViewSwitch() {
  const editor = useEditor();
  useGlobeVersion(editor);
  const keys = useEditorKeymap();
  if (!globeAvailable(editor)) return null;
  const shown = globeShown(editor);
  const key = keys.keyFor('view.globe');
  return (
    <ToggleButtonGroup
      size="small"
      exclusive
      value={shown ? 'globe' : 'flat'}
      onChange={(_, v: 'flat' | 'globe' | null) => {
        if (v === 'globe') showGlobe(editor, null);
        else if (v === 'flat') hideGlobe(editor);
      }}
      aria-label="Flat or globe view"
      data-testid="globe-switch"
      sx={{
        ml: spx(2),
        '& .MuiToggleButton-root': { py: 0, px: spx(8), height: su(28), border: 0, borderRadius: `${su(8)}px`, textTransform: 'none', gap: spx(5), fontSize: su(12), color: 'text.secondary' },
        '& .MuiToggleButton-root.Mui-selected': { color: 'primary.main' },
      }}
    >
      <Tooltip title={withKey('Flat map - every tool works here', key)}>
        <ToggleButton value="flat" data-testid="globe-switch-flat">
          <MapIcon sx={{ fontSize: su(16) }} />
          Flat
        </ToggleButton>
      </Tooltip>
      <Tooltip title={withKey('The map wrapped on a globe - drag rotates, wheel zooms, double-click centres, Home resets. Land, paint, freshwater and unexplored brushes, stamps, scatter, pins and labels work here', key)}>
        <ToggleButton value="globe" data-testid="globe-switch-globe">
          <PublicIcon sx={{ fontSize: su(16) }} />
          Globe
        </ToggleButton>
      </Tooltip>
    </ToggleButtonGroup>
  );
}


/** Over the canvas while the globe shows, as a second row directly above the view cluster
 * (Plan/11 §3.10): north, zoom / Home, graticule and lighting, "Open flat view here". It used to
 * be a free-floating panel in the opposite corner, which made two control areas for one map.
 * The readouts went to the status bar - see `GlobeStatusReadout` below. */
export function GlobeOptionsRow() {
  const editor = useEditor();
  useGlobeVersion(editor);
  if (!globeShown(editor)) return null;
  const ui = globeUi(editor);
  const cam = ui.camera;
  const zoomBy = (k: number) => cam.zoomAt(cam.width / 2, cam.height / 2, k);
  const iconSx = { width: su(28), height: su(28), borderRadius: 1.5, color: 'text.secondary', '&:hover': { color: 'text.primary' } };
  const toggleSx = {
    py: 0,
    px: spx(8),
    height: su(28),
    border: 0,
    borderRadius: `${su(8)}px`,
    textTransform: 'none',
    gap: spx(5),
    fontSize: su(12),
    color: 'text.secondary',
    '&.Mui-selected': { color: 'primary.main' },
  } as const;
  return (
    <Box
      data-testid="globe-controls"
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: spx(2),
        px: 0.5,
        py: spx(2),
        borderRadius: `${su(10)}px`,
        bgcolor: 'editor.glass',
        backdropFilter: (t) => t.palette.editor.glassBlur,
        border: 1,
        borderColor: 'editor.glassBorder',
        boxShadow: (t) => t.palette.editor.glassShadow,
        pointerEvents: 'auto',
      }}
    >
      <Tooltip title="North is up">
        <Box aria-label="North" sx={{ display: 'flex', alignItems: 'center', gap: spx(3), px: spx(6), color: 'primary.main' }}>
          <Box component="svg" viewBox="0 0 12 10" sx={{ width: su(10), height: su(9), display: 'block' }}>
            <path d="M6 0 L12 10 L6 7.5 L0 10 Z" fill="currentColor" />
          </Box>
          <Typography component="span" sx={{ fontWeight: 700, fontSize: su(12), lineHeight: 1 }}>
            N
          </Typography>
        </Box>
      </Tooltip>
      <Tooltip title="Zoom out">
        <IconButton size="small" aria-label="Zoom out" onClick={() => zoomBy(0.8)} sx={iconSx}>
          <RemoveIcon sx={{ fontSize: su(16) }} />
        </IconButton>
      </Tooltip>
      <Tooltip title="Zoom in">
        <IconButton size="small" aria-label="Zoom in" onClick={() => zoomBy(1.25)} sx={iconSx}>
          <AddIcon sx={{ fontSize: su(16) }} />
        </IconButton>
      </Tooltip>
      <Tooltip title="Reset the view (Home)">
        <IconButton size="small" aria-label="Reset the globe view" data-testid="globe-home" onClick={() => cam.home()} sx={iconSx}>
          <HomeIcon sx={{ fontSize: su(16) }} />
        </IconButton>
      </Tooltip>
      <ToggleButton size="small" value="graticule" selected={ui.graticule} onChange={() => setGlobeOptions(editor, { graticule: !ui.graticule })} sx={toggleSx}>
        <GridOnIcon sx={{ fontSize: su(16) }} /> Graticule 15°
      </ToggleButton>
      <ToggleButton size="small" value="lighting" selected={ui.lighting} onChange={() => setGlobeOptions(editor, { lighting: !ui.lighting })} sx={toggleSx}>
        <WbSunnyIcon sx={{ fontSize: su(16) }} /> Lighting
      </ToggleButton>
      <Tooltip title="Switch to the flat map, centred on this point at this scale. Drag rotates, wheel zooms, double-click centres; Space-drag rotates while a tool is active.">
        <Button size="small" data-testid="globe-open-flat" onClick={() => hideGlobe(editor, { here: true })} sx={{ textTransform: 'none', fontSize: su(12), color: 'text.secondary' }}>
          Open flat view here
        </Button>
      </Tooltip>
    </Box>
  );
}

/** The status bar's cursor slot while the globe shows (Plan/11 §3.10): where the view is centred
 * and where the pointer is, in degrees. The cursor half is one text write per animation frame at
 * most, no React (GLB-S1). */
export function GlobeStatusReadout() {
  const editor = useEditor();
  useGlobeVersion(editor);
  const shown = globeShown(editor);
  const [readout, setReadout] = useState('');
  useEffect(() => {
    if (!shown) return;
    const cam = globeUi(editor).camera;
    let last = -1;
    const tick = () => {
      if (cam.version === last) return;
      last = cam.version;
      setReadout(`${formatLonLat({ lon: cam.lon, lat: cam.lat })} · zoom ${cam.zoom.toFixed(1)}`);
    };
    tick();
    const t = window.setInterval(tick, 250);
    return () => window.clearInterval(t);
  }, [editor, shown]);

  const cursorRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!shown) return;
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-testid="editor-canvas"]');
    if (!canvas) return;
    const cam = globeUi(editor).camera;
    let raf = 0;
    let at: { x: number; y: number } | null = null;
    let last = '';
    const write = () => {
      raf = 0;
      const el = cursorRef.current;
      if (!el) return;
      const ll = at ? cam.screenToLonLat(at.x, at.y) : null;
      const text = ll ? formatLonLat(ll, 1) : '—';
      if (text !== last) el.textContent = last = text;
    };
    const queue = () => {
      if (!raf) raf = requestAnimationFrame(write);
    };
    const onMove = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      at = { x: e.clientX - r.left, y: e.clientY - r.top };
      queue();
    };
    const onLeave = () => {
      at = null;
      queue();
    };
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerleave', onLeave);
    // The globe turning under a still pointer changes the point too.
    const t = window.setInterval(queue, 100);
    return () => {
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerleave', onLeave);
      window.clearInterval(t);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [editor, shown]);

  if (!shown) return null;
  return (
    <Typography variant="caption" component="span" sx={{ fontVariantNumeric: 'tabular-nums' }}>
      <Box component="span" data-testid="globe-readout">
        Centred {readout}
      </Box>
      <Box component="span" sx={{ opacity: 0.75 }}>
        {' · cursor '}
      </Box>
      <Box component="span" ref={cursorRef} data-testid="globe-cursor-readout">
        —
      </Box>
    </Typography>
  );
}
