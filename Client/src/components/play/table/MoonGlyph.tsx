import { useTheme } from '@mui/material/styles';
import type { MoonPhaseInfo } from '../../../types/tableTop';
import { su } from '../../../theme/uiScale';
import { moonLitPath } from './dateBar';

/** A small moon-phase glyph, lit by `info.illumination`. Theme-aware: the dark side is a
 * translucent text colour, the lit side the moon's own colour (else a pale gold that reads on
 * both backgrounds). */
export function MoonGlyph({ info, colour, size = 18 }: { info: MoonPhaseInfo; colour?: string; size?: number }) {
  const theme = useTheme();
  const lit = colour ?? (theme.palette.mode === 'dark' ? '#e8e4d4' : '#d4b45a');
  const s = su(size);
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" aria-hidden style={{ flexShrink: 0 }}>
      <circle cx={12} cy={12} r={10} fill={theme.palette.action.selected} stroke={theme.palette.divider} strokeWidth={1} />
      {info.illumination > 0.02 && <path d={moonLitPath(info.phase, info.illumination)} fill={lit} />}
    </svg>
  );
}
