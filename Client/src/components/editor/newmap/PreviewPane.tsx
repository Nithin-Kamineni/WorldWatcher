/** The New map screen's right column (Plan 12 S1): the live preview of an atlas kind - Land /
 * Height / Biomes / Climate / Kingdoms, flat or (World) on a globe you can turn - with its stats,
 * or a schematic of a battle map's grid and starting layout. Redraws at most once per animation
 * frame while a slider drags (the preview is ~20-60 ms on the main thread, editor/core/newmap). */
import { useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { BIOMES, PREVIEW_VIEWS, REALM_COLOURS, TEMP_STOPS, globeProject, previewBase, previewStats, renderPreview, type PreviewBase, type PreviewInput, type PreviewView } from '../../../editor/core/newmap/preview';
import { areaComparison, areaText, type SizeUnit } from '../../../editor/core/newmap/mapKinds';
import { layoutCommands } from '../../../editor/core/newmap/newMapPlan';
import type { NewMapSettings } from '../../../editor/core/newmap/mapKinds';
import { su } from '../../../theme/uiScale';
import { groundFlat } from './groundColours';

/** Globe texture size cap (device px): the projection is per pixel, ~15 ms at 640². */
const GLOBE_MAX_PX = 640;

/** The largest size of the given aspect (w / h) that fits the element's content box. */
function useFit(aspect: number): [React.RefObject<HTMLDivElement | null>, { width: number; height: number }] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setBox({ width: e.contentRect.width, height: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const a = aspect > 0 ? aspect : 1;
  const width = Math.max(0, Math.min(box.width, box.height * a));
  return [ref, { width: Math.floor(width), height: Math.floor(width / a) }];
}

function Stat({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <Box>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', lineHeight: 1.2 }}>
        {label}
      </Typography>
      <Typography variant="subtitle2" data-testid={testId} sx={{ fontVariantNumeric: 'tabular-nums' }}>
        {value}
      </Typography>
    </Box>
  );
}

function Legend({ view, realms }: { view: PreviewView; realms: number }) {
  const swatch = (c: string) => (
    <Box
      component="span"
      sx={{
        width: su(10),
        height: su(10),
        borderRadius: '2px',
        bgcolor: c,
        display: 'inline-block',
        mr: 0.5,
        flexShrink: 0,
        border: '1px solid rgba(0,0,0,0.15)',
      }}
    />
  );
  if (view === 'biomes')
    return (
      <Stack direction="row" sx={{ flexWrap: 'wrap', columnGap: 1.5, rowGap: 0.25 }}>
        {BIOMES.map((b) => (
          <Typography key={b.id} variant="caption" color="text.secondary" sx={{ display: 'inline-flex', alignItems: 'center' }}>
            {swatch(b.colour)}
            {b.name}
          </Typography>
        ))}
      </Stack>
    );
  if (view === 'climate' || view === 'height') {
    const grad = view === 'climate' ? `linear-gradient(90deg, ${TEMP_STOPS.map(([, c]) => c).join(', ')})` : 'linear-gradient(90deg, #1d4a6b, #8fc1d4 30%, #5f9e5a 31%, #d9c98a 60%, #a8845c 80%, #f4f4f2)';
    return (
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <Typography variant="caption" color="text.secondary">
          {view === 'climate' ? '−30 °C' : 'Deep sea'}
        </Typography>
        <Box
          sx={{
            flex: 1,
            maxWidth: su(260),
            height: su(8),
            borderRadius: 1,
            background: grad,
          }}
        />
        <Typography variant="caption" color="text.secondary">
          {view === 'climate' ? '30 °C' : 'Peaks'}
        </Typography>
      </Stack>
    );
  }
  if (view === 'kingdoms')
    return (
      <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5 }}>
        {REALM_COLOURS.slice(0, realms).map((c) => (
          <Box key={c}>{swatch(c)}</Box>
        ))}
        <Typography variant="caption" color="text.secondary" sx={{ ml: 0.5 }}>
          {realms} realms, seeded
        </Typography>
      </Stack>
    );
  return null;
}

