/** The New map screen's right column (Plan 12 S1): the live preview of an atlas kind - Land /
 * Height / Biomes / Climate / Kingdoms, flat or (World) on a globe you can turn - with its stats,
 * or a schematic of a battle map's grid and starting layout. Redraws at most once per animation
 * frame while a slider drags (the preview is ~20-60 ms on the main thread, editor/core/newmap).
 * Plan 12 S2: World and Continent (`input.world` set) preview the world engine instead, in a
 * coalescing worker (~150-250 ms) - a skeleton until the first world lands, "Updating" after.
 * Plan 12 S4: for those kinds Biomes and Climate are the ENGINE's (its 12 biomes; annual mean
 * temperature or annual rain), so the preview is what Generate makes; the other kinds keep S1's
 * stand-ins (temperature only). */
import { useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { BIOMES, PREVIEW_VIEWS, RAIN_STOPS, REALM_COLOURS, TEMP_STOPS, globeProject, previewBase, previewBaseFromMasks, previewStats, renderPreview, type ClimateLayer, type EngineClimate, type PreviewBase, type PreviewInput, type PreviewView } from '../../../editor/core/newmap/preview';
import type { WorldRunSpec } from '../../../editor/core/worldgen/pipeline';
import type { WorldPreview } from '../../../editor/core/worldgen/preview';
import { areaComparison, areaText, type SizeUnit } from '../../../editor/core/newmap/mapKinds';
import { layoutCommands } from '../../../editor/core/newmap/newMapPlan';
import type { NewMapSettings } from '../../../editor/core/newmap/mapKinds';
import { su } from '../../../theme/uiScale';
import { groundFlat } from './groundColours';

/** Globe texture size cap (device px): the projection is per pixel, ~15 ms at 640². */
const GLOBE_MAX_PX = 640;

/** The engine's preview code, loaded on first use (keeps the plates pipeline out of this chunk). */
type EngineModules = {
  createWorldPreviewer: (typeof import('../../../editor/workers/worldgenPool'))['createWorldPreviewer'];
  previewSpec: (typeof import('../../../editor/core/worldgen/preview'))['previewSpec'];
  previewMasks: (typeof import('../../../editor/core/worldgen/preview'))['previewMasks'];
  stampPreviewWater: (typeof import('../../../editor/core/worldgen/preview'))['stampPreviewWater'];
  previewClimate: (typeof import('../../../editor/core/worldgen/preview'))['previewClimate'];
  biomeLegend: (typeof import('../../../editor/core/worldgen/preview'))['BIOME_LEGEND'];
  /** S6: the people engine's kingdoms on the preview world. */
  previewKingdoms: (typeof import('../../../editor/core/newmap/previewPeople'))['previewKingdoms'];
};
let enginePromise: Promise<EngineModules> | null = null;
const loadEngine = (): Promise<EngineModules> =>
  (enginePromise ??= Promise.all([import('../../../editor/workers/worldgenPool'), import('../../../editor/core/worldgen/preview'), import('../../../editor/core/newmap/previewPeople')]).then(([pool, pv, pp]) => ({
    createWorldPreviewer: pool.createWorldPreviewer,
    previewSpec: pv.previewSpec,
    previewMasks: pv.previewMasks,
    stampPreviewWater: pv.stampPreviewWater,
    previewClimate: pv.previewClimate,
    biomeLegend: pv.BIOME_LEGEND,
    previewKingdoms: pp.previewKingdoms,
  })).then((m) => (engineMods = m)));
/** The loaded engine modules, for synchronous use once a world preview has arrived. */
let engineMods: EngineModules | null = null;

const specKey = (spec: WorldRunSpec) => JSON.stringify([spec.settings, spec.projection, spec.aspect, spec.gridW, spec.gridH]);
/** Paint biomes changes what Create writes, never the picture: one preview serves both. */
const previewSettings = (w: NonNullable<PreviewInput['world']>) => (w.paintBiomes ? w : { ...w, paintBiomes: true });

/** Plan 12 S2: the world engine's preview as a PreviewBase, for inputs that carry `world`.
 * One coalescing previewer per mounted pane (disposed on unmount); a change that leaves the world
 * settings alone (theme colours, climate) re-uses the last masks instead of asking the worker.
 * Inactive (no worker) while `input.world` is undefined; a blank sea while it is null. */
interface EngineSession {
  mods: EngineModules | null;
  previewer: { request(spec: WorldRunSpec): void; dispose(): void } | null;
  /** The input the screen shows now. */
  latest: PreviewInput;
  /** The key of the world asked for last. */
  wanted: string;
  /** The last finished world and its masks. */
  last: { key: string; info: WorldPreview; mask: Uint8Array; elev: Uint8Array; climate: EngineClimate } | null;
}

type EngineShown = { base: PreviewBase; info: WorldPreview };

/** Ask for the latest input's world - or rebuild from the cached masks when it is the same world. */
function pumpEngine(s: EngineSession, show: (v: EngineShown) => void, setBusy: (b: boolean) => void): void {
  const { mods: m, previewer: p, latest: inp } = s;
  if (!m || !p || !inp.world) return;
  const spec = m.previewSpec(previewSettings(inp.world), inp.projection === 'equirect' ? 'sphere' : 'flat', inp.gridW / inp.gridH, inp.gridW, inp.gridH);
  const key = specKey(spec);
  s.wanted = key;
  if (s.last && s.last.key === key) {
    show({ base: previewBaseFromMasks(inp, s.last.mask, s.last.elev, s.last.climate), info: s.last.info });
    setBusy(false);
    return;
  }
  setBusy(true);
  p.request(spec);
}

function useWorldEngineBase(input: PreviewInput): { base: PreviewBase | null; info: WorldPreview | null; busy: boolean } {
  const active = input.world != null;
  const [state, setState] = useState<EngineShown | null>(null);
  const [busy, setBusy] = useState(false);
  const session = useRef<EngineSession>({ mods: null, previewer: null, latest: input, wanted: '', last: null });

  useEffect(() => {
    if (!active) return;
    const s = session.current;
    let live = true;
    void loadEngine().then((m) => {
      if (!live) return;
      s.mods = m;
      s.previewer = m.createWorldPreviewer((info, spec) => {
        if (!live) return;
        const { mask, elev } = m.previewMasks(info, spec.projection === 'sphere');
        const climate = m.previewClimate(info);
        const key = specKey(spec);
        s.last = { key, info, mask, elev, climate };
        // Draw any finished world whose grid fits (a drag shows each step), in today's colours.
        const inp = s.latest;
        if (inp.world && info.width === inp.gridW && info.height === inp.gridH) setState({ base: previewBaseFromMasks(inp, mask, elev, climate), info });
        if (key === s.wanted) setBusy(false);
      });
      pumpEngine(s, setState, setBusy);
    });
    return () => {
      live = false;
      s.previewer?.dispose();
      s.previewer = null;
    };
  }, [active]);

  useEffect(() => {
    const s = session.current;
    s.latest = input;
    if (input.world) pumpEngine(s, setState, setBusy);
  }, [input]);

  // A blank sea needs no engine.
  const blankBase = useMemo(() => (input.world === null ? previewBase(input) : null), [input]);
  if (input.world === undefined) return { base: null, info: null, busy: false };
  if (input.world === null) return { base: blankBase, info: null, busy: false };
  return { base: state?.base ?? null, info: state?.info ?? null, busy };
}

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

function Legend({
  view,
  realms,
  biomes,
  climateLayer,
  onClimateLayer,
  kingdoms,
  peopleOn,
}: {
  view: PreviewView;
  realms: number;
  biomes: ReadonlyArray<{ id: string; name: string; colour: string }>;
  climateLayer: ClimateLayer | null;
  onClimateLayer: (l: ClimateLayer) => void;
  /** S6: engine kinds - the people engine's kingdoms (null = the stand-in). */
  kingdoms?: ReadonlyArray<{ name: string; colour: string }> | null;
  peopleOn?: boolean;
}) {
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
        {biomes.map((b) => (
          <Typography key={b.id} variant="caption" color="text.secondary" sx={{ display: 'inline-flex', alignItems: 'center' }}>
            {swatch(b.colour)}
            {b.name}
          </Typography>
        ))}
      </Stack>
    );
  if (view === 'climate' || view === 'height') {
    const rain = view === 'climate' && climateLayer === 'rain';
    const grad = view === 'climate' ? `linear-gradient(90deg, ${(rain ? RAIN_STOPS : TEMP_STOPS).map(([, c]) => c).join(', ')})` : 'linear-gradient(90deg, #1d4a6b, #8fc1d4 30%, #5f9e5a 31%, #d9c98a 60%, #a8845c 80%, #f4f4f2)';
    return (
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        {view === 'climate' && climateLayer && (
          <ToggleButtonGroup size="small" exclusive value={climateLayer} onChange={(_, v: ClimateLayer | null) => v && onClimateLayer(v)} aria-label="Climate field" sx={{ mr: 1, '& .MuiToggleButton-root': { textTransform: 'none', py: 0, px: 1, typography: 'caption' } }}>
            <ToggleButton value="temperature" data-testid="new-map-climate-temperature">
              Temperature
            </ToggleButton>
            <ToggleButton value="rain" data-testid="new-map-climate-rain">
              Rain
            </ToggleButton>
          </ToggleButtonGroup>
        )}
        <Typography variant="caption" color="text.secondary">
          {view === 'climate' ? (rain ? '0 mm' : '−30 °C') : 'Deep sea'}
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
          {view === 'climate' ? (rain ? '3,500 mm a year' : '30 °C') : 'Peaks'}
        </Typography>
      </Stack>
    );
  }
  if (view === 'kingdoms' && kingdoms)
    return (
      <Stack direction="row" sx={{ flexWrap: 'wrap', columnGap: 1.5, rowGap: 0.25, alignItems: 'center' }} data-testid="new-map-kingdoms-legend">
        {kingdoms.slice(0, 10).map((k) => (
          <Typography key={k.name} variant="caption" color="text.secondary" sx={{ display: 'inline-flex', alignItems: 'center' }}>
            {swatch(k.colour)}
            {k.name}
          </Typography>
        ))}
        {kingdoms.length > 10 && (
          <Typography variant="caption" color="text.secondary">
            +{kingdoms.length - 10} more
          </Typography>
        )}
        <Typography variant="caption" color="text.disabled">
          {peopleOn ? '· capitals as dots' : '· turn People on to create them'}
        </Typography>
      </Stack>
    );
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
  // S4: engine kinds' Climate view shows temperature or rain.
  const [climateLayer, setClimateLayer] = useState<ClimateLayer>('temperature');
  const [globe, setGlobe] = useState(globeAvailable);
  const [base, setBase] = useState<PreviewBase | null>(null);
  const [rot, setRot] = useState({ lon: 0.08, tilt: 18 });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawn = useRef(0);
  const showGlobe = globe && globeAvailable;
  const [stageRef, fitBox] = useFit(showGlobe ? 1 : input.gridW / input.gridH);
  // The globe floats in the stage with room round it; a flat map fills it.
  const fit = showGlobe
    ? {
        width: Math.floor(fitBox.width * 0.9),
        height: Math.floor(fitBox.height * 0.9),
      }
    : fitBox;
  const globePx = Math.max(64, Math.min(GLOBE_MAX_PX, Math.round(fit.width * (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1))));

  // Engine kinds (World, Continent): the world engine's preview, from a coalescing worker.
  const engine = useWorldEngineBase(input);
  // Other kinds: today's generator, one preview per animation frame, however fast the sliders move.
  const syncInput = input.world === undefined ? input : null;
  useEffect(() => {
    if (!syncInput) return;
    const id = requestAnimationFrame(() => setBase(previewBase(syncInput)));
    return () => cancelAnimationFrame(id);
  }, [syncInput]);
  const shown = input.world === undefined ? base : engine.base;

  const engineInfo = input.world === undefined ? null : engine.info;
  // S6: engine kinds' Kingdoms view runs the real people engine on the preview's world (~100 ms on
  // the 256-px grid), only while that tab is open.
  const kingdoms = useMemo(() => {
    if (view !== 'kingdoms' || !shown?.engine || !engineInfo || !engineMods || !input.people) return null;
    if (engineInfo.width !== shown.w || engineInfo.height !== shown.h) return null;
    return engineMods.previewKingdoms(engineInfo, shown.mask, { canvasW: input.canvasW, projection: input.projection, latitudes: input.latitudes, kmPerPx: input.kmPerPx }, input.people);
  }, [view, shown, engineInfo, input]);
  const rgba = useMemo(() => {
    if (!shown) return null;
    const out = renderPreview(kingdoms ? { ...shown, people: kingdoms } : shown, view, climateLayer);
    // S3: the engine's rivers and lakes on the Land and Height views
    if (engineInfo && engineMods && (view === 'land' || view === 'height') && engineInfo.width === shown.w && engineInfo.height === shown.h) engineMods.stampPreviewWater(out, engineInfo, shown.projection === 'equirect');
    return out;
  }, [shown, view, engineInfo, climateLayer, kingdoms]);
  const stats = useMemo(() => (shown ? previewStats(shown) : null), [shown]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !shown || !rgba) return;
    const id = requestAnimationFrame(() => {
      const ctx = c.getContext('2d');
      if (!ctx) return;
      let img: ImageData;
      if (showGlobe) {
        c.width = globePx;
        c.height = globePx;
        img = new ImageData(globeProject(rgba, shown.w, shown.h, globePx, rot) as Uint8ClampedArray<ArrayBuffer>, globePx, globePx);
      } else {
        c.width = shown.w;
        c.height = shown.h;
        img = new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, shown.w, shown.h);
      }
      ctx.putImageData(img, 0, 0);
      drawn.current += 1;
      c.dataset.drawn = String(drawn.current);
    });
    return () => cancelAnimationFrame(id);
  }, [shown, rgba, showGlobe, rot, globePx]);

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
  const isEngine = input.world !== undefined;
  // Engine kinds count the engine's major landmasses (what the Continents stepper asks for).
  const info = isEngine && input.world ? engine.info : null;
  const continents = info ? info.masses.length : stats ? stats.continents : null;
  const highest = info && info.highestM > 0 ? (unit === 'mi' ? `${Math.round(info.highestM * 3.28084).toLocaleString('en-US')} ft` : `${info.highestM.toLocaleString('en-US')} m`) : null;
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
        <Box sx={{ position: 'relative', width: fit.width, height: fit.height, flexShrink: 0 }}>
          <canvas
            ref={canvasRef}
            data-testid="new-map-preview"
            data-view={view}
            data-shape={showGlobe ? 'globe' : 'flat'}
            data-land-pct={landPct ?? ''}
            data-source={isEngine ? 'engine' : 'generator'}
            data-ready={shown ? 'true' : 'false'}
            data-kingdoms={kingdoms ? kingdoms.kingdoms.length : ''}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            style={{
              display: 'block',
              width: fit.width,
              height: fit.height,
              borderRadius: showGlobe ? '50%' : 6,
              boxShadow: shown ? (showGlobe ? '0 10px 40px rgba(0,0,0,0.35)' : '0 4px 18px rgba(0,0,0,0.25)') : 'none',
              cursor: showGlobe ? 'grab' : 'default',
              touchAction: 'none',
              visibility: shown ? 'visible' : 'hidden',
            }}
          />
          {!shown && (
            <Stack data-testid="new-map-preview-loading" sx={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', gap: 1 }}>
              <Skeleton variant={showGlobe ? 'circular' : 'rounded'} animation="wave" sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', bgcolor: 'action.hover', borderRadius: showGlobe ? '50%' : '6px' }} />
              <CircularProgress size={su(22)} thickness={4} sx={{ position: 'relative' }} />
              <Typography variant="caption" color="text.secondary" sx={{ position: 'relative' }}>
                {isEngine ? 'Building the plates…' : 'Drawing…'}
              </Typography>
            </Stack>
          )}
          {shown && engine.busy && (
            <Box
              data-testid="new-map-preview-updating"
              aria-label="Updating the preview"
              role="status"
              sx={{
                position: 'absolute',
                top: su(8),
                right: su(8),
                display: 'flex',
                alignItems: 'center',
                gap: 0.75,
                px: 1,
                py: 0.25,
                borderRadius: '999px',
                bgcolor: 'editor.glass',
                border: 1,
                borderColor: 'editor.glassBorder',
                backdropFilter: (t) => t.palette.editor.glassBlur,
                pointerEvents: 'none',
              }}
            >
              <CircularProgress size={su(11)} thickness={5} />
              <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.6 }}>
                Updating
              </Typography>
            </Box>
          )}
        </Box>
      </Box>
      <Stack spacing={1} sx={{ px: 2, pb: 1.5 }}>
        {!blank && (
          <Stack direction="row" sx={{ alignItems: 'flex-end', flexWrap: 'wrap', columnGap: 4, rowGap: 0.5 }} data-testid="new-map-stats">
            <Stat label="Land" value={landPct == null ? '–' : `${landPct}%`} testId="new-map-stat-land" />
            <Stat label="Continents" value={continents == null ? '–' : String(continents)} testId="new-map-stat-continents" />
            {stats?.largestKm2 != null && stats.largestKm2 > 0 && <Stat label="Largest" value={`${areaText(stats.largestKm2, unit)} (${areaComparison(stats.largestKm2)})`} testId="new-map-stat-largest" />}
            {highest && <Stat label="Highest" value={highest} testId="new-map-stat-highest" />}
          </Stack>
        )}
        {!blank && <Legend view={view} realms={input.realms} biomes={shown?.engine && engineMods ? engineMods.biomeLegend : BIOMES} climateLayer={shown?.engine ? climateLayer : null} onClimateLayer={setClimateLayer} kingdoms={kingdoms?.kingdoms ?? null} peopleOn={!!input.people?.on} />}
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
