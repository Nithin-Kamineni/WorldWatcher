/** Nested maps in the editor (Phase 8 detail maps, Plan 12 S5 "Part of my world"). The chrome for
 * editor/io/detailMapIo.ts:
 *
 * - `useDetailMapActions` (detailMapActions.ts): what the Map menu's "Detail maps" section runs -
 *   "Detail map from selection…" (opens the area picker), "Re-pull terrain from parent", "Open
 *   parent map".
 * - `EditorBreadcrumb` (top bar, next to the title): world -> region -> city from
 *   GET /atlas/projects/{id}/breadcrumb, each ancestor a link to its editor.
 * - `EditorDetailHost` (over the canvas): the area picker (partOfWorld/AreaPicker.tsx - it
 *   replaced the crop drag + "New detail map" dialog in S5) and the dashed outline + name of each
 *   child map (click -> open it): a globe child's TRUE outline from its frame
 *   (`parent_frame` on GET /atlas/projects/{id}/children), else its rect. DOM, so never in an
 *   export; it follows the camera on animation frames only while something is shown.
 *
 * Per-editor UI state lives in a WeakMap with listeners (useSyncExternalStore). */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import Breadcrumbs from '@mui/material/Breadcrumbs';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import NavigateNextIcon from '@mui/icons-material/NavigateNext';
import ZoomInMapIcon from '@mui/icons-material/ZoomInMap';
import MapIcon from '@mui/icons-material/MapOutlined';
import { getAtlasBreadcrumb, getAtlasChildren } from '../../api/resources/atlas';
import type { Editor } from '../../editor/core/Editor';
import type { EditorScene } from '../../editor/render/EditorScene';
import { pickerSpace } from '../../editor/core/atlas/areaPicker';
import { frameOutline } from '../../editor/core/atlas/geoFrame';
import { globeShown, onGlobeChange } from '../../editor/core/globe/globeState';
import { createDetailMap, type CreateDetailInput, type DetailProgress } from '../../editor/io/detailMapIo';
import { editorPath } from '../../routes/paths';
import type { AtlasProjectCard, BreadcrumbItem } from '../../types/atlas';
import { su } from '../../theme/uiScale';
import { cancelDetailPicker, detailUi, updateDetailUi, useDetailUi, openProject } from './detailMapActions';
import { useEditor } from './EditorContext';
import { AreaPicker } from './partOfWorld/AreaPicker';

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

// ------------------------------------------------------------------------------ top bar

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
  const canvas = editor.doc.canvas;
  const space = useMemo(() => pickerSpace(canvas), [canvas]);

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

  // The picker draws through the flat camera only: a globe shown while it is open closes it.
  useEffect(() => {
    if (!state.picking) return;
    return onGlobeChange(editor, () => {
      if (globeShown(editor)) cancelDetailPicker(editor);
    });
  }, [editor, state.picking]);

  const showing = state.picking || children.length > 0;
  useCameraVersion(editor, showing);

  const open = useCallback((id: string) => void openProject(editor, navigate, worldId, id), [editor, navigate, worldId]);
  const onCreate = useCallback(
    async (input: CreateDetailInput, onProgress: (p: DetailProgress) => void) => {
      const sc = scene();
      if (!sc) throw new Error('The graphics are restarting - try again in a moment.');
      const res = await createDetailMap(editor, sc, { worldId, campaignId }, input, onProgress);
      // The card stays to offer "Open"; the outline shows behind it at once.
      updateDetailUi(editor, { childrenVersion: detailUi(editor).childrenVersion + 1 });
      onNotice(`Map "${input.name}" created.`, 'success');
      return res.projectId;
    },
    [editor, scene, worldId, campaignId, onNotice],
  );

  if (!atlas) return null;
  // The outlines hide under a globe (they are flat-camera DOM).
  const flat = !globeShown(editor);
  return (
    <>
      {/* Child map outlines: the true frame outline for a globe child (Plan 12 S5), else the rect;
          dashed, with a clickable name tag. */}
      {flat && (
        <Box sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }} data-testid="detail-outlines">
          {children.map((c) => (
            <ChildOutline key={c.id} editor={editor} child={c} onOpen={open} />
          ))}
        </Box>
      )}
      {state.picking && flat && <AreaPicker editor={editor} space={space} state={state} onCreate={onCreate} onOpen={open} />}
    </>
  );
}

function ChildOutline({ editor, child, onOpen }: { editor: Editor; child: AtlasProjectCard; onOpen: (id: string) => void }) {
  const r = child.parentRect!;
  const poly = child.parentFrame
    ? frameOutline(child.parentFrame, 12)
    : [
        { x: r.x, y: r.y },
        { x: r.x + r.width, y: r.y },
        { x: r.x + r.width, y: r.y + r.height },
        { x: r.x, y: r.y + r.height },
      ];
  const pts = poly.map((p) => editor.camera.worldToScreen(p));
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 6 || h < 6) return null;
  const local = pts.map((p) => `${(p.x - x0).toFixed(1)},${(p.y - y0).toFixed(1)}`).join(' ');
  const s2 = su(2);
  return (
    <>
      <Box data-testid="detail-outline" data-child-id={child.id} data-framed={child.parentFrame ? 'true' : 'false'} sx={{ position: 'absolute', left: x0, top: y0, width: w, height: h }}>
        <svg width={w} height={h} style={{ position: 'absolute', inset: 0, overflow: 'visible' }} aria-hidden>
          <polygon points={local} fill="none" stroke="rgba(20,16,10,0.55)" strokeWidth={s2 + 2} strokeLinejoin="round" />
          <polygon points={local} fill="none" stroke="rgba(255,255,255,0.95)" strokeWidth={s2} strokeDasharray={`${su(8)} ${su(5)}`} strokeLinejoin="round" />
        </svg>
      </Box>
      <Box
        component="button"
        type="button"
        data-testid="detail-outline-name"
        onClick={() => onOpen(child.id)}
        title={`Open the map "${child.name}"`}
        sx={{
          position: 'absolute',
          left: x0 + su(4),
          top: y0 + su(4),
          maxWidth: Math.max(su(60), w - su(8)),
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
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{child.name}</span>
      </Box>
    </>
  );
}