/** Atlas preview. `input` must be memoised by the caller (a new object = a new preview). */
export function AtlasPreview({ input, globeAvailable, unit, caption, blank = false }: { input: PreviewInput; globeAvailable: boolean; unit: SizeUnit; caption: string; blank?: boolean }) {
  const [viewPicked, setView] = useState<PreviewView>('land');
  // A blank sheet has nothing but sea to show.
  const view: PreviewView = blank ? 'land' : viewPicked;
  const [globe, setGlobe] = useState(globeAvailable);
  const [base, setBase] = useState<PreviewBase | null>(null);
  const [rot, setRot] = useState({ lon: 0.08, tilt: 18 });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawn = useRef(0);
  const showGlobe = globe && globeAvailable;
  const [stageRef, fitBox] = useFit(showGlobe ? 1 : base ? base.w / base.h : input.gridW / input.gridH);
  // The globe floats in the stage with room round it; a flat map fills it.
  const fit = showGlobe
    ? {
        width: Math.floor(fitBox.width * 0.9),
        height: Math.floor(fitBox.height * 0.9),
      }
    : fitBox;
  const globePx = Math.max(64, Math.min(GLOBE_MAX_PX, Math.round(fit.width * (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1))));

  // One preview per animation frame, however fast the sliders move.
  useEffect(() => {
    const id = requestAnimationFrame(() => setBase(previewBase(input)));
    return () => cancelAnimationFrame(id);
  }, [input]);

  const rgba = useMemo(() => (base ? renderPreview(base, view) : null), [base, view]);
  const stats = useMemo(() => (base ? previewStats(base) : null), [base]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !base || !rgba) return;
    const id = requestAnimationFrame(() => {
      const ctx = c.getContext('2d');
      if (!ctx) return;
      let img: ImageData;
      if (showGlobe) {
        c.width = globePx;
        c.height = globePx;
        img = new ImageData(globeProject(rgba, base.w, base.h, globePx, rot) as Uint8ClampedArray<ArrayBuffer>, globePx, globePx);
      } else {
        c.width = base.w;
        c.height = base.h;
        img = new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, base.w, base.h);
      }
      ctx.putImageData(img, 0, 0);
      drawn.current += 1;
      c.dataset.drawn = String(drawn.current);
    });
    return () => cancelAnimationFrame(id);
  }, [base, rgba, showGlobe, rot, globePx]);

  // Drag to turn the globe.
  const drag = useRef<{
    x: number;
    y: number;
    lon: number;
    tilt: number;
  } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (!showGlobe) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, ...rot };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const size = canvasRef.current?.getBoundingClientRect().width || 400;
    setRot({
      lon: d.lon - (e.clientX - d.x) / (size * 2),
      tilt: Math.max(-80, Math.min(80, d.tilt + ((e.clientY - d.y) / size) * 120)),
    });
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  const landPct = stats ? Math.round(stats.landPct) : null;
  return (
    <Stack sx={{ height: '100%', minHeight: 0 }}>
      <Stack direction="row" sx={{ alignItems: 'center', px: 2, pt: 1, gap: 1, minHeight: su(48) }}>
        {blank ? (
          <Typography variant="subtitle2" color="text.secondary" sx={{ flex: 1 }}>
            Blank sheet
          </Typography>
        ) : (
          <Tabs
            value={view}
            onChange={(_, v: PreviewView) => setView(v)}
            sx={{
              minHeight: 0,
              flex: 1,
              '& .MuiTab-root': {
                minHeight: su(40),
                textTransform: 'none',
                minWidth: 0,
                px: 1.5,
              },
            }}
          >
            {PREVIEW_VIEWS.map((v) => (
              <Tab key={v.id} value={v.id} label={v.label} data-testid={`new-map-preview-tab-${v.id}`} />
            ))}
          </Tabs>
        )}
        {globeAvailable && (
          <ToggleButtonGroup size="small" exclusive value={showGlobe ? 'globe' : 'flat'} onChange={(_, v: string | null) => v && setGlobe(v === 'globe')} aria-label="Preview shape">
            <ToggleButton value="globe" data-testid="new-map-preview-globe" sx={{ textTransform: 'none', py: 0.25 }}>
              Globe
            </ToggleButton>
            <ToggleButton value="flat" data-testid="new-map-preview-flat" sx={{ textTransform: 'none', py: 0.25 }}>
              Flat
            </ToggleButton>
          </ToggleButtonGroup>
        )}
      </Stack>
      <Box
        ref={stageRef}
        sx={(t) => ({
          flex: 1,
          minHeight: 0,
          m: 2,
          mt: 1,
          borderRadius: 2,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          background: `radial-gradient(ellipse at center, ${t.palette.atlas.deskGlow} 0%, ${t.palette.atlas.desk} 75%)`,
          p: 2,
        })}
      >
        <canvas
          ref={canvasRef}
          data-testid="new-map-preview"
          data-view={view}
          data-shape={showGlobe ? 'globe' : 'flat'}
          data-land-pct={landPct ?? ''}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          style={{
            display: 'block',
            width: fit.width,
            height: fit.height,
            borderRadius: showGlobe ? '50%' : 6,
            boxShadow: showGlobe ? '0 10px 40px rgba(0,0,0,0.35)' : '0 4px 18px rgba(0,0,0,0.25)',
            cursor: showGlobe ? 'grab' : 'default',
            touchAction: 'none',
          }}
        />
      </Box>
      <Stack spacing={1} sx={{ px: 2, pb: 1.5 }}>
        {!blank && (
          <Stack direction="row" spacing={4} sx={{ alignItems: 'flex-end' }} data-testid="new-map-stats">
            <Stat label="Land" value={landPct == null ? '–' : `${landPct}%`} testId="new-map-stat-land" />
            <Stat label="Continents" value={stats ? String(stats.continents) : '–'} testId="new-map-stat-continents" />
            {stats?.largestKm2 != null && stats.largestKm2 > 0 && <Stat label="Largest" value={`${areaText(stats.largestKm2, unit)} (${areaComparison(stats.largestKm2)})`} testId="new-map-stat-largest" />}
          </Stack>
        )}
        {!blank && <Legend view={view} realms={input.realms} />}
        <Typography variant="caption" color="text.secondary">
          {caption}
        </Typography>
      </Stack>
    </Stack>
  );
}

