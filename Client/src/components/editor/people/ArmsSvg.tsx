/** Plan 12 S7 (F8): a coat of arms (or its flag) as an inline SVG.
 *
 * The SVG string comes from the pure `editor/core/heraldry` renderer; each instance gets its own id
 * prefix from `useId()`, so any number of shields can share a page without their clip paths and
 * gradients clashing. Labelled with the blazon for screen readers. */
import { memo, useId, useMemo } from 'react';
import Box from '@mui/material/Box';
import { armsSvg, blazon, flagSvg, type Arms, type ShieldShape } from '../../../editor/core/heraldry';

export interface ArmsSvgProps {
  arms: Arms;
  /** Width in px (a shield is 1.19x as tall; a flag 2/3 as tall). */
  size: number;
  shape?: ShieldShape;
  flag?: boolean;
  /** Accessible label; defaults to the blazon. */
  title?: string;
}

function ArmsSvgImpl({ arms, size, shape, flag, title }: ArmsSvgProps) {
  const rawId = useId();
  const prefix = `ar${rawId.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
  const html = useMemo(() => (flag ? flagSvg(arms, { width: size, idPrefix: prefix }) : armsSvg(arms, { size, shape, idPrefix: prefix })), [arms, size, shape, flag, prefix]);
  const label = useMemo(() => title ?? blazon(arms), [title, arms]);
  return (
    <Box
      component="span"
      role="img"
      aria-label={label}
      title={label}
      sx={{ display: 'inline-flex', lineHeight: 0, flexShrink: 0, '& > svg': { display: 'block' } }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export const ArmsSvg = memo(ArmsSvgImpl);
export default ArmsSvg;
