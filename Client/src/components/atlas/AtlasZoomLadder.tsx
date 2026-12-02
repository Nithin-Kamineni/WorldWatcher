/** Plan 12 S9: the zoom ladder on the right edge of the Atlas viewer - how deep you are in the
 * chain of maps ("World · Varn · Lowmarch · Saltmere", mock-up 8). A thin vertical rail with a dot
 * per rung and its name to the left: ancestors plain, the map whose pins you see bold in the
 * primary colour, a deeper map fading in with a progress ring and "fading in", deeper maps under
 * the centre muted. Every rung is a button (flies to that map).
 *
 * Presentational and memoised: it re-renders while zooming, so it holds no state and the only
 * per-frame change (`fade`) touches one SVG stroke. The viewer positions it. */
import { memo, type ReactElement } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import { alpha, type Theme } from '@mui/material/styles';
import { su } from '../../theme/uiScale';

export interface LadderRung {
  id: string;
  name: string;
  /** above = an ancestor of the map you're on; current = the map whose pins you see; fading = a
   * deeper map fading in now; below = a deeper map under the centre you could zoom into. */
  state: 'above' | 'current' | 'fading' | 'below';
}

export interface AtlasZoomLadderProps {
  rungs: LadderRung[];
  /** 0..1, how far the fading rung has faded in. */
  fade?: number;
  onPick: (id: string) => void;
}

const DOT = 8;
const RING = 14;

function glassSx(t: Theme) {
  return {
    bgcolor: t.palette.editor.glass,
    border: `1px solid ${t.palette.editor.glassBorder}`,
    backdropFilter: t.palette.editor.glassBlur,
    boxShadow: t.palette.editor.glassShadow,
  };
}

function RungDot({ state, fade }: { state: LadderRung['state']; fade: number }) {
  const ring = su(RING);
  if (state === 'fading') {
    const r = ring / 2 - 1.5;
    const c = 2 * Math.PI * r;
    return (
      <Box component="span" aria-hidden sx={{ position: 'relative', width: ring, height: ring, display: 'block', color: 'primary.main', bgcolor: 'background.paper', borderRadius: '50%' }}>
        <svg width={ring} height={ring} viewBox={`0 0 ${ring} ${ring}`} style={{ display: 'block', transform: 'rotate(-90deg)' }}>
          <circle cx={ring / 2} cy={ring / 2} r={r} fill="none" stroke="currentColor" strokeOpacity={0.25} strokeWidth={2} />
          <circle
            cx={ring / 2}
            cy={ring / 2}
            r={r}
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={c * (1 - fade)}
            style={{ transition: 'stroke-dashoffset 120ms linear' }}
          />
        </svg>
        <Box component="span" sx={{ position: 'absolute', inset: '50% auto auto 50%', width: su(DOT) - 3, height: su(DOT) - 3, mt: `${-(su(DOT) - 3) / 2}px`, ml: `${-(su(DOT) - 3) / 2}px`, borderRadius: '50%', bgcolor: 'currentColor', opacity: 0.35 + 0.65 * fade }} />
      </Box>
    );
  }
  const d = su(DOT);
  return (
    <Box
      component="span"
      aria-hidden
      sx={(t) => ({
        display: 'block',
        width: d,
        height: d,
        borderRadius: '50%',
        ...(state === 'current'
          ? { bgcolor: t.palette.primary.main, boxShadow: `0 0 0 ${su(3)}px ${alpha(t.palette.primary.main, 0.25)}` }
          : state === 'above'
            ? { bgcolor: t.palette.text.secondary }
            : { bgcolor: t.palette.background.paper, boxShadow: `inset 0 0 0 1.5px ${t.palette.text.disabled}` }),
      })}
    />
  );
}

function AtlasZoomLadderImpl({ rungs, fade = 0, onPick }: AtlasZoomLadderProps): ReactElement | null {
  if (rungs.length < 2) return null;
  const f = Math.max(0, Math.min(1, fade));
  const ring = su(RING);
  return (
    <Box
      component="nav"
      aria-label="Map depth"
      data-testid="atlas-ladder"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      sx={(t) => ({ ...glassSx(t), position: 'relative', display: 'flex', flexDirection: 'column', py: `${su(8)}px`, px: `${su(4)}px`, borderRadius: `${su(12)}px`, pointerEvents: 'auto' })}
    >
      {/* the rail: one hairline through the dot column, behind the dots */}
      <Box
        aria-hidden
        sx={{ position: 'absolute', top: su(8) + su(13), bottom: su(8) + su(13), right: su(4) + su(8) + ring / 2, width: '1px', transform: 'translateX(50%)', bgcolor: 'divider' }}
      />
      {rungs.map((r) => {
        const current = r.state === 'current';
        const fading = r.state === 'fading';
        return (
          <ButtonBase
            key={r.id}
            onClick={() => onPick(r.id)}
            aria-current={current ? 'location' : undefined}
            aria-label={fading ? `${r.name}, fading in ${Math.round(f * 100)}%` : r.name}
            data-testid={`atlas-ladder-rung-${r.id}`}
            data-state={r.state}
            sx={(t) => ({
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: `${su(8)}px`,
              minHeight: su(26),
              pl: `${su(10)}px`,
              pr: `${su(8)}px`,
              borderRadius: `${su(8)}px`,
              textAlign: 'right',
              transition: 'background-color 120ms ease',
              '&:hover': { bgcolor: t.palette.action.hover },
              '&.Mui-focusVisible': { outline: `2px solid ${t.palette.primary.main}`, outlineOffset: -2 },
            })}
          >
            <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', minWidth: 0 }}>
              <Typography
                noWrap
                sx={{
                  maxWidth: su(150),
                  fontSize: su(11.5),
                  lineHeight: 1.25,
                  fontWeight: current ? 700 : fading ? 600 : 400,
                  color: current || fading ? 'primary.main' : r.state === 'above' ? 'text.secondary' : 'text.disabled',
                }}
              >
                {r.name}
              </Typography>
              {fading && (
                <Typography sx={{ fontSize: su(9.5), lineHeight: 1.2, color: 'text.secondary', letterSpacing: '0.04em', fontVariantNumeric: 'tabular-nums' }}>
                  fading in
                </Typography>
              )}
            </Box>
            <Box component="span" sx={{ width: ring, height: ring, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative', zIndex: 1 }}>
              <RungDot state={r.state} fade={f} />
            </Box>
          </ButtonBase>
        );
      })}
    </Box>
  );
}

export const AtlasZoomLadder = memo(AtlasZoomLadderImpl);
