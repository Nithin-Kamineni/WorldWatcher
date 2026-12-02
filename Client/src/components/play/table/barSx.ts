import { su } from '../../../theme/uiScale';

/** Compact text button for the session bar - one size, one look, so the row reads as one strip. */
export const barButtonSx = { minWidth: 0, px: 0.75, py: 0, height: su(26), fontSize: su(12.5), textTransform: 'none', whiteSpace: 'nowrap' } as const;

/** A small heading inside the bar's popovers. */
export const popoverLabelSx = { display: 'block', color: 'text.secondary', fontSize: su(11), fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', mb: 0.5 } as const;
