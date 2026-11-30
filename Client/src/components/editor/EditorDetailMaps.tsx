/** Nested detail maps in the editor (Phase 8, decided 10R + b). The chrome for
 * editor/io/detailMapIo.ts:
 *
 * - `DetailMapControls` (top bar): "Detail map" menu - "Detail map from selection…" (a crop drag on
 *   the canvas), "Re-pull terrain from parent", "Open parent map".
 * - `EditorBreadcrumb` (top bar, next to the title): world -> region -> city from
 *   GET /atlas/projects/{id}/breadcrumb, each ancestor a link to its editor.
 * - `EditorDetailHost` (over the canvas): the crop overlay, the "new detail map" dialog with
 *   progress, and the dashed outline + name of each child map (click -> open it). DOM, so never in
 *   an export; it follows the camera on animation frames only while something is shown.
 *
 * Per-editor UI state lives in a WeakMap with listeners (useSyncExternalStore). */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import Breadcrumbs from '@mui/material/Breadcrumbs';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import LinearProgress from '@mui/material/LinearProgress';
import Link from '@mui/material/Link';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Divider from '@mui/material/Divider';
import Paper from '@mui/material/Paper';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import Alert from '@mui/material/Alert';
import { DETAIL_LATITUDE_WARN, rectMaxLatitude } from '../../editor/core/canvas/globeReady';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import CropFreeIcon from '@mui/icons-material/CropFree';
import NavigateNextIcon from '@mui/icons-material/NavigateNext';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import SyncIcon from '@mui/icons-material/Sync';
import ZoomInMapIcon from '@mui/icons-material/ZoomInMap';
import MapIcon from '@mui/icons-material/MapOutlined';
import { getAtlasBreadcrumb, getAtlasChildren } from '../../api/resources/atlas';
import type { Editor } from '../../editor/core/Editor';
import type { EditorScene } from '../../editor/render/EditorScene';
import { childCanvasSize, DETAIL_RESOLUTIONS, rectFromDrag, type DetailResolution, type Rect } from '../../editor/core/atlas/detailRect';
import { createDetailMap, repullTerrain, type DetailProgress } from '../../editor/io/detailMapIo';
import { editorPath } from '../../routes/paths';
import type { AtlasProjectCard, BreadcrumbItem } from '../../types/atlas';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';

// ------------------------------------------------------------------------------ UI state

interface DetailUi {
  cropping: boolean;
  /** The crop being dragged / confirmed, parent image px. */
  rect: Rect | null;
  dialog: boolean;
  /** Children changed (a map was just created): the host refetches. */
  childrenVersion: number;
  version: number;
}

const states = new WeakMap<object, DetailUi>();
const listeners = new WeakMap<object, Set<() => void>>();

function ui(editor: object): DetailUi {
  let s = states.get(editor);
  if (!s) states.set(editor, (s = { cropping: false, rect: null, dialog: false, childrenVersion: 0, version: 0 }));
  return s;
}

function update(editor: object, patch: Partial<Omit<DetailUi, 'version'>>): void {
  const s = ui(editor);
  Object.assign(s, patch);
  s.version++;
  for (const fn of listeners.get(editor) ?? []) fn();
}

function useDetailUi(editor: object): DetailUi {
  useSyncExternalStore(
    (cb) => {
      let set = listeners.get(editor);
      if (!set) listeners.set(editor, (set = new Set()));
      set.add(cb);
      return () => set.delete(cb);
    },
    () => ui(editor).version,
  );
  return ui(editor);
}

/** Start the crop drag (top bar menu, automation-free UI path). */
function startDetailCrop(editor: Editor): void {
  editor.setTool('select');
  update(editor, { cropping: true, rect: null, dialog: false });
}

function canvasEl(): HTMLCanvasElement | null {
  return document.querySelector<HTMLCanvasElement>('canvas[data-testid="editor-canvas"]');
}

