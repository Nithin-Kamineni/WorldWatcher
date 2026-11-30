/** New-map "Shape" row and globe sizes (Plan/10 GLB3): Flat (any size) or World (globe) at 2:1,
 * with the equator length setting `units.perPixel` so the scale bar is right. Used by
 * NewMapDialog in atlas mode only. */
import type { ReactNode } from 'react';
import ButtonBase from '@mui/material/ButtonBase';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { perPixelForEquator } from '../../editor/core/canvas/globeReady';
import { su } from '../../theme/uiScale';

export type MapShape = 'flat' | 'globe';
export type GlobeUnit = 'km' | 'mi';

const GLOBE_SIZES = [
  { width: 4096, height: 2048, tag: '' },
  { width: 8192, height: 4096, tag: 'default' },
  { width: 16384, height: 8192, tag: 'experimental' },
] as const;

const fmt = (n: number) => n.toLocaleString('en-US');

/** Tiny map art: a parchment sheet with a coast, drawn in SVG so it needs no asset. */
function SheetArt({ w, h }: { w: number; h: number }) {
  return (
    <svg width={w} height={h} viewBox="0 0 100 50" preserveAspectRatio="none" aria-hidden style={{ display: 'block', borderRadius: 2 }}>
      <rect width="100" height="50" fill="#8fb3bf" />
      <path d="M8 30 C14 14 30 10 40 16 C50 22 58 8 70 12 C84 16 92 26 86 36 C78 46 60 40 48 44 C34 48 16 44 8 30 Z" fill="#d9c79a" stroke="#6b5a3a" strokeWidth="0.8" />
      <path d="M30 26 l3 -5 l3 5 M38 24 l3 -5 l3 5 M60 22 l3 -5 l3 5" fill="none" stroke="#5c4b30" strokeWidth="0.7" />
      <circle cx="52" cy="30" r="1.4" fill="#7a3b2e" />
    </svg>
  );
}

function GlobeArt({ d }: { d: number }) {
  return (
    <svg width={d} height={d} viewBox="0 0 40 40" aria-hidden style={{ display: 'block' }}>
      <defs>
        <radialGradient id="ww-globe-shade" cx="35%" cy="32%" r="70%">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.35" />
          <stop offset="0.6" stopColor="#000000" stopOpacity="0" />
          <stop offset="1" stopColor="#000000" stopOpacity="0.55" />
        </radialGradient>
        <clipPath id="ww-globe-clip">
          <circle cx="20" cy="20" r="18" />
        </clipPath>
      </defs>
      <circle cx="20" cy="20" r="18" fill="#8fb3bf" />
      <g clipPath="url(#ww-globe-clip)">
        <path d="M6 18 C10 9 18 8 22 12 C26 16 30 10 34 14 C38 20 32 26 26 26 C20 27 14 30 10 26 Z" fill="#d9c79a" stroke="#6b5a3a" strokeWidth="0.5" />
        <path d="M2 20 H38 M20 2 V38" stroke="rgba(255,255,255,0.25)" strokeWidth="0.4" />
        <ellipse cx="20" cy="20" rx="9" ry="18" fill="none" stroke="rgba(255,255,255,0.2)" strokeWidth="0.4" />
      </g>
      <circle cx="20" cy="20" r="18" fill="url(#ww-globe-shade)" />
      <circle cx="20" cy="20" r="18" fill="none" stroke="rgba(0,0,0,0.35)" strokeWidth="0.6" />
    </svg>
  );
}

function ShapeCard({ selected, onClick, title, badge, text, art, testId }: { selected: boolean; onClick: () => void; title: string; badge?: string; text: string; art: ReactNode; testId: string }) {
  return (
    <ButtonBase
      onClick={onClick}
      data-testid={testId}
      role="radio"
      aria-checked={selected}
      sx={{
        flex: 1,
        minWidth: 0,
        display: 'block',
        textAlign: 'left',
        p: `${su(14)}px`,
        borderRadius: 1.5,
        border: '1px solid',
        borderColor: selected ? 'primary.main' : 'divider',
        boxShadow: selected ? (t) => `0 0 0 1px ${t.palette.primary.main}` : 'none',
        bgcolor: selected ? 'action.selected' : 'transparent',
        transition: 'border-color 120ms, background-color 120ms',
        '&:hover': { borderColor: selected ? 'primary.main' : 'text.secondary' },
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: `${su(10)}px`, height: su(72), mb: `${su(10)}px` }}>{art}</Box>
      <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
        <Typography variant="subtitle2">{title}</Typography>
        {badge && <Chip label={badge} size="small" variant="outlined" sx={{ height: su(30), fontSize: '0.7rem' }} />}
      </Stack>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
        {text}
      </Typography>
    </ButtonBase>
  );
}

