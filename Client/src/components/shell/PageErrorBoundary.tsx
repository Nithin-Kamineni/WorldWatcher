import { Component, type ErrorInfo, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlineOutlined';
import CloudOffIcon from '@mui/icons-material/CloudOff';
import RefreshIcon from '@mui/icons-material/Refresh';
import DashboardIcon from '@mui/icons-material/SpaceDashboardOutlined';
import { describeError, isChunkLoadError } from '../../utils/chunkLoadError';
import { su } from '../../theme/uiScale';

interface PageErrorBoundaryProps {
  /** The boundary clears itself whenever this changes - pass the route's pathname, so
   * navigating away from a crashed page (rail, top bar, Back) renders the next page normally
   * instead of leaving the error screen up. */
  resetKey: string;
  /** 'page' sits inside the shell's content area, which keeps the top bar and rail working.
   * 'app' is the outermost net around every route - it catches what the shell itself could
   * not (a page that throws before rendering SectionLayout, a chunk that failed to download)
   * and fills the window, since there is no shell around it. */
  variant?: 'page' | 'app';
  children: ReactNode;
}

interface PageErrorBoundaryState {
  error: unknown;
  hasError: boolean;
  resetKey: string;
}

/** Checklist R3: one crashing page shows "This page failed" plus the error, never a blank
 * screen. React has no hook for this, hence the class. */
export class PageErrorBoundary extends Component<PageErrorBoundaryProps, PageErrorBoundaryState> {
  state: PageErrorBoundaryState = { error: null, hasError: false, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<PageErrorBoundaryState> {
    return { error, hasError: true };
  }

  static getDerivedStateFromProps(props: PageErrorBoundaryProps, state: PageErrorBoundaryState): Partial<PageErrorBoundaryState> | null {
    if (props.resetKey === state.resetKey) return null;
    return { resetKey: props.resetKey, error: null, hasError: false };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('[PageErrorBoundary] page crashed', error, info.componentStack);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <PageErrorFallback
        error={this.state.error}
        variant={this.props.variant ?? 'page'}
        onRetry={() => this.setState({ error: null, hasError: false })}
      />
    );
  }
}

function PageErrorFallback({ error, variant, onRetry }: { error: unknown; variant: 'page' | 'app'; onRetry: () => void }) {
  const navigate = useNavigate();
  const chunk = isChunkLoadError(error);
  const message = describeError(error);
  const stack = error instanceof Error ? error.stack : undefined;

  return (
    <Box
      role="alert"
      sx={
        variant === 'app'
          ? { minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', p: 3, bgcolor: 'background.default' }
          : { py: 4, display: 'flex', justifyContent: 'center' }
      }
    >
      <Paper variant="outlined" sx={{ p: 4, maxWidth: su(640), width: '100%', borderRadius: 3 }}>
        <Stack spacing={2}>
          <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
            {chunk ? <CloudOffIcon color="warning" sx={{ fontSize: su(36) }} /> : <ErrorOutlineIcon color="error" sx={{ fontSize: su(36) }} />}
            <Typography variant="h5" component="h1" sx={{ fontWeight: 700 }}>
              {chunk ? 'This page could not be loaded' : 'This page failed'}
            </Typography>
          </Stack>
          <Typography variant="body2" color="text.secondary">
            {chunk
              ? 'Its code could not be downloaded - most often because the app was updated while this tab was open. Reloading picks up the new version.'
              : variant === 'page'
                ? 'Something on this page threw an error. The rest of the app still works - use the rail or the top bar, reload, or go to the dashboard.'
                : 'Something threw an error before the page could render. Reload, or go to the dashboard.'}
          </Typography>
          <Box
            component="pre"
            sx={{
              m: 0,
              p: 1.5,
              borderRadius: 1.5,
              bgcolor: 'action.hover',
              fontSize: '0.8rem',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              maxHeight: su(220),
              overflow: 'auto',
            }}
          >
            {message}
            {stack && !chunk ? `\n\n${stack.split('\n').slice(1, 8).join('\n')}` : ''}
          </Box>
          <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', gap: 1 }}>
            <Button variant="contained" startIcon={<RefreshIcon />} onClick={() => window.location.reload()}>
              Reload
            </Button>
            <Button variant="outlined" startIcon={<DashboardIcon />} onClick={() => navigate('/dashboard')}>
              Go to dashboard
            </Button>
            {!chunk && <Button onClick={onRetry}>Try again</Button>}
          </Stack>
        </Stack>
      </Paper>
    </Box>
  );
}