/** Re-render on camera moves (rAF poll of camera.version) while `active`. */
function useCameraVersion(editor: Editor, active: boolean): number {
  const [v, setV] = useState(editor.camera.version);
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    let last = -1;
    const loop = () => {
      if (editor.camera.version !== last) {
        last = editor.camera.version;
        setV(last);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [editor, active]);
  return v;
}

function screenRect(editor: Editor, r: Rect): { left: number; top: number; width: number; height: number } {
  const a = editor.camera.worldToScreen({ x: r.x, y: r.y });
  const b = editor.camera.worldToScreen({ x: r.x + r.width, y: r.y + r.height });
  return { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

const fmtPx = (n: number) => n.toLocaleString('en-US');

// ------------------------------------------------------------------------------ top bar

/** Save, then go to another project's editor. */
async function openProject(editor: Editor, navigate: (to: string) => void, worldId: string, projectId: string): Promise<void> {
  if (editor.dirty) await editor.save();
  navigate(editorPath(worldId, projectId));
}

export function DetailMapControls({ worldId, onNotice }: { worldId: string; onNotice: (msg: string, severity?: 'success' | 'info' | 'warning' | 'error') => void }) {
  const editor = useEditor();
  useEditorVersion();
  const navigate = useNavigate();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [busy, setBusy] = useState<DetailProgress | null>(null);
  if (editor.doc.mode !== 'atlas') return null;
  const parent = editor.doc.parent;
  const close = () => setAnchor(null);
  const repull = async () => {
    close();
    setBusy({ phase: 'terrain', progress: 0, message: 'Reading the parent map…' });
    try {
      const n = await repullTerrain(editor, setBusy);
      onNotice(n ? 'Terrain re-pulled from the parent map (one undo step).' : 'The terrain already matches the parent map.', 'success');
    } catch (e) {
      onNotice(`Could not re-pull the terrain: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <Button
        size="small"
        onClick={(e) => setAnchor(e.currentTarget)}
        startIcon={<ZoomInMapIcon fontSize="small" />}
        endIcon={<ArrowDropDownIcon />}
        data-testid="detail-menu"
        aria-haspopup="menu"
        disabled={!!busy}
      >
        {busy ? `${busy.message} ${Math.round(busy.progress * 100)}%` : 'Detail map'}
      </Button>
      <Menu anchorEl={anchor} open={!!anchor} onClose={close}>
        <MenuItem
          data-testid="detail-from-selection"
          onClick={() => {
            close();
            startDetailCrop(editor);
          }}
        >
          <ListItemIcon>
            <CropFreeIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Detail map from selection…" secondary="Drag a rectangle; it becomes a new map at higher resolution" />
        </MenuItem>
        {parent && <Divider />}
        {parent && (
          <MenuItem data-testid="detail-repull" onClick={() => void repull()}>
            <ListItemIcon>
              <SyncIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Re-pull terrain from parent" secondary="Land, water and paint from the parent's saved map; paths, stamps and labels stay" />
          </MenuItem>
        )}
        {parent && (
          <MenuItem
            data-testid="detail-open-parent"
            onClick={() => {
              close();
              void openProject(editor, navigate, worldId, parent.projectId);
            }}
          >
            <ListItemIcon>
              <OpenInNewIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Open parent map" />
          </MenuItem>
        )}
      </Menu>
    </>
  );
}

/** world -> region -> city. Hidden for a top-level map (a one-item trail says nothing). */
export function EditorBreadcrumb({ worldId }: { worldId: string }) {
  const editor = useEditor();
  const navigate = useNavigate();
  const [items, setItems] = useState<BreadcrumbItem[]>([]);
  const parentId = editor.doc.parent?.projectId ?? null;
  useEffect(() => {
    let live = true;
    if (!parentId) {
      setItems([]);
      return;
    }
    getAtlasBreadcrumb(editor.projectId)
      .then((rows) => live && setItems(rows))
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, [editor, parentId]);
  if (items.length < 2) return null;
  const ancestors = items.slice(0, -1);
  return (
    <Breadcrumbs
      separator={<NavigateNextIcon sx={{ fontSize: su(16) }} />}
      aria-label="Detail map trail"
      data-testid="editor-breadcrumb"
      sx={{ minWidth: 0, '& .MuiBreadcrumbs-ol': { flexWrap: 'nowrap' }, '& .MuiBreadcrumbs-li': { minWidth: 0 } }}
    >
      {ancestors.map((it) => (
        <Link
          key={it.id}
          component={RouterLink}
          to={editorPath(worldId, it.id)}
          underline="hover"
          color="text.secondary"
          variant="body2"
          noWrap
          data-testid="editor-breadcrumb-link"
          sx={{ display: 'flex', alignItems: 'center', gap: 0.5, maxWidth: '14vw' }}
          onClick={(e) => {
            if (e.ctrlKey || e.metaKey || e.button !== 0) return;
            e.preventDefault();
            void openProject(editor, navigate, worldId, it.id);
          }}
        >
          <MapIcon sx={{ fontSize: su(15) }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{it.name}</span>
        </Link>
      ))}
      <Typography variant="body2" color="text.primary" sx={{ visibility: 'hidden', width: 0 }} aria-hidden>
        .
      </Typography>
    </Breadcrumbs>
  );
}

// ------------------------------------------------------------------------------ canvas host

export function EditorDetailHost({
  worldId,
  campaignId,
  scene,
  onNotice,
}: {
  worldId: string;
  campaignId: string | null;
  scene: () => EditorScene | undefined;
  onNotice: (msg: string, severity?: 'success' | 'info' | 'warning' | 'error') => void;
}) {
  const editor = useEditor();
  const state = useDetailUi(editor);
  const navigate = useNavigate();
  const [children, setChildren] = useState<AtlasProjectCard[]>([]);
  const atlas = editor.doc.mode === 'atlas';

  useEffect(() => {
    if (!atlas) return;
    let live = true;
    getAtlasChildren(editor.projectId)
      .then((rows) => live && setChildren(rows.filter((c) => c.parentRect)))
      .catch(() => live && setChildren([]));
    return () => {
      live = false;
    };
  }, [editor, atlas, state.childrenVersion]);

  const showing = state.cropping || !!state.rect || children.length > 0;
  useCameraVersion(editor, showing);

  // ---- the crop drag: window capture, so it beats the editor's own canvas listeners; wheel
  // zoom and right / space panning keep working.
  const drag = useRef<{ ax: number; ay: number } | null>(null);
  useEffect(() => {
    if (!state.cropping) return;
    const toWorld = (e: PointerEvent) => {
      const r = canvasEl()!.getBoundingClientRect();
      return editor.camera.screenToWorld({ x: e.clientX - r.left, y: e.clientY - r.top });
    };
    const down = (e: PointerEvent) => {
      // Over the canvas (whatever transparent overlay is on top of it), but not on chrome.
      const el = canvasEl();
      const t = e.target as Element | null;
      if (e.button !== 0 || !el || t?.closest?.('button, a, input, [role="dialog"], [role="menu"], .MuiPaper-root')) return;
      const r = el.getBoundingClientRect();
      if (e.clientX < r.left || e.clientY < r.top || e.clientX > r.right || e.clientY > r.bottom) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const p = toWorld(e);
      drag.current = { ax: p.x, ay: p.y };
      update(editor, { rect: rectFromDrag(p.x, p.y, p.x, p.y, editor.doc.canvas) });
    };
    const move = (e: PointerEvent) => {
      if (!drag.current) return;
      e.stopImmediatePropagation();
      const p = toWorld(e);
      update(editor, { rect: rectFromDrag(drag.current.ax, drag.current.ay, p.x, p.y, editor.doc.canvas) });
    };
    const up = (e: PointerEvent) => {
      if (!drag.current) return;
      e.stopImmediatePropagation();
      const p = toWorld(e);
      const rect = rectFromDrag(drag.current.ax, drag.current.ay, p.x, p.y, editor.doc.canvas);
      drag.current = null;
      update(editor, { rect, cropping: false, dialog: true });
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      drag.current = null;
      update(editor, { cropping: false, rect: null });
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('keydown', key, true);
    const el = canvasEl();
    const prevCursor = el?.style.cursor ?? '';
    if (el) el.style.cursor = 'crosshair';
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('keydown', key, true);
      if (el) el.style.cursor = prevCursor;
    };
  }, [editor, state.cropping]);

  const open = useCallback((id: string) => void openProject(editor, navigate, worldId, id), [editor, navigate, worldId]);

  if (!atlas) return null;
  const rect = state.rect;
  const sr = rect ? screenRect(editor, rect) : null;
  return (
    <>
      {/* Child map outlines: dashed, with a clickable name tag. */}
      <Box sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }} data-testid="detail-outlines">
        {children.map((c) => {
          const s = screenRect(editor, c.parentRect!);
          if (s.width < 6 || s.height < 6) return null;
          return (
            <Fragment key={c.id}>
              <Box
                data-testid="detail-outline"
                data-child-id={c.id}
                sx={{
                  position: 'absolute',
                  left: s.left,
                  top: s.top,
                  width: s.width,
                  height: s.height,
                  border: `${su(2)}px dashed rgba(255,255,255,0.95)`,
                  outline: `${su(1)}px solid rgba(20,16,10,0.55)`,
                  boxShadow: 'inset 0 0 0 1px rgba(20,16,10,0.35)',
                  borderRadius: `${su(2)}px`,
                }}
              />
              <Box
                component="button"
                type="button"
                data-testid="detail-outline-name"
                onClick={() => open(c.id)}
                title={`Open the detail map "${c.name}"`}
                sx={{
                  position: 'absolute',
                  left: s.left + su(4),
                  top: s.top + su(4),
                  maxWidth: Math.max(su(60), s.width - su(8)),
                  pointerEvents: 'auto',
                  display: 'flex',
                  alignItems: 'center',
                  gap: `${su(4)}px`,
                  px: `${su(8)}px`,
                  py: `${su(3)}px`,
                  border: 0,
                  borderRadius: `${su(12)}px`,
                  bgcolor: 'rgba(24,20,14,0.78)',
                  color: '#fff',
                  font: 'inherit',
                  fontSize: su(13),
                  fontWeight: 600,
                  cursor: 'pointer',
                  backdropFilter: 'blur(4px)',
                  boxShadow: '0 1px 4px rgba(0,0,0,0.35)',
                  transition: 'background-color 120ms',
                  '&:hover': { bgcolor: 'rgba(24,20,14,0.95)' },
                }}
              >
                <ZoomInMapIcon sx={{ fontSize: su(14) }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</span>
              </Box>
            </Fragment>
          );
        })}
      </Box>

      {/* The crop: dim outside, dashed frame, size readout. */}
      {(state.cropping || state.dialog) && (
        <Box sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }} data-testid="detail-crop-overlay">
          {sr && (
            <Box
              data-testid="detail-crop-rect"
              sx={{
                position: 'absolute',
                left: sr.left,
                top: sr.top,
                width: sr.width,
                height: sr.height,
                border: `${su(2)}px dashed #fff`,
                boxShadow: '0 0 0 9999px rgba(10,12,18,0.45), inset 0 0 0 1px rgba(0,0,0,0.5)',
              }}
            >
              {rect && (
                <Box sx={{ position: 'absolute', right: 0, bottom: '100%', mb: `${su(4)}px`, px: `${su(6)}px`, py: `${su(1)}px`, borderRadius: `${su(4)}px`, bgcolor: 'rgba(0,0,0,0.7)', color: '#fff', fontSize: su(12), whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                  {fmtPx(rect.width)} × {fmtPx(rect.height)} px
                </Box>
              )}
            </Box>
          )}
          {state.cropping && (
            <Paper
              elevation={6}
              sx={{ position: 'absolute', top: su(12), left: '50%', transform: 'translateX(-50%)', px: 2, py: 1, display: 'flex', alignItems: 'center', gap: 1.5, pointerEvents: 'auto', borderRadius: `${su(20)}px` }}
            >
              <CropFreeIcon fontSize="small" color="primary" />
              <Typography variant="body2">Drag a rectangle over the area to detail · Esc to cancel</Typography>
              <Button size="small" onClick={() => update(editor, { cropping: false, rect: null })}>
                Cancel
              </Button>
            </Paper>
          )}
        </Box>
      )}

      {state.dialog && rect && (
        <NewDetailDialog
          rect={rect}
          maxLatitude={editor.doc.canvas.projection === 'equirect' ? rectMaxLatitude(editor.doc.canvas, rect) : null}
          parentName={editor.name}
          onCancel={() => update(editor, { dialog: false, rect: null })}
          onRecrop={() => update(editor, { dialog: false, rect: null, cropping: true })}
          onCreate={async (name, resolution, onProgress) => {
            const sc = scene();
            if (!sc) throw new Error('The graphics are restarting - try again in a moment.');
            const res = await createDetailMap(editor, sc, { worldId, campaignId }, { rect, name, resolution }, onProgress);
            // The dialog stays to offer "Open"; the outline shows behind it at once.
            update(editor, { childrenVersion: ui(editor).childrenVersion + 1 });
            onNotice(`Detail map "${name}" created.`, 'success');
            return res.projectId;
          }}
          onOpen={open}
        />
      )}
    </>
  );
}

function NewDetailDialog({
  rect,
  maxLatitude,
  parentName,
  onCancel,
  onRecrop,
  onCreate,
  onOpen,
}: {
  rect: Rect;
  /** Plan/10 GLB3: on a globe map, the crop's highest |latitude| (degrees); null on flat maps. */
  maxLatitude: number | null;
  parentName: string;
  onCancel: () => void;
  onRecrop: () => void;
  onCreate: (name: string, res: DetailResolution, onProgress: (p: DetailProgress) => void) => Promise<string>;
  onOpen: (id: string) => void;
}) {
  const [name, setName] = useState(`${parentName} detail`);
  const [res, setRes] = useState<DetailResolution>('8k');
  const [progress, setProgress] = useState<DetailProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const sizes = useMemo(() => Object.fromEntries(DETAIL_RESOLUTIONS.map((r) => [r.id, childCanvasSize(rect, r.id)])) as Record<DetailResolution, { width: number; height: number }>, [rect]);
  const size = sizes[res];
  const zoom = size.width / rect.width;
  const busy = !!progress && !created && !error;
  const create = async () => {
    setError(null);
    setProgress({ phase: 'terrain', progress: 0, message: 'Starting…' });
    try {
      setCreated(await onCreate(name.trim() || `${parentName} detail`, res, setProgress));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setProgress(null);
    }
  };
  return (
    <Dialog open onClose={busy ? undefined : onCancel} maxWidth="xs" fullWidth data-testid="detail-dialog">
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <ZoomInMapIcon color="primary" />
        New detail map
      </DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: '8px !important' }}>
        <Typography variant="body2" color="text.secondary">
          A new map of the selected {fmtPx(rect.width)} × {fmtPx(rect.height)} px area of <b>{parentName}</b>. Land, water, paint, paths and territories come along; stamps and labels show as a
          trace of the parent to draw over.
        </Typography>
        {maxLatitude !== null && maxLatitude > DETAIL_LATITUDE_WARN && (
          <Alert severity="warning" data-testid="detail-polar-warning">
            This crop reaches latitude {Math.round(maxLatitude)}°. Detail maps are flat, and near the poles a globe map is stretched sideways, so it will look wider than it is.
          </Alert>
        )}
        <TextField label="Name" size="small" value={name} onChange={(e) => setName(e.target.value)} autoFocus disabled={busy || !!created} slotProps={{ htmlInput: { 'data-testid': 'detail-name' } }} />
        <Box>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
            Resolution
          </Typography>
          <ToggleButtonGroup exclusive fullWidth size="small" value={res} onChange={(_, v: DetailResolution | null) => v && setRes(v)} disabled={busy || !!created}>
            {DETAIL_RESOLUTIONS.map((r) => (
              <ToggleButton key={r.id} value={r.id} data-testid={`detail-res-${r.id}`} sx={{ flexDirection: 'column', py: 0.75, lineHeight: 1.2, textTransform: 'none' }}>
                <span style={{ fontWeight: 600 }}>{r.id === '8k' ? '8K' : r.id}</span>
                <span style={{ fontSize: su(11), opacity: 0.75, fontVariantNumeric: 'tabular-nums' }}>
                  {fmtPx(sizes[r.id].width)}×{fmtPx(sizes[r.id].height)}
                </span>
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.75 }}>
            {zoom >= 1 ? `${zoom.toFixed(zoom >= 10 ? 0 : 1)}× the parent's detail` : 'Smaller than the parent (the crop is very large)'} · {size.width * size.height > 100e6 ? 'large map, slower to edit' : 'comfortable to edit'}
          </Typography>
        </Box>
        {progress && !created && (
          <Box>
            <LinearProgress variant="determinate" value={Math.round(progress.progress * 100)} sx={{ height: su(6), borderRadius: su(3) }} />
            <Typography variant="caption" color="text.secondary" data-testid="detail-progress">
              {progress.message}
            </Typography>
          </Box>
        )}
        {created && (
          <Alert severity="success" data-testid="detail-created" data-project-id={created}>
            Created. Open it now, or keep working here - its outline shows on this map.
          </Alert>
        )}
        {error && <Alert severity="error">{error}</Alert>}
      </DialogContent>
      <DialogActions>
        {created ? (
          <>
            <Button onClick={onCancel}>Stay here</Button>
            <Button variant="contained" onClick={() => onOpen(created)} data-testid="detail-open">
              Open detail map
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onRecrop} disabled={busy}>
              Re-select
            </Button>
            <Box sx={{ flex: 1 }} />
            <Button onClick={onCancel} disabled={busy}>
              Cancel
            </Button>
            <Button variant="contained" onClick={() => void create()} disabled={busy} data-testid="detail-create">
              Create
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
