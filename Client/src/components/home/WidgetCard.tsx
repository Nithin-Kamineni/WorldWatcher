import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

interface WidgetCardProps {
  title: string;
  icon?: ReactNode;
  children: ReactNode;
  minHeight?: number;
  /** Still showing sample content, not the DM's data - the title says so, so nobody mistakes
   * it for their own. */
  comingSoon?: boolean;
}

/** Shared shell for the Home page's dashboard widgets (calendar, weather, quest progress,
 * tips, Docker/GitHub stats, app stats): a titled outlined card. Which widgets show is chosen
 * in Settings > Home dashboard widgets (and the dashboard's Customize link); there is no
 * drag-to-arrange editor, so the card no longer carries the placeholder "edit layout" pencil
 * that suggested one (checklist F3.4). */
export function WidgetCard({ title, icon, children, minHeight, comingSoon }: WidgetCardProps) {
  return (
    <Paper
      variant="outlined"
      sx={{ p: 2.5, borderRadius: 3, height: '100%', minHeight, display: 'flex', flexDirection: 'column' }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', mb: 1.5 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          {icon && <Box sx={{ color: 'primary.main', display: 'flex' }}>{icon}</Box>}
          <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
            {title}
            {comingSoon && (
              <Typography component="span" variant="body2" color="text.secondary" sx={{ fontWeight: 400, ml: 0.75 }}>
                (coming soon)
              </Typography>
            )}
          </Typography>
        </Stack>
      </Stack>

      <Box sx={{ flexGrow: 1, minHeight: 0 }}>{children}</Box>
    </Paper>
  );
}
