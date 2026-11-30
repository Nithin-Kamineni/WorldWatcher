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

/** Top bar: Flat | Globe - only on maps that have a globe (2:1 equirectangular atlas maps). */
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
      sx={{ '& .MuiToggleButton-root': { py: spx(3), px: spx(10), textTransform: 'none', gap: spx(6) } }}
    >
      <Tooltip title={withKey('Flat map - every tool works here', key)}>
        <ToggleButton value="flat" data-testid="globe-switch-flat">
          <MapIcon fontSize="small" />
          Flat
        </ToggleButton>
      </Tooltip>
      <Tooltip title={withKey('The map wrapped on a globe - drag rotates, wheel zooms, double-click centres, Home resets. Land, paint, freshwater and unexplored brushes, stamps, scatter, pins and labels work here', key)}>
        <ToggleButton value="globe" data-testid="globe-switch-globe">
          <PublicIcon fontSize="small" />
          Globe
          {key && (
            <Box component="span" sx={{ fontSize: '0.7em', opacity: 0.75, border: 1, borderColor: 'currentColor', borderRadius: 0.75, px: spx(4), lineHeight: 1.4 }}>
              {key}
            </Box>
          )}
        </ToggleButton>
      </Tooltip>
    </ToggleButtonGroup>
  );
}

/** Over the canvas while the globe shows: north compass, zoom / Home, graticule and lighting
 * toggles, "Open flat view here", and where the view is centred. */
export function GlobeControls() {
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
  // Where the pointer is (GLB-S1): one text write per animation frame at most, no React.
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
  const ui = globeUi(editor);
  const cam = ui.camera;
  const zoomBy = (k: number) => cam.zoomAt(cam.width / 2, cam.height / 2, k);
  const panel = { bgcolor: 'rgba(16,20,27,0.82)', color: '#e8eaed', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 2, backdropFilter: 'blur(4px)' };
  return (
    <Box sx={{ position: 'absolute', top: spx(12), right: spx(12), display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: spx(8), pointerEvents: 'none' }} data-testid="globe-controls">
      <Tooltip title="North is up" placement="left">
        <Box
          aria-label="North"
          sx={{ ...panel, pointerEvents: 'auto', width: su(46), height: su(46), borderRadius: '50%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', lineHeight: 1 }}
        >
          <Box component="svg" viewBox="0 0 12 10" sx={{ width: su(12), height: su(10), display: 'block' }}>
            <path d="M6 0 L12 10 L6 7.5 L0 10 Z" fill="#f2b84b" />
          </Box>
          <Typography component="span" sx={{ fontWeight: 700, fontSize: su(15), color: '#f2b84b' }}>
            N
          </Typography>
        </Box>
      </Tooltip>
      <Box sx={{ ...panel, pointerEvents: 'auto', p: spx(8), display: 'flex', flexDirection: 'column', gap: spx(6), minWidth: su(176) }}>
        <Box sx={{ display: 'flex', gap: spx(6), justifyContent: 'space-between' }}>
          <Tooltip title="Zoom out">
            <IconButton size="small" aria-label="Zoom out" onClick={() => zoomBy(0.8)} sx={{ color: 'inherit', border: '1px solid rgba(255,255,255,0.18)', borderRadius: 1.5, flex: 1 }}>
              <RemoveIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title="Zoom in">
            <IconButton size="small" aria-label="Zoom in" onClick={() => zoomBy(1.25)} sx={{ color: 'inherit', border: '1px solid rgba(255,255,255,0.18)', borderRadius: 1.5, flex: 1 }}>
              <AddIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title="Reset the view (Home)">
            <IconButton size="small" aria-label="Reset the globe view" data-testid="globe-home" onClick={() => cam.home()} sx={{ color: 'inherit', border: '1px solid rgba(255,255,255,0.18)', borderRadius: 1.5, flex: 1 }}>
              <HomeIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </Box>
        <ToggleButton
          size="small"
          value="graticule"
          selected={ui.graticule}
          onChange={() => setGlobeOptions(editor, { graticule: !ui.graticule })}
          sx={{ color: 'inherit', justifyContent: 'flex-start', gap: spx(8), textTransform: 'none', '&.Mui-selected': { color: '#f2b84b', borderColor: 'rgba(242,184,75,0.6)' } }}
        >
          <GridOnIcon fontSize="small" /> Graticule 15°
        </ToggleButton>
        <ToggleButton
          size="small"
          value="lighting"
          selected={ui.lighting}
          onChange={() => setGlobeOptions(editor, { lighting: !ui.lighting })}
          sx={{ color: 'inherit', justifyContent: 'flex-start', gap: spx(8), textTransform: 'none', '&.Mui-selected': { color: '#f2b84b', borderColor: 'rgba(242,184,75,0.6)' } }}
        >
          <WbSunnyIcon fontSize="small" /> Lighting
        </ToggleButton>
        <Tooltip title="Switch to the flat map, centred on this point at this scale" placement="left">
          <Button size="small" variant="outlined" color="inherit" data-testid="globe-open-flat" onClick={() => hideGlobe(editor, { here: true })} sx={{ textTransform: 'none', justifyContent: 'flex-start', borderColor: 'rgba(255,255,255,0.22)' }}>
            Open flat view here
          </Button>
        </Tooltip>
        <Typography variant="caption" sx={{ opacity: 0.75, px: spx(2) }} data-testid="globe-readout">
          Centred {readout}
        </Typography>
        <Typography variant="caption" sx={{ px: spx(2), mt: spx(-4), fontVariantNumeric: 'tabular-nums' }}>
          <Box component="span" sx={{ opacity: 0.75 }}>
            Cursor{' '}
          </Box>
          <Box component="span" ref={cursorRef} data-testid="globe-cursor-readout" sx={{ color: '#f2b84b' }}>
            —
          </Box>
        </Typography>
        <Typography variant="caption" sx={{ opacity: 0.55, px: spx(2), maxWidth: su(190), lineHeight: 1.35 }}>
          Drag rotates, wheel zooms, double-click centres. Space-drag rotates while a tool is active.
        </Typography>
      </Box>
    </Box>
  );
}