/** A battle map's grid and its starting layout, drawn as a schematic (floors, walls, doors, lights). */
export function BattleSchematic({ settings }: { settings: NewMapSettings }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const cmds = useMemo(() => layoutCommands(settings), [settings]);
  const { squaresX, squaresY, pxPerSquare, ground } = settings;
  const [stageRef, fit] = useFit(squaresX / squaresY);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const cell = Math.max(6, Math.min(24, Math.floor(720 / Math.max(squaresX, squaresY))));
    c.width = squaresX * cell;
    c.height = squaresY * cell;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const k = cell / pxPerSquare;
    ctx.fillStyle = groundFlat(ground);
    ctx.fillRect(0, 0, c.width, c.height);
    for (const cm of cmds) {
      const a = cm.args as Record<string, unknown>;
      if (cm.name === 'shape.add' && a.box) {
        const b = a.box as { cx: number; cy: number; rx: number; ry: number };
        const fill = (a.fill as { material?: string } | undefined)?.material ?? null;
        ctx.fillStyle = groundFlat(fill);
        ctx.fillRect((b.cx - b.rx) * k, (b.cy - b.ry) * k, b.rx * 2 * k, b.ry * 2 * k);
      }
    }
    // The grid.
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= squaresX; x++) {
      ctx.moveTo(x * cell + 0.5, 0);
      ctx.lineTo(x * cell + 0.5, c.height);
    }
    for (let y = 0; y <= squaresY; y++) {
      ctx.moveTo(0, y * cell + 0.5);
      ctx.lineTo(c.width, y * cell + 0.5);
    }
    ctx.stroke();
    for (const cm of cmds) {
      const a = cm.args as Record<string, unknown>;
      if (cm.name === 'wall.add' && Array.isArray(a.points)) {
        const p = a.points as number[];
        ctx.strokeStyle = '#efe7d6';
        ctx.lineWidth = Math.max(2, cell / 5);
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(p[0] * k, p[1] * k);
        for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i] * k, p[i + 1] * k);
        if (a.closed) ctx.closePath();
        ctx.stroke();
      } else if (cm.name === 'light.add') {
        const x = (a.x as number) * k;
        const y = (a.y as number) * k;
        const g = ctx.createRadialGradient(x, y, 0, x, y, cell * 3);
        g.addColorStop(0, 'rgba(255,210,120,0.55)');
        g.addColorStop(1, 'rgba(255,210,120,0)');
        ctx.fillStyle = g;
        ctx.fillRect(x - cell * 3, y - cell * 3, cell * 6, cell * 6);
      }
    }
    for (const cm of cmds) {
      const a = cm.args as Record<string, unknown>;
      if (cm.name === 'door.add') {
        ctx.fillStyle = a.secret ? '#b48ad6' : '#e0a040';
        const s = cell * 0.6;
        ctx.fillRect((a.x as number) * k - s / 2, (a.y as number) * k - s / 2, s, s);
      }
    }
  }, [cmds, squaresX, squaresY, pxPerSquare, ground]);
  return (
    <Stack sx={{ height: '100%', minHeight: 0 }}>
      <Box
        ref={stageRef}
        sx={(t) => ({
          flex: 1,
          minHeight: 0,
          m: 2,
          borderRadius: 2,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          background: `radial-gradient(ellipse at center, ${t.palette.atlas.deskGlow} 0%, ${t.palette.atlas.desk} 75%)`,
          p: 2,
        })}
      >
        <canvas
          ref={ref}
          data-testid="new-map-preview"
          data-view="schematic"
          style={{
            display: 'block',
            width: fit.width,
            height: fit.height,
            borderRadius: 4,
            boxShadow: '0 4px 18px rgba(0,0,0,0.3)',
          }}
        />
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ px: 2, pb: 1.5 }}>
        Schematic: the grid
        {cmds.length ? ', floors, walls, doors (secret in violet) and lights of the starting layout' : ''}. Art is added in the editor.
      </Typography>
    </Stack>
  );
}
