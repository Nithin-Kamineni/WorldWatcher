import { useEffect, useState } from 'react';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import CircularProgress from '@mui/material/CircularProgress';
import Box from '@mui/material/Box';
import GitHubIcon from '@mui/icons-material/GitHub';
import StarIcon from '@mui/icons-material/StarBorder';
import ForkRightIcon from '@mui/icons-material/ForkRight';
import BugReportIcon from '@mui/icons-material/BugReport';
import { WidgetCard } from './WidgetCard';
import { formatRelativeTime } from '../../utils/formatRelativeTime';
import { getGithubRepo } from '../../api/resources/external';
import type { ApiGithubRepo } from '../../api/types';
import { su } from '../../theme/uiScale';

const GITHUB_OWNER = 'Nithin-Kamineni';
const GITHUB_REPO = 'WorldWatcher';

type RepoState = { status: 'loading' } | { status: 'error' } | { status: 'ok'; data: ApiGithubRepo };

/** Fetched through the server's /external proxy (HM7), which also handles GitHub's 404 on
 * /releases/latest for a repo with no release yet: it then reports the newest tag instead, so
 * the footer shows a version rather than nothing. */
export function GithubStatsWidget() {
  const [repoState, setRepoState] = useState<RepoState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    getGithubRepo(GITHUB_OWNER, GITHUB_REPO)
      .then((data) => {
        if (!cancelled) setRepoState({ status: 'ok', data });
      })
      .catch((err) => {
        console.error('Failed to load GitHub repo stats', err);
        if (!cancelled) setRepoState({ status: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const release = repoState.status === 'ok' ? repoState.data.release : null;

  return (
    <WidgetCard title="GitHub" icon={<GitHubIcon fontSize="small" />}>
      {repoState.status === 'loading' && (
        <Stack sx={{ alignItems: 'center', justifyContent: 'center', height: '100%', py: 2 }}>
          <CircularProgress size={su(20)} />
        </Stack>
      )}
      {repoState.status === 'error' && (
        <Typography variant="body2" color="text.secondary">
          GitHub stats unavailable right now.
        </Typography>
      )}
      {repoState.status === 'ok' && (
        <Stack spacing={1.5}>
          <Stack direction="row" spacing={2.5}>
            <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
              <StarIcon sx={{ fontSize: su(18), color: 'warning.main' }} />
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {repoState.data.stargazers_count}
              </Typography>
            </Stack>
            <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
              <ForkRightIcon sx={{ fontSize: su(18), color: 'text.secondary' }} />
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {repoState.data.forks_count}
              </Typography>
            </Stack>
            <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
              <BugReportIcon sx={{ fontSize: su(18), color: 'text.secondary' }} />
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {repoState.data.open_issues_count}
              </Typography>
            </Stack>
          </Stack>
          {repoState.data.pushed_at && (
            <Typography variant="caption" color="text.secondary">
              last commit {formatRelativeTime(Date.parse(repoState.data.pushed_at))}
            </Typography>
          )}

          <Box sx={{ pt: 1, borderTop: 1, borderColor: 'divider' }}>
            {release ? (
              <Typography variant="caption" color="text.secondary">
                Latest release {release.name || release.tag_name}
                {release.download_count > 0 && ` · ${release.download_count} downloads`}
              </Typography>
            ) : repoState.data.latest_tag ? (
              <Typography variant="caption" color="text.secondary">
                Latest tag {repoState.data.latest_tag} · no release published yet
              </Typography>
            ) : repoState.data.release_error ? (
              <Typography variant="caption" color="text.disabled">
                Release info unavailable
              </Typography>
            ) : (
              <Typography variant="caption" color="text.disabled">
                No releases or tags published yet
              </Typography>
            )}
          </Box>
        </Stack>
      )}
    </WidgetCard>
  );
}
