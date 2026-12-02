/** Plan 12 S12: the New map screen's live preview for the City and Town kinds - the city generator's
 * own output (`buildCity(cityPreviewInput(...))`, the same pure code Create's `city.generate` runs)
 * drawn flat on a small canvas at the map's real metres per px, so the town fills the preview the
 * way it fills the map. Water blue, fields pale green, districts lightly tinted, streets light,
 * roofs dark, walls thick and dark.
 *
 * Debounced 250 ms (a hamlet..city builds in well under that; a metropolis can take ~1 s), and the
 * generator is loaded on first use so it stays out of the New map chunk. */
import { useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import type { CityResult, CitySettings, DistrictKind } from '../../../editor/core/worldgen/city/types';
import { DISTRICT_LABELS } from '../../../editor/core/worldgen/city/settings';
import { su } from '../../../theme/uiScale';
import { useFit } from '../newmap/useFit';

/** Preview canvas, CSS px on the long side; drawn at 2x for a crisp line. */
const PREVIEW_LONG = 480;
const RES = 2;
const DEBOUNCE_MS = 250;

type CityModules = {
  buildCity: (typeof import('../../../editor/core/worldgen/city/build'))['buildCity'];
  cityPreviewInput: (typeof import('../../../editor/core/worldgen/city/site'))['cityPreviewInput'];
};
let modsPromise: Promise<CityModules> | null = null;
const loadCity = (): Promise<CityModules> =>
  (modsPromise ??= Promise.all([import('../../../editor/core/worldgen/city/build'), import('../../../editor/core/worldgen/city/site')]).then(([b, s]) => ({ buildCity: b.buildCity, cityPreviewInput: s.cityPreviewInput })));

/** The map's own palette (a Paper-look town plan), the same in light and dark - it is the map, not
 * the chrome. */
const C = {
  ground: '#ece4cf',
  water: '#8fb6d3',
  waterEdge: '#6f98b8',
  field: '#cfe0b0',
  fieldEdge: '#b4c995',
  plaza: '#f3ead2',
  street: '#faf6ea',
  streetEdge: '#c9bea4',
  roof: '#6f5646',
  roofEdge: '#4f3d31',
  wall: '#3a312a',
  bridge: '#9a7b5c',
  landmark: '#b8322a',
};
const DISTRICT_TINT: Record<DistrictKind, string> = {
  market: 'rgba(214,170,60,0.22)',
  temple: 'rgba(120,140,220,0.2)',
  noble: 'rgba(160,90,190,0.18)',
  docks: 'rgba(60,140,170,0.2)',
  craft: 'rgba(190,110,60,0.2)',
  slums: 'rgba(120,110,90,0.24)',
  residential: 'rgba(200,180,140,0.14)',
  castle: 'rgba(90,90,100,0.24)',
  outside: 'rgba(140,170,90,0.12)',
};

function poly(ctx: CanvasRenderingContext2D, p: readonly number[], close = true) {
  if (p.length < 4) return;
  ctx.beginPath();
  ctx.moveTo(p[0], p[1]);
  for (let i = 2; i + 1 < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
  if (close) ctx.closePath();
}

function drawCity(ctx: CanvasRenderingContext2D, r: CityResult, water: { w: number; h: number; data: Uint8Array } | null, rivers: { points: number[]; width: number }[], w: number, h: number) {
  ctx.fillStyle = C.ground;
  ctx.fillRect(0, 0, w, h);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  // water: the site grid, then the rivers' centre lines
  if (water) {
    const cw = w / water.w;
    const ch = h / water.h;
    ctx.fillStyle = C.water;
    for (let y = 0; y < water.h; y++) {
      let x = 0;
      while (x < water.w) {
        if (!water.data[y * water.w + x]) {
          x++;
          continue;
        }
        const x0 = x;
        while (x < water.w && water.data[y * water.w + x]) x++;
        ctx.fillRect(x0 * cw, y * ch, (x - x0) * cw + 0.5, ch + 0.5);
      }
    }
  }
  ctx.strokeStyle = C.water;
  for (const rv of rivers) {
    ctx.lineWidth = Math.max(1.5, rv.width);
    poly(ctx, rv.points, false);
    ctx.stroke();
  }
  // fields, districts, plazas
  ctx.fillStyle = C.field;
  ctx.strokeStyle = C.fieldEdge;
  ctx.lineWidth = 0.6;
  for (const f of r.fields) {
    poly(ctx, f.points);
    ctx.fill();
    ctx.stroke();
  }
  for (const d of r.districts) {
    ctx.fillStyle = DISTRICT_TINT[d.kind];
    poly(ctx, d.outline);
    ctx.fill();
  }
  ctx.fillStyle = C.plaza;
  for (const p of r.plazas) {
    poly(ctx, p.points);
    ctx.fill();
  }
  // streets: a darker casing under a light fill, mains first so lanes meet them cleanly
  const order = { main: 0, street: 1, lane: 2 } as const;
  const streets = [...r.streets].sort((a, b) => order[a.kind] - order[b.kind]);
  ctx.strokeStyle = C.streetEdge;
  for (const s of streets) {
    ctx.lineWidth = Math.max(1, s.width) + 1;
    poly(ctx, s.points, false);
    ctx.stroke();
  }
  ctx.strokeStyle = C.street;
  for (const s of streets) {
    ctx.lineWidth = Math.max(0.6, s.width);
    poly(ctx, s.points, false);
    ctx.stroke();
  }
  ctx.fillStyle = C.bridge;
  for (const b of [...r.bridges, ...r.docks]) {
    poly(ctx, b.points);
    ctx.fill();
  }
  // roofs
  ctx.fillStyle = C.roof;
  ctx.strokeStyle = C.roofEdge;
  ctx.lineWidth = 0.4;
  for (const b of r.buildings) {
    poly(ctx, b.points);
    ctx.fill();
    ctx.stroke();
  }
  // walls, towers, the citadel
  const wallW = Math.max(2, Math.min(w, h) / 160);
  ctx.strokeStyle = C.wall;
  if (r.wall) {
    ctx.lineWidth = r.wall.kind === 'stone' ? wallW : wallW * 0.6;
    for (const seg of r.wall.segments) {
      poly(ctx, seg, false);
      ctx.stroke();
    }
    ctx.fillStyle = C.wall;
    for (const t of r.wall.towers) {
      ctx.beginPath();
      ctx.arc(t.x, t.y, wallW * 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (r.citadel) {
    ctx.lineWidth = wallW;
    poly(ctx, r.citadel.loop);
    ctx.stroke();
  }
  // points of interest
  ctx.fillStyle = C.landmark;
  for (const l of r.landmarks) {
    ctx.beginPath();
    ctx.arc(l.x, l.y, Math.max(1.6, wallW * 0.9), 0, Math.PI * 2);
    ctx.fill();
  }
}

function Stat({ label, value, testId }: { label: string; value: string; testId: string }) {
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

export function CityPreview({ settings, sizeKm, aspect }: { settings: CitySettings; sizeKm: number | null; aspect: number }) {
  const a = aspect > 0 ? aspect : 1.5;
  const W = PREVIEW_LONG;
  const H = Math.max(1, Math.round(W / a));
  // The map's real scale: the kind's width across the preview's width.
  const mPerPx = sizeKm && sizeKm > 0 ? (sizeKm * 1000) / W : 10;
  const key = useMemo(() => JSON.stringify([settings, W, H, mPerPx]), [settings, W, H, mPerPx]);
  const [shown, setShown] = useState<{ key: string; result: CityResult; input: ReturnType<CityModules['cityPreviewInput']> } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const busy = !shown || shown.key !== key;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawn = useRef(0);
  const [stageRef, fit] = useFit(a);

  useEffect(() => {
    let live = true;
    // Everything the build reads is in `key` (a stable string), so the effect keys on that alone.
    const [st, w, h, m] = JSON.parse(key) as [CitySettings, number, number, number];
    const t = window.setTimeout(() => {
      loadCity()
        .then((mods) => {
          if (!live) return;
          const input = mods.cityPreviewInput(st, w, h, m);
          const result = mods.buildCity(input, st);
          if (live) {
            setShown({ key, result, input });
            setFailed(null);
          }
        })
        .catch((e: unknown) => live && setFailed(e instanceof Error ? e.message : String(e)));
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [key]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !shown) return;
    const id = requestAnimationFrame(() => {
      c.width = W * RES;
      c.height = H * RES;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(RES, 0, 0, RES, 0, 0);
      drawCity(ctx, shown.result, shown.input.water, shown.input.rivers, W, H);
      drawn.current += 1;
      c.dataset.drawn = String(drawn.current);
    });
    return () => cancelAnimationFrame(id);
  }, [shown, W, H]);

  const r = shown?.result ?? null;
  const n = (v: number) => v.toLocaleString('en-GB');
  const districtKinds = r ? [...new Set(r.districts.map((d) => d.kind))] : [];
  return (
    <Stack sx={{ height: '100%', minHeight: 0 }}>
      <Stack direction="row" sx={{ alignItems: 'center', px: 2, pt: 1, gap: 1, minHeight: su(48) }}>
        <Typography variant="subtitle2" sx={{ flex: 1 }} data-testid="city-preview-title">
          {r ? r.name || 'Town plan' : 'Town plan'}
        </Typography>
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
            data-view="city"
            data-source="city"
            data-ready={r ? 'true' : 'false'}
            data-buildings={r ? r.stats.buildings : ''}
            style={{
              display: 'block',
              width: fit.width,
              height: fit.height,
              borderRadius: 6,
              boxShadow: r ? '0 4px 18px rgba(0,0,0,0.25)' : 'none',
              visibility: r ? 'visible' : 'hidden',
            }}
          />
          {!r && (
            <Stack data-testid="new-map-preview-loading" sx={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', gap: 1 }}>
              <Skeleton variant="rounded" animation="wave" sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', bgcolor: 'action.hover', borderRadius: '6px' }} />
              {!failed && <CircularProgress size={su(22)} thickness={4} sx={{ position: 'relative' }} />}
              <Typography variant="caption" color={failed ? 'error' : 'text.secondary'} sx={{ position: 'relative', px: 2, textAlign: 'center' }}>
                {failed ? `The preview could not be drawn: ${failed}` : 'Laying out the streets…'}
              </Typography>
            </Stack>
          )}
          {r && busy && !failed && (
            <Box
              data-testid="new-map-preview-updating"
              role="status"
              aria-label="Updating the preview"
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
        <Stack direction="row" sx={{ alignItems: 'flex-end', flexWrap: 'wrap', columnGap: 4, rowGap: 0.5 }} data-testid="new-map-stats">
          <Stat label="Buildings" value={r ? n(r.stats.buildings) : '–'} testId="city-stat-buildings" />
          <Stat label="People" value={r ? `~${n(r.stats.population)}` : '–'} testId="city-stat-population" />
          <Stat label="Built-up" value={r ? `${n(Math.round(r.stats.areaHa))} ha` : '–'} testId="city-stat-area" />
          <Stat label="Places" value={r ? n(r.landmarks.length) : '–'} testId="city-stat-places" />
        </Stack>
        {districtKinds.length > 0 && (
          <Stack direction="row" sx={{ flexWrap: 'wrap', columnGap: 1.5, rowGap: 0.25 }} data-testid="city-preview-legend">
            {districtKinds.map((k) => (
              <Typography key={k} variant="caption" color="text.secondary" sx={{ display: 'inline-flex', alignItems: 'center' }}>
                <Box component="span" sx={{ width: su(10), height: su(10), borderRadius: '2px', mr: 0.5, bgcolor: DISTRICT_TINT[k], border: 1, borderColor: 'divider' }} />
                {DISTRICT_LABELS[k]}
              </Typography>
            ))}
          </Stack>
        )}
        <Typography variant="caption" color="text.secondary">
          Preview: the city generator itself - streets, walls, districts and roofs; Create lays out the same town on the map, every piece editable.
        </Typography>
      </Stack>
    </Stack>
  );
}
