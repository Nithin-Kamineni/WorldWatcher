/** Publish to the Atlas (Phase 8, decided 8R) - the editor's chrome for editor/io/publisher.ts:
 *
 * - `usePublisher` (usePublisher.ts): the state machine.
 * - `PublishControls`: the top bar's status chip + Publish button (atlas maps only).
 * - `PublishProgressCard`: a small floating card with one bar per render pass (GM / player);
 *   unobtrusive - the editor stays usable while it runs.
 * - `LeavePublishOverlay`: "Publishing to the Atlas…" while leaving, with Skip. Only the GPU
 *   render + upload is waited for; the backend encodes on its own and the Atlas viewer swaps the
 *   picture over WS when it lands. */
import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import Paper from '@mui/material/Paper';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CloseIcon from '@mui/icons-material/Close';
import PublicIcon from '@mui/icons-material/Public';
import { PASS_LABEL } from '../../editor/io/publisher';
import type { Publisher, PublishRun } from './usePublisher';
import { su } from '../../theme/uiScale';

function ago(iso: string | null | undefined): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/** How published this map is, as one word and one colour (Plan/11 §3.7 item 6). */
const NEED_DOT: Record<string, { colour: string; word: string; why: string }> = {
  never: { colour: 'text.disabled', word: 'Not published', why: 'The Atlas shows nothing for this map until it is published.' },
  render: { colour: 'warning.main', word: 'Changed since you published', why: 'The Atlas still shows the last published map. Publishing also runs when you leave the editor.' },
  stamp: { colour: 'success.main', word: 'Published', why: 'Players and the Atlas see this map. Pins update live.' },
  current: { colour: 'success.main', word: 'Published', why: 'Players and the Atlas see this map. Pins update live.' },
  unknown: { colour: 'text.disabled', word: 'Checking…', why: 'Asking the server what the Atlas has.' },
};

/** The top bar's Publish split button (Plan/11 §3.7, W2): one button, with the state as a dot on
 * it rather than a separate chip that looked like a second button. `data-testid="publish-chip"`
 * became `data-need` on the button itself - the state is a property OF publishing, not a control.
 * The ▾ half is the map's whole output menu (the old Export + Export ▾ pair lives here now). */
export function PublishControls({ publisher, disabled, menu }: { publisher: Publisher; disabled?: string; menu?: ReactNode }) {
  if (!publisher.enabled) return null;
  const { need, state, run } = publisher;
  const running = !!run && !run.outcome && !run.error;
  const pct = Math.round((run?.progress?.progress ?? 0) * 100);
  const dot = NEED_DOT[need] ?? NEED_DOT.unknown;
  const label = running
    ? run?.progress?.passCount && run.progress.passCount > 1
      ? `Publishing ${run.progress.passIndex}/${run.progress.passCount}`
      : `Publishing ${pct}%`
    : 'Publish';
  const why = running ? 'Rendering the map for the Atlas.' : `${dot.why}${state?.gm?.at ? ` Last published ${ago(state.gm.at)}.` : ''}`;
  return (
    <Box sx={{ display: 'flex', alignItems: 'center' }}>
      <Tooltip title={disabled ?? `${why} Publish renders the GM map and, when anything is GM-only, the player map (Ctrl+Shift+E).`}>
        <span>
          <Button
            size="small"
            variant={need === 'render' || need === 'never' ? 'contained' : 'outlined'}
            color="primary"
            startIcon={running ? <CircularProgress size={su(12)} thickness={6} color="inherit" /> : <PublicIcon />}
            onClick={() => publisher.publish({ force: need === 'current' })}
            disabled={!!disabled || running}
            data-testid="publish-button"
            data-need={running ? 'publishing' : need}
            sx={{ whiteSpace: 'nowrap', ...(menu ? { borderTopRightRadius: 0, borderBottomRightRadius: 0 } : {}) }}
          >
            {!running && <Box component="span" aria-hidden sx={{ width: su(8), height: su(8), borderRadius: '50%', bgcolor: dot.colour, mr: 0.75, flex: '0 0 auto' }} />}
            {label}
          </Button>
        </span>
      </Tooltip>
      {menu}
    </Box>
  );
}

