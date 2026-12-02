/** F9: the automatic legend on the canvas - a glass card in the bottom-right column, above the
 * minimap, listing the territories, borders, routes, places and symbols actually drawn
 * (`editor/core/legend`). Off by default (calm chrome); the view cluster's Legend button, the View
 * menu and `legend.show` turn it on.
 *
 * Cost: the model is rebuilt at most ~4 times a second, only after something it reads changed -
 * vector / object deltas, doc writes, the map view, the floor, faction colours landing, the
 * catalogue, and (scope "On screen") the camera, compared by version in a rAF. React state is set
 * only when the model's `key` changes, so a pan that changes nothing re-renders nothing. Closed,
 * it is not mounted at all. */
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { useTheme, type Theme } from '@mui/material/styles';
import DownloadIcon from '@mui/icons-material/Download';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ListAltIcon from '@mui/icons-material/ListAlt';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import type { Editor } from '../../editor/core/Editor';
import { editorLinkResolver } from '../../editor/core/atlas/editorLinks';
import type { LegendModel, LegendSwatch } from '../../editor/core/legend/legend';
import { editorLegend } from '../../editor/core/legend/legendEditor';
import { onMapViewChange } from '../../editor/core/view/mapView';
import { drawLegendSwatch, pinSwatchUrl, renderLegendPng, stampSwatchUrl } from '../../editor/io/legendImage';
import { safeFileName, saveBytesAs } from '../../desktop/shell';
import { useEditorUiStore, type LegendScope } from '../../store/useEditorUiStore';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';

const spx = (n: number) => `${su(n)}px`;

const glassSx = {
  bgcolor: 'editor.glass',
  backdropFilter: (t: Theme) => t.palette.editor.glassBlur,
  border: 1,
  borderColor: 'editor.glassBorder',
  boxShadow: (t: Theme) => t.palette.editor.glassShadow,
  borderRadius: `${su(10)}px`,
} as const;

/** At most this often (ms) - the "~4 a second" budget. */
const RECOMPUTE_MS = 250;

function viewSizeOf(): { width: number; height: number } | null {
  const el = document.querySelector<HTMLCanvasElement>('canvas[data-testid="editor-canvas"]');
  return el ? { width: el.clientWidth, height: el.clientHeight } : null;
}

/** The live legend model: recomputed on change, throttled, state set only on a new key. */
function useLegendModel(editor: Editor, scope: LegendScope): LegendModel {
  const compute = useCallback(() => editorLegend(editor, { scope, viewSize: viewSizeOf() }), [editor, scope]);
  const [model, setModel] = useState<LegendModel>(compute);
  const keyRef = useRef(model.key);

  useEffect(() => {
    let timer = 0;
    let last = 0;
    let disposed = false;
    const run = () => {
      timer = 0;
      if (disposed) return;
      last = performance.now();
      const m = compute();
      if (m.key !== keyRef.current) {
        keyRef.current = m.key;
        setModel(m);
      }
    };
    const schedule = () => {
      if (timer || disposed) return;
      timer = window.setTimeout(run, Math.max(0, RECOMPUTE_MS - (performance.now() - last)));
    };
    run();
    const offs = [
      editor.onVector(() => schedule()),
      editor.onObjects(() => schedule()),
      editor.subscribe(schedule),
      editor.onFloor(() => schedule()),
      editor.assets.subscribe(schedule),
      onMapViewChange(editor, schedule),
    ];
    const resolver = editorLinkResolver(editor);
    if (resolver) offs.push(resolver.subscribe(schedule));
    // The camera (and the canvas size): a number compare a frame, only while listing the screen.
    let raf = 0;
    if (scope === 'screen') {
      let cam = editor.camera.version;
      let size = '';
      const tick = () => {
        raf = requestAnimationFrame(tick);
        const v = viewSizeOf();
        const sk = v ? `${v.width}x${v.height}` : '';
        if (editor.camera.version !== cam || sk !== size) {
          cam = editor.camera.version;
          size = sk;
          schedule();
        }
      };
      raf = requestAnimationFrame(tick);
    }
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      cancelAnimationFrame(raf);
      for (const off of offs) off();
    };
  }, [editor, scope, compute]);

  return model;
}

