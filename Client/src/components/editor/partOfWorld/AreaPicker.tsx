/** "Make a map of an area" (Plan 12 S5, "Part of my world", preview 3 of
 * Plan/mockups/12-ui-previews.html). Replaces Phase 8's crop drag + "New detail map" dialog.
 *
 *   - The glass bar at the top: "<map> · World · Make a map of an area · Cancel Esc" and the hint.
 *   - The box over the canvas: screen-space SVG through the flat camera (the picker steps a
 *     showing globe back to Flat - detailMapActions.startDetailCrop). On a globe it is the child
 *     frame's TRUE outline (areaPicker.boxOutline), so it widens towards the poles in px, never in
 *     km. Drag inside = move, a corner = resize (Shift keeps the shape), drag on empty map = a new
 *     box, a click = centre the box there. Too small to see (a city on a world map) = a magnifier
 *     ring around it, which is grabbable like the box.
 *   - F20: the chosen real place's outline centred in the box, same scale, with its caption.
 *   - The card (AreaPickerCard): kind chips, facts, fit bars, mode, compare, name, create.
 *
 * The box lives in the per-editor detail UI state (detailMapActions.ts), never in the document.
 * Pointer input is taken on the window in the CAPTURE phase so it beats the editor's own canvas
 * listeners; the wheel and middle / right-button panning still reach the editor. The camera is
 * followed by a rAF poll of camera.version while the picker is open. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import ZoomInMapIcon from '@mui/icons-material/ZoomInMap';
import type { Editor } from '../../../editor/core/Editor';
import {
  MAGNIFY_BELOW_PX,
  boxCorners,
  boxFacts,
  boxForRung,
  boxOutline,
  drawBox,
  formatBoxSize,
  moveBox,
  placeOutline,
  pointInPolygon,
  resizeBox,
  svgPoints,
  type AreaBox,
  type PickerSpace,
} from '../../../editor/core/atlas/areaPicker';
import { childCanvasSize } from '../../../editor/core/atlas/detailRect';
import type { Pt } from '../../../editor/core/atlas/geoFrame';
import { placeKm } from '../../../editor/core/atlas/realPlaces';
import { LADDER, bestRung, rung as rungById } from '../../../editor/core/atlas/scaleLadder';
import type { CreateDetailInput, DetailProgress } from '../../../editor/io/detailMapIo';
import { su } from '../../../theme/uiScale';
import { cancelDetailPicker, detailUi, updateDetailUi, type DetailUi } from '../detailMapActions';
import { AreaPickerCard } from './AreaPickerCard';
import { PICKER_CHROME_ATTR, canvasEl, comparedPlace, glassSx, spx } from './pickerStyles';

type Drag =
  | { kind: 'move'; last: Pt; start: AreaBox }
  | { kind: 'corner'; corner: 0 | 1 | 2 | 3; start: AreaBox }
  | { kind: 'pending'; anchor: Pt; screen: Pt; start: AreaBox | null }
  | { kind: 'draw'; anchor: Pt; start: AreaBox | null };

const CORNER_CURSOR = ['nwse-resize', 'nesw-resize', 'nwse-resize', 'nesw-resize'] as const;

export function AreaPicker({
  editor,
  space,
  state,
  onCreate,
  onOpen,
}: {
  editor: Editor;
  space: PickerSpace;
  state: DetailUi;
  onCreate: (input: CreateDetailInput, onProgress: (p: DetailProgress) => void) => Promise<string>;
  onOpen: (id: string) => void;
}) {
  const theme = useTheme();
  const [locked, setLocked] = useState(false);
  const box = state.box;

  // ---- screen geometry (re-derived on every render; the host re-renders on camera moves)
  const toScreen = useCallback((p: Pt): Pt => editor.camera.worldToScreen(p), [editor]);
  const outline = box ? boxOutline(space, box, 16) : null;
  const screenOutline = outline ? outline.map(toScreen) : null;
  const screenCorners = box ? boxCorners(space, box).map(toScreen) : null;
  const bbox = screenOutline ? bboxOf(screenOutline) : null;
  const magnify = !!bbox && Math.max(bbox.width, bbox.height) < MAGNIFY_BELOW_PX;
  const ringR = su(44);
  const centreS = box ? toScreen({ x: box.cx, y: box.cy }) : null;

  // ---- facts for the size chip and the comparison
  const facts = useMemo(() => {
    if (!box) return null;
    if (space.globe) return boxFacts(space, box, state.kind);
    const r0 = boxFacts(space, box, state.kind).rect;
    return boxFacts(space, box, state.kind, childCanvasSize(r0, state.resolution));
  }, [box, space, state.kind, state.resolution]);
  const placeId = comparedPlace(state.place, facts?.longKm ?? null);
  const place = placeId ? placeKm(placeId) : null;
  const placeRings = box && place ? placeOutline(space, box, place) : null;

  // ---- pointer input
  const drag = useRef<Drag | null>(null);
  const geo = useRef({ screenOutline, screenCorners, magnify, centreS, ringR });
  geo.current = { screenOutline, screenCorners, magnify, centreS, ringR };

  useEffect(() => {
    const el = canvasEl();
    if (!el) return;
    const local = (e: PointerEvent): Pt => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const toImage = (s: Pt) => editor.camera.screenToWorld(s);
    /** What a press at screen point `s` would grab. */
    const hit = (s: Pt): { kind: 'corner'; corner: 0 | 1 | 2 | 3 } | { kind: 'move' } | null => {
      const g = geo.current;
      if (!g.screenOutline) return null;
      if (g.magnify && g.centreS) return Math.hypot(s.x - g.centreS.x, s.y - g.centreS.y) <= g.ringR ? { kind: 'move' } : null;
      const tol = Math.max(8, su(12));
      const cs = g.screenCorners ?? [];
      for (let i = 0; i < cs.length; i++) if (Math.hypot(s.x - cs[i].x, s.y - cs[i].y) <= tol) return { kind: 'corner', corner: i as 0 | 1 | 2 | 3 };
      return pointInPolygon(s, g.screenOutline) ? { kind: 'move' } : null;
    };
    // Not `.MuiPopover-root`: the Map menu's backdrop is still fading out when the first drag
    // starts, and a press on it must reach the map.
    const onChrome = (t: EventTarget | null) => !!(t as Element | null)?.closest?.(`[${PICKER_CHROME_ATTR}], button, a, input, [role="dialog"], [role="menu"], .MuiPaper-root`);
    const inside = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return e.clientX >= r.left && e.clientY >= r.top && e.clientX <= r.right && e.clientY <= r.bottom;
    };

    const down = (e: PointerEvent) => {
      if (e.button !== 0 || locked || !inside(e) || onChrome(e.target)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const s = local(e);
      const cur = detailUi(editor).box;
      const h = hit(s);
      if (cur && h?.kind === 'corner') drag.current = { kind: 'corner', corner: h.corner, start: cur };
      else if (cur && h?.kind === 'move') drag.current = { kind: 'move', last: toImage(s), start: cur };
      else drag.current = { kind: 'pending', anchor: toImage(s), screen: s, start: cur };
    };
    const move = (e: PointerEvent) => {
      const d = drag.current;
      const s = local(e);
      if (!d) {
        // Hover: the cursor says what a press would do.
        if (!inside(e) || onChrome(e.target)) return;
        const h = locked ? null : hit(s);
        el.style.cursor = !h ? 'crosshair' : h.kind === 'move' ? 'move' : CORNER_CURSOR[h.corner];
        return;
      }
      e.stopImmediatePropagation();
      const p = toImage(s);
      const cur = detailUi(editor).box;
      if (d.kind === 'move' && cur) {
        updateDetailUi(editor, { box: moveBox(space, cur, p.x - d.last.x, p.y - d.last.y) });
        d.last = p;
      } else if (d.kind === 'corner') {
        updateDetailUi(editor, { box: resizeBox(space, d.start, d.corner, p, e.shiftKey) });
      } else if (d.kind === 'pending') {
        if (Math.hypot(s.x - d.screen.x, s.y - d.screen.y) < 4) return;
        drag.current = { kind: 'draw', anchor: d.anchor, start: d.start };
        updateDetailUi(editor, { box: drawBox(space, d.anchor, p, e.shiftKey && d.start ? d.start.w / d.start.h : null) });
      } else if (d.kind === 'draw') {
        updateDetailUi(editor, { box: drawBox(space, d.anchor, p, e.shiftKey && d.start ? d.start.w / d.start.h : null) });
      }
    };
    const up = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      e.stopImmediatePropagation();
      drag.current = null;
      if (d.kind !== 'pending') return;
      // A click: centre the box there (a city / town on a world map is placed this way), or put
      // the picked kind's box down when there is none yet.
      const st = detailUi(editor);
      const r = st.kind ? rungById(st.kind) : null;
      if (st.box) updateDetailUi(editor, { box: moveBox(space, st.box, d.anchor.x - st.box.cx, d.anchor.y - st.box.cy) });
      else updateDetailUi(editor, { box: boxForRung(space, r ?? LADDER.find((x) => x.id === 'kingdom')!, d.anchor, null) });
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if ((e.target as Element | null)?.closest?.('[role="menu"], [role="listbox"]')) return; // a menu closes itself
      e.stopImmediatePropagation();
      e.preventDefault();
      const d = drag.current;
      if (d) {
        drag.current = null;
        updateDetailUi(editor, { box: d.start });
        return;
      }
      if (!locked) cancelDetailPicker(editor);
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('keydown', key, true);
    const prevCursor = el.style.cursor;
    el.style.cursor = 'crosshair';
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('keydown', key, true);
      el.style.cursor = prevCursor;
    };
  }, [editor, space, locked]);

  const parentKind = space.globe ? 'World' : editor.doc.parent?.kind ? rungById(editor.doc.parent.kind).label : space.kmPerPx ? bestRung(Math.max(space.canvas.width, space.canvas.height) * space.kmPerPx).label : 'Map';
  const boxStroke = theme.palette.warning.main;
  const halo = 'rgba(15,12,8,0.6)'; // a dark halo under every stroke: legible on any map art

  return (
    <>
      {/* The map layer: dim outside the box, the box, its handles, the comparison, the magnifier. */}
      <Box sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden', zIndex: 12 }} data-testid="detail-crop-overlay">
        <svg width="100%" height="100%" style={{ position: 'absolute', inset: 0, overflow: 'visible' }} aria-hidden>
          {screenOutline && (
            <path
              d={`M-99999,-99999H99999V99999H-99999Z M${screenOutline.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('L')}Z`}
              fillRule="evenodd"
              fill="rgba(10,12,18,0.4)"
            />
          )}
          {placeRings && (
            <g data-testid="detail-compare-outline">
              {placeRings.map((ring, i) => (
                <polygon key={i} points={svgPoints(ring, toScreen)} fill={theme.palette.primary.main} fillOpacity={0.16} stroke={theme.palette.primary.light} strokeWidth={1.5} strokeDasharray="5 4" strokeLinejoin="round" />
              ))}
            </g>
          )}
          {screenOutline && !magnify && (
            <>
              <polygon points={svgPoints(outline!, toScreen)} fill="none" stroke={halo} strokeWidth={4} strokeLinejoin="round" />
              <polygon points={svgPoints(outline!, toScreen)} fill="none" stroke={boxStroke} strokeWidth={2} strokeLinejoin="round" />
              {screenCorners!.map((c, i) => (
                <rect key={i} x={c.x - su(6)} y={c.y - su(6)} width={su(12)} height={su(12)} rx={su(2)} fill="#fff" stroke={halo} strokeWidth={1.5} />
              ))}
            </>
          )}
          {magnify && centreS && bbox && (
            <g data-testid="detail-magnifier">
              <circle cx={centreS.x} cy={centreS.y} r={ringR} fill="rgba(10,12,18,0.25)" stroke={halo} strokeWidth={4} />
              <circle cx={centreS.x} cy={centreS.y} r={ringR} fill="none" stroke={boxStroke} strokeWidth={2} />
              {/* The box itself, magnified about its centre so its shape stays readable. */}
              <g transform={`translate(${centreS.x} ${centreS.y}) scale(${magnifyScale(bbox, ringR)}) translate(${-centreS.x} ${-centreS.y})`}>
                <polygon points={svgPoints(outline!, toScreen)} fill="rgba(255,255,255,0.18)" stroke={boxStroke} strokeWidth={2} vectorEffect="non-scaling-stroke" />
              </g>
              <circle cx={centreS.x} cy={centreS.y} r={2.5} fill={boxStroke} />
            </g>
          )}
        </svg>

        {/* The box's bounds as a DOM node: the size chip sits on it (and e2e finds it). */}
        {bbox && facts && (
          <Box
            data-testid="detail-crop-rect"
            sx={{ position: 'absolute', left: magnify && centreS ? centreS.x - ringR : bbox.left, top: magnify && centreS ? centreS.y - ringR : bbox.top, width: magnify ? ringR * 2 : bbox.width, height: magnify ? ringR * 2 : bbox.height }}
          >
            <Box
              sx={{
                ...glassSx,
                position: 'absolute',
                left: 0,
                bottom: '100%',
                mb: spx(6),
                px: spx(8),
                py: spx(2),
                borderRadius: `${su(6)}px`,
                fontSize: su(12),
                fontWeight: 600,
                whiteSpace: 'nowrap',
                fontVariantNumeric: 'tabular-nums',
                color: 'text.primary',
              }}
            >
              {formatBoxSize(facts)}
            </Box>
          </Box>
        )}

        {placeRings && place && box && (
          <PlaceCaption rings={placeRings} toScreen={toScreen} name={place.name} />
        )}
      </Box>

      {/* The glass bar, top centre. */}
      <Box
        {...{ [PICKER_CHROME_ATTR]: '' }}
        data-testid="detail-picker-bar"
        sx={{
          ...glassSx,
          position: 'absolute',
          top: spx(10),
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 16,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: spx(2),
          px: spx(12),
          py: spx(6),
          maxWidth: 'calc(100% - 24px)',
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: spx(10), whiteSpace: 'nowrap' }}>
          <Typography sx={{ fontSize: su(14), fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: su(260) }}>{editor.name}</Typography>
          <Typography sx={{ fontSize: su(12), color: 'text.secondary' }}>{parentKind}</Typography>
          <Box
            sx={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: spx(5),
              height: su(26),
              px: spx(10),
              borderRadius: `${su(13)}px`,
              border: 1,
              borderColor: 'primary.main',
              color: 'primary.main',
              bgcolor: 'action.selected',
              fontSize: su(12),
              fontWeight: 600,
            }}
          >
            <ZoomInMapIcon sx={{ fontSize: su(14) }} />
            Make a map of an area
          </Box>
          <Button size="small" color="inherit" onClick={() => !locked && cancelDetailPicker(editor)} disabled={locked} data-testid="detail-cancel-bar" sx={{ textTransform: 'none', fontSize: su(12), gap: spx(6), minWidth: 0 }}>
            Cancel
            <Box component="kbd" sx={{ px: spx(5), borderRadius: `${su(4)}px`, border: 1, borderColor: 'divider', fontFamily: 'inherit', fontSize: su(10.5), lineHeight: 1.5, color: 'text.secondary' }}>
              Esc
            </Box>
          </Button>
        </Box>
        <Typography sx={{ fontSize: su(11.5), color: 'text.secondary' }}>
          {box ? 'Drag the box or its corners. Hold Shift to keep its shape.' : "Say what you're making, or drag a box on the map."}
        </Typography>
      </Box>

      <AreaPickerCard editor={editor} space={space} state={state} facts={facts} placeId={placeId} parentKind={parentKind} onLocked={setLocked} onCreate={onCreate} onOpen={onOpen} />
    </>
  );
}

