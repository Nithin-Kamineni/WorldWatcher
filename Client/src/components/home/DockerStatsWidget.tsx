import { useEffect, useState } from 'react';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import CircularProgress from '@mui/material/CircularProgress';
import CloudDownloadIcon from '@mui/icons-material/CloudDownload';
import { WidgetCard } from './WidgetCard';
import { formatRelativeTime } from '../../utils/formatRelativeTime';
import { getDockerHubRepo } from '../../api/resources/external';
import type { ApiDockerHubRepo } from '../../api/types';
import { su } from '../../theme/uiScale';

const DOCKER_NAMESPACE = 'nihtin';
const DOCKER_REPOSITORY = 'worldwatcher';

type LoadState = { status: 'loading' } | { status: 'error' } | { status: 'ok'; data: ApiDockerHubRepo };

/** Fetched through the server's /external proxy (HM7): hub.docker.com sends no CORS header, so
 * a direct browser fetch could never succeed. */
export function DockerStatsWidget() {
  const [state, setState] = useState<LoadState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    getDockerHubRepo(DOCKER_NAMESPACE, DOCKER_REPOSITORY)
      .then((data) => {
        if (!cancelled) setState({ status: 'ok', data });
      })
      .catch((err) => {
        console.error('Failed to load Docker Hub stats', err);
        if (!cancelled) setState({ status: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <WidgetCard title="Docker Hub" icon={<CloudDownloadIcon fontSize="small" />}>
      {state.status === 'loading' && (
        <Stack sx={{ alignItems: 'center', justifyContent: 'center', height: '100%', py: 2 }}>
          <CircularProgress size={su(20)} />
        </Stack>
      )}
      {state.status === 'error' && (
        <Typography variant="body2" color="text.secondary">
          Docker Hub stats unavailable right now.
        </Typography>
      )}
      {state.status === 'ok' && (
        <Stack spacing={1.5}>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'baseline' }}>
            <Typography variant="h4" sx={{ fontWeight: 700 }}>
              {state.data.pull_count.toLocaleString()}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              pulls
            </Typography>
          </Stack>
          <Typography variant="caption" color="text.secondary">
            {DOCKER_NAMESPACE}/{DOCKER_REPOSITORY}
            {state.data.last_updated && ` · updated ${formatRelativeTime(Date.parse(state.data.last_updated))}`}
          </Typography>
        </Stack>
      )}
    </WidgetCard>
  );
}