export function MapShapePicker({ value, onChange }: { value: MapShape; onChange: (v: MapShape) => void }) {
  const h = su(72);
  return (
    <Box>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
        Shape
      </Typography>
      <Stack direction="row" spacing={1.5} role="radiogroup" aria-label="Map shape">
        <ShapeCard selected={value === 'flat'} onClick={() => onChange('flat')} testId="new-map-shape-flat" title="Flat" text="Any size. Region, kingdom or city maps." art={<SheetArt w={h * 2} h={h} />} />
        <ShapeCard
          selected={value === 'globe'}
          onClick={() => onChange('globe')}
          testId="new-map-shape-globe"
          title="World (globe)"
          badge="2:1"
          text="Wraps left to right. Opens as a 3D globe as well as flat."
          art={
            <>
              <SheetArt w={h * 1.25} h={h * 0.625} />
              <GlobeArt d={h * 0.7} />
            </>
          }
        />
      </Stack>
    </Box>
  );
}

export function GlobeSizeOptions({
  width,
  onWidth,
  unit,
  onUnit,
  equator,
  onEquator,
}: {
  width: number;
  onWidth: (w: number) => void;
  unit: GlobeUnit;
  onUnit: (u: GlobeUnit) => void;
  equator: number;
  onEquator: (n: number) => void;
}) {
  const perPx = perPixelForEquator(width, equator);
  return (
    <Stack spacing={2}>
      <Box>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
          Size
        </Typography>
        <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 1 }} role="radiogroup" aria-label="Globe size">
          {GLOBE_SIZES.map((s) => (
            <Chip
              key={s.width}
              data-testid={`new-map-globe-${s.width}`}
              role="radio"
              aria-checked={width === s.width}
              clickable
              color={width === s.width ? 'primary' : 'default'}
              variant={width === s.width ? 'filled' : 'outlined'}
              onClick={() => onWidth(s.width)}
              label={
                <span>
                  {fmt(s.width)} × {fmt(s.height)}
                  {s.tag && (
                    <Box component="span" sx={{ ml: 0.75, fontSize: '0.7em', opacity: 0.75 }}>
                      {s.tag}
                    </Box>
                  )}
                </span>
              }
            />
          ))}
        </Stack>
      </Box>
      <Stack direction="row" spacing={2} sx={{ alignItems: 'flex-end', flexWrap: 'wrap', rowGap: 1 }}>
        <Box>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
            Units
          </Typography>
          <ToggleButtonGroup
            exclusive
            size="small"
            value={unit}
            onChange={(_, v: GlobeUnit | null) => {
              if (!v || v === unit) return;
              // Keep the same world: convert the equator, rounding to a whole number.
              onEquator(Math.round(v === 'mi' ? equator / 1.609344 : equator * 1.609344));
              onUnit(v);
            }}
            aria-label="Globe units"
          >
            <ToggleButton value="km">km</ToggleButton>
            <ToggleButton value="mi">mi</ToggleButton>
          </ToggleButtonGroup>
        </Box>
        <TextField
          size="small"
          type="number"
          label="Equator"
          value={equator}
          onChange={(e) => onEquator(Math.max(1, Math.round(Number(e.target.value) || 0)))}
          sx={{ width: '10em' }}
          slotProps={{ htmlInput: { min: 1, step: 100, 'data-testid': 'new-map-equator' }, input: { endAdornment: <Typography variant="body2" color="text.secondary">{unit}</Typography> } }}
        />
        <Typography variant="caption" color="text.secondary" sx={{ pb: 1 }}>
          Equator ≈ {fmt(equator)} {unit} · 1 px ≈ {perPx >= 10 ? Math.round(perPx) : perPx.toFixed(perPx >= 1 ? 1 : 2)} {unit} at the equator
        </Typography>
      </Stack>
    </Stack>
  );
}
