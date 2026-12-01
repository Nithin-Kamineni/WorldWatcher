import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { su } from '../../theme/uiScale';

/** Plan/11 UI2 §3.4 (5): when a tool has something selected, its properties open in a card ABOVE
 * the tool's essentials - the count (`3 labels`), the common properties, and an action row. One
 * component for all of them (objects, labels, paths, territories, pins, shapes, walls, lights,
 * overlays), so the selection always reads the same wherever it came from.
 *
 * Purely presentational: every edit still goes through the owning panel's own actions, which are
 * the same undo steps they were. */
export function SelectionCard({ title, count, subtitle, actions, children, testId }: { title: string; count?: number; subtitle?: ReactNode; actions?: ReactNode; children?: ReactNode; testId?: string }) {
  return (
    <Box
      data-testid={testId ?? 'selection-card'}
      sx={{ mt: 1, mb: 1, p: 1, borderRadius: 2, border: 1, borderColor: 'divider', bgcolor: 'action.hover' }}
    >
      <Stack direction="row" sx={{ alignItems: 'baseline', gap: 0.5, minHeight: su(20) }}>
        <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.4, flex: 1, minWidth: 0 }} noWrap>
          Selection · {count === undefined ? title : `${count} ${title}${count === 1 ? '' : 's'}`}
        </Typography>
      </Stack>
      {subtitle && (
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 0.5 }}>
          {subtitle}
        </Typography>
      )}
      {children}
      {actions && (
        <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.5, mt: 0.5 }}>
          {actions}
        </Stack>
      )}
    </Box>
  );
}