function bboxOf(pts: readonly Pt[]): { left: number; top: number; width: number; height: number } {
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
  return { left: x0, top: y0, width: x1 - x0, height: y1 - y0 };
}

/** The magnifier's zoom: the box's long side fills ~60% of the ring's diameter. */
function magnifyScale(b: { width: number; height: number }, r: number): number {
  return (r * 1.2) / Math.max(0.5, b.width, b.height);
}

/** "France, same scale" under the comparison outline (the size chip has the box's top edge). */
function PlaceCaption({ rings, toScreen, name }: { rings: Pt[][]; toScreen: (p: Pt) => Pt; name: string }) {
  const b = bboxOf(rings.flat().map(toScreen));
  return (
    <Box
      data-testid="detail-compare-caption"
      sx={{
        position: 'absolute',
        left: b.left + b.width / 2,
        top: b.top + b.height,
        transform: 'translate(-50%, 25%)',
        px: spx(6),
        py: spx(1),
        borderRadius: `${su(4)}px`,
        bgcolor: 'editor.glass',
        border: 1,
        borderColor: 'editor.glassBorder',
        color: 'primary.main',
        fontSize: su(11),
        fontWeight: 600,
        whiteSpace: 'nowrap',
      }}
    >
      {name}, same scale
    </Box>
  );
}
