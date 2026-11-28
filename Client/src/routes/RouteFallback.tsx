import Box from '@mui/material/Box';
import LinearProgress from '@mui/material/LinearProgress';

/** Shown while a route's chunk is in flight, or while RouteIdsGate asks the server what a
 * slug means. A top-edge progress bar rather than a centred spinner: the wait is normally a
 * few hundred milliseconds on a cold route and nothing at all on a warm one, and a
 * full-screen spinner for that reads as a page that broke. */
export function RouteFallback() {
  return (
    <Box sx={{ position: 'fixed', inset: 0, zIndex: (theme) => theme.zIndex.appBar + 1 }}>
      <LinearProgress />
    </Box>
  );
}