/** A swatch: lines and fills drawn by the same code as the PNG; pins and stamps as images. */
const Swatch = memo(function Swatch({ swatch }: { swatch: LegendSwatch }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const w = su(30);
  const h = su(16);
  useLayoutEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    // Legend px are drawn at the card's UI scale, so a 3 px road stays proportionate to the text.
    drawLegendSwatch(ctx, swatch, 0, 0, c.width, c.height, (w / 30) * dpr);
  }, [swatch, w, h]);
  if (swatch.kind === 'pin') {
    const size = Math.min(h + su(4), su(swatch.size ?? 18));
    return (
      <Box sx={{ width: w, height: h, display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
        <img src={pinSwatchUrl(swatch.colour, swatch.glyph)} alt="" width={size} height={size} draggable={false} />
      </Box>
    );
  }
  if (swatch.kind === 'stamp') {
    const url = stampSwatchUrl(swatch.assetId);
    return (
      <Box sx={{ width: w, height: h, display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
        {url && <img src={url} alt="" loading="lazy" draggable={false} style={{ maxWidth: w, maxHeight: h + su(4), objectFit: 'contain' }} onError={(e) => (e.currentTarget.style.visibility = 'hidden')} />}
      </Box>
    );
  }
  return <canvas ref={ref} style={{ width: w, height: h, flex: 'none', display: 'block' }} aria-hidden />;
});

function LegendBody({ model }: { model: LegendModel }) {
  if (model.empty)
    return (
      <Typography sx={{ fontSize: su(12), color: 'text.secondary', py: spx(4) }} data-testid="legend-empty">
        Nothing drawn here yet - territories, roads, pins and stamps show up as you add them.
      </Typography>
    );
  return (
    <>
      {model.sections.map((s) => (
        <Box key={s.id} data-testid={`legend-section-${s.id}`} sx={{ '&:not(:first-of-type)': { mt: spx(6) } }}>
          <Typography component="h3" sx={{ m: 0, fontSize: su(10), fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'text.secondary', mb: spx(2) }}>
            {s.title}
          </Typography>
          {s.entries.map((e) => (
            <Box key={e.id} data-testid={`legend-entry-${e.id}`} sx={{ display: 'flex', alignItems: 'center', gap: spx(8), minHeight: su(20) }}>
              <Swatch swatch={e.swatch} />
              <Typography noWrap sx={{ flex: 1, minWidth: 0, fontSize: su(12) }} title={e.label}>
                {e.label}
              </Typography>
              {e.count !== undefined && e.count > 1 && <Typography sx={{ fontSize: su(11), color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}>{e.count.toLocaleString()}</Typography>}
            </Box>
          ))}
          {s.more ? <Typography sx={{ fontSize: su(11), fontStyle: 'italic', color: 'text.secondary', pl: spx(38) }}>+ {s.more} more</Typography> : null}
        </Box>
      ))}
    </>
  );
}

function OpenLegendCard({ onCollapse }: { onCollapse: () => void }) {
  const editor = useEditor();
  const theme = useTheme();
  const scope = useEditorUiStore((s) => s.legendScope);
  const setScope = useEditorUiStore((s) => s.setLegendScope);
  const setVisible = useEditorUiStore((s) => s.setLegendVisible);
  const model = useLegendModel(editor, scope);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);

  const download = async () => {
    setMenu(null);
    setBusy(true);
    try {
      const blob = await renderLegendPng(model, { scale: 2, theme: theme.palette.mode === 'dark' ? 'dark' : 'light' });
      await saveBytesAs(new Uint8Array(await blob.arrayBuffer()), { suggestedName: safeFileName(scope === 'screen' ? 'Legend (on screen)' : 'Legend', 'png'), filters: [{ name: 'PNG image', extensions: ['png'] }] });
    } catch (e) {
      editor.notify(`The legend could not be saved: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box data-testid="editor-legend" data-legend-key={model.key} sx={{ ...glassSx, width: su(240), display: 'flex', flexDirection: 'column', maxHeight: su(380), minHeight: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: spx(4), px: spx(10), pt: spx(6), pb: spx(4) }}>
        <Typography component="h2" sx={{ m: 0, fontSize: su(13), fontWeight: 600, flex: 1 }}>
          Legend
        </Typography>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={scope}
          onChange={(_, v: LegendScope | null) => v && setScope(v)}
          aria-label="What the legend lists"
          sx={{ '& .MuiToggleButton-root': { py: 0, px: spx(6), fontSize: su(10.5), textTransform: 'none', lineHeight: 1.6 } }}
        >
          <ToggleButton value="screen" data-testid="legend-scope-screen">
            On screen
          </ToggleButton>
          <ToggleButton value="map" data-testid="legend-scope-map">
            Whole map
          </ToggleButton>
        </ToggleButtonGroup>
        <Tooltip title="Legend options">
          <IconButton size="small" aria-label="Legend options" aria-haspopup="menu" data-testid="legend-menu" onClick={(e) => setMenu(e.currentTarget)} disabled={busy} sx={{ width: su(24), height: su(24) }}>
            <MoreHorizIcon sx={{ fontSize: su(18) }} />
          </IconButton>
        </Tooltip>
        <Tooltip title="Collapse">
          <IconButton size="small" aria-label="Collapse the legend" data-testid="legend-collapse" onClick={onCollapse} sx={{ width: su(24), height: su(24) }}>
            <ExpandMoreIcon sx={{ fontSize: su(18) }} />
          </IconButton>
        </Tooltip>
      </Box>
      <Box sx={{ px: spx(10), pb: spx(8), overflowY: 'auto', minHeight: 0 }}>
        <LegendBody model={model} />
      </Box>
      <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)}>
        <MenuItem data-testid="legend-download" onClick={() => void download()} disabled={model.empty}>
          <ListItemIcon>
            <DownloadIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Download as PNG" />
        </MenuItem>
        <MenuItem
          data-testid="legend-hide"
          onClick={() => {
            setMenu(null);
            setVisible(false);
          }}
        >
          <ListItemIcon>
            <VisibilityOffIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Hide" />
        </MenuItem>
      </Menu>
    </Box>
  );
}

/** Mounted by EditorCanvasChrome above the minimap. Nothing at all while the legend is off. */
export function EditorLegendCard() {
  const visible = useEditorUiStore((s) => s.legendVisible);
  const [collapsed, setCollapsed] = useState(false);
  if (!visible) return null;
  if (collapsed)
    return (
      <Tooltip title="Show the legend">
        <Box
          component="button"
          type="button"
          data-testid="editor-legend-collapsed"
          onClick={() => setCollapsed(false)}
          sx={{ ...glassSx, display: 'flex', alignItems: 'center', gap: spx(6), height: su(32), px: spx(10), color: 'text.primary', font: 'inherit', fontSize: su(12), cursor: 'pointer', '&:hover': { bgcolor: 'action.hover' } }}
        >
          <ListAltIcon sx={{ fontSize: su(16) }} />
          Legend
        </Box>
      </Tooltip>
    );
  return <OpenLegendCard onCollapse={() => setCollapsed(true)} />;
}