function PassRows({ run }: { run: PublishRun }) {
  const rows = run.passes;
  if (!rows.length) {
    return (
      <Box>
        <Typography variant="caption" color="text.secondary">
          {run.progress?.message ?? 'Starting…'}
        </Typography>
        <LinearProgress sx={{ mt: 0.5, height: `${su(4)}px`, borderRadius: `${su(2)}px` }} />
      </Box>
    );
  }
  return (
    <>
      {rows.map((r) => (
        <Box key={r.variant} data-testid={`publish-pass-${r.variant}`}>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1 }}>
            <Typography variant="caption" sx={{ fontWeight: 600 }}>
              {PASS_LABEL[r.variant]}
            </Typography>
            <Typography variant="caption" color="text.secondary" noWrap>
              {r.done ? 'Done' : r.message}
            </Typography>
          </Box>
          <LinearProgress
            variant="determinate"
            value={Math.round(r.progress * 100)}
            color={r.done ? 'success' : 'primary'}
            sx={{ mt: 0.25, height: `${su(4)}px`, borderRadius: `${su(2)}px` }}
          />
        </Box>
      ))}
    </>
  );
}

/** Floating progress for an explicit publish: bottom-right, over the canvas, never modal. */
export function PublishProgressCard({ publisher }: { publisher: Publisher }) {
  const run = publisher.run;
  if (!run || run.leaving) return null;
  const running = !run.outcome && !run.error;
  const outcome = run.outcome;
  const summary = outcome
    ? outcome.steps.some((s) => s.kind === 'render')
      ? `Published in ${(outcome.ms / 1000).toFixed(1)} s${outcome.steps.filter((s) => s.kind === 'render').length > 1 ? ' - GM and player maps' : ''}.`
      : 'Already up to date - nothing to render.'
    : null;
  return (
    <Paper
      elevation={6}
      data-testid="publish-card"
      data-state={running ? 'running' : run.error ? 'error' : 'done'}
      // Position is EditorCanvasChrome's (Plan/11 T7): this used to be pinned bottom-right on its
      // own and sat on the minimap for the whole of a publish.
      sx={{ width: '100%', p: 1.5, display: 'flex', flexDirection: 'column', gap: 1, borderRadius: `${su(8)}px` }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <PublicIcon fontSize="small" color={run.error ? 'error' : outcome ? 'success' : 'primary'} />
        <Typography variant="subtitle2" noWrap sx={{ flex: 1, minWidth: 0 }}>
          {running ? 'Publishing to the Atlas' : run.error ? 'Publish stopped' : 'Published'}
        </Typography>
        {running ? (
          <Button size="small" onClick={publisher.cancel}>
            Cancel
          </Button>
        ) : (
          <IconButton size="small" aria-label="Close" onClick={publisher.dismiss}>
            <CloseIcon fontSize="small" />
          </IconButton>
        )}
      </Box>
      {running && <PassRows run={run} />}
      {summary && (
        <Typography variant="caption" color="text.secondary" data-testid="publish-summary">
          {summary}
        </Typography>
      )}
      {run.error && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Typography variant="caption" color="error" sx={{ flex: 1 }}>
            {run.error}
          </Typography>
          <Button size="small" onClick={() => publisher.publish()}>
            Retry
          </Button>
        </Box>
      )}
    </Paper>
  );
}

/** Leaving the editor: a centred card over a dimmed editor while the publish uploads. */
export function LeavePublishOverlay({ publisher, onSkip }: { publisher: Publisher; onSkip: () => void }) {
  const run = publisher.run;
  if (!run?.leaving || run.outcome || run.error) return null;
  return (
    <Box
      data-testid="leave-publish"
      sx={{ position: 'fixed', inset: 0, zIndex: 1400, display: 'grid', placeItems: 'center', bgcolor: 'rgba(10, 12, 16, 0.45)', backdropFilter: 'blur(2px)' }}
    >
      <Paper elevation={12} sx={{ width: su(440), p: 2.5, display: 'flex', flexDirection: 'column', gap: 1.25, borderRadius: `${su(10)}px` }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <PublicIcon color="primary" />
          <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
            Publishing to the Atlas…
          </Typography>
        </Box>
        <Typography variant="body2" color="text.secondary">
          The map changed since it was last published. This takes a few seconds; the Atlas updates by itself when the server has finished.
        </Typography>
        <PassRows run={run} />
        <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button size="small" onClick={onSkip} data-testid="leave-publish-skip">
            Skip for now
          </Button>
        </Box>
      </Paper>
    </Box>
  );
}
