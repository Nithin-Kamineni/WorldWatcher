/** Plan 12 S2: "Shaping the world" - the world engine's progress card (Plan 12 preview 2).
 *
 * The map is open while the engine works, so this is a small glass card in the canvas chrome's
 * progress column (`EditorToasts`), not a blocking dialog: the overall % and the elapsed time, a
 * thin bar, then one row per named stage - done (check + time), running (spinner, + % for the
 * tile write), waiting (dimmed). Stop aborts the run (nothing is written until the land lands, so
 * a stop changes nothing); an error stays up until Dismiss. The state lives outside React in
 * `worldgenProgress.ts`; this only subscribes. */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import LinearProgress from '@mui/material/LinearProgress';
import Typography from '@mui/material/Typography';
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded';
import ErrorOutlineRoundedIcon from '@mui/icons-material/ErrorOutlineRounded';
import PublicIcon from '@mui/icons-material/Public';
import RadioButtonUncheckedRoundedIcon from '@mui/icons-material/RadioButtonUncheckedRounded';
import type { Editor } from '../../editor/core/Editor';
import {
  dismissProgress,
  onWorldgenProgress,
  overallFraction,
  worldgenProgressOf,
  type StageState,
  type WorldgenProgressState,
} from '../../editor/core/worldgen/worldgenProgress';
import { su } from '../../theme/uiScale';

const ICON = su(14);

function seconds(ms: number): string {
  const s = ms / 1000;
  return s < 10 ? `${s.toFixed(1)} s` : `${Math.round(s)} s`;
}

function elapsedLabel(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function useWorldgenProgress(editor: Editor): WorldgenProgressState | null {
  const subscribe = useCallback((l: () => void) => onWorldgenProgress(editor, l), [editor]);
  const snapshot = useCallback(() => worldgenProgressOf(editor), [editor]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** Re-render a few times a second while running, so the elapsed time moves between stage events. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(t);
  }, [active]);
  return now;
}

function StageRow({ stage }: { stage: StageState }) {
  const running = stage.state === 'running';
  const done = stage.state === 'done';
  const pct = running && stage.fraction > 0 ? `${Math.round(stage.fraction * 100)}%` : '';
  return (
    <Box
      data-testid={`worldgen-stage-${stage.id}`}
      data-state={stage.state}
      sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: su(22), opacity: stage.state === 'waiting' ? 0.5 : 1 }}
    >
      <Box sx={{ width: ICON, height: ICON, display: 'flex', alignItems: 'center', justifyContent: 'center', flex: '0 0 auto' }}>
        {done ? (
          <CheckCircleRoundedIcon color="success" sx={{ fontSize: ICON }} />
        ) : running ? (
          <CircularProgress size={su(12)} thickness={6} />
        ) : (
          <RadioButtonUncheckedRoundedIcon sx={{ fontSize: ICON, color: 'text.disabled' }} />
        )}
      </Box>
      <Typography variant="caption" noWrap sx={{ flex: 1, minWidth: 0, color: running ? 'text.primary' : 'text.secondary', fontWeight: running ? 600 : 400 }}>
        {stage.label}
      </Typography>
      <Typography variant="caption" sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums', flex: '0 0 auto' }}>
        {done ? seconds(stage.ms) : pct}
      </Typography>
    </Box>
  );
}

export function WorldgenProgressCard({ editor }: { editor: Editor }) {
  const state = useWorldgenProgress(editor);
  const running = !!state && state.ended === null;
  const now = useNow(running);
  // Freeze the clock at the end: the last stage event is the finish time.
  const [endedAt, setEndedAt] = useState<number | null>(null);
  useEffect(() => {
    setEndedAt(state && state.ended !== null ? Date.now() : null);
  }, [state]);
  // A stopped run clears itself. `finishProgress` schedules that too, but a late tile tick from the
  // pool can land after the stop and replace the state object, so its timer no longer matches -
  // this one keys on the run (startedAt), not on the object.
  const stoppedRun = state?.ended === 'cancelled' ? state.startedAt : null;
  useEffect(() => {
    if (stoppedRun === null) return undefined;
    const t = window.setTimeout(() => {
      const cur = worldgenProgressOf(editor);
      if (cur && cur.startedAt === stoppedRun && cur.ended === 'cancelled') dismissProgress(editor);
    }, 2000);
    return () => window.clearTimeout(t);
  }, [editor, stoppedRun]);
  if (!state) return null;

  const cancelled = state.ended === 'cancelled';
  const finished = state.ended === '';
  const error = state.ended !== null && !cancelled && !finished ? state.ended : null;
  const pct = Math.round((finished ? 1 : overallFraction(state)) * 100);
  const elapsed = (running ? now : (endedAt ?? now)) - state.startedAt;
  const status = running ? 'running' : finished ? 'done' : cancelled ? 'cancelled' : 'error';
  const title = running ? (state.titles?.running ?? 'Shaping the world') : finished ? (state.titles?.done ?? 'World shaped') : cancelled ? 'Stopped' : 'The world could not be made';

  return (
    <Box
      data-testid="worldgen-progress"
      data-state={status}
      role="status"
      aria-live="polite"
      sx={{
        width: '100%',
        p: 1.5,
        display: 'flex',
        flexDirection: 'column',
        gap: 1,
        borderRadius: `${su(10)}px`,
        bgcolor: 'editor.glass',
        backdropFilter: (t) => t.palette.editor.glassBlur,
        border: 1,
        borderColor: 'editor.glassBorder',
        boxShadow: (t) => t.palette.editor.glassShadow,
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        {error ? <ErrorOutlineRoundedIcon fontSize="small" color="error" /> : <PublicIcon fontSize="small" color={finished ? 'success' : cancelled ? 'disabled' : 'primary'} />}
        <Typography variant="subtitle2" noWrap sx={{ flex: 1, minWidth: 0 }}>
          {title}
        </Typography>
        {!error && !cancelled && (
          <Typography variant="caption" sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }} data-testid="worldgen-overall">
            {pct}% · {elapsedLabel(elapsed)}
          </Typography>
        )}
        {running && (
          <Button size="small" color="inherit" onClick={() => state.abort.abort()} data-testid="worldgen-stop" sx={{ minWidth: 0, ml: 0.5 }}>
            Stop
          </Button>
        )}
      </Box>

      {!error && !cancelled && (
        <LinearProgress
          variant="determinate"
          value={pct}
          color={finished ? 'success' : 'primary'}
          sx={{ height: `${su(3)}px`, borderRadius: `${su(2)}px`, bgcolor: 'editor.glassBorder' }}
        />
      )}

      {!error && !cancelled && (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
          {state.stages.map((s) => (
            <StageRow key={s.id} stage={s} />
          ))}
        </Box>
      )}

      {running && (
        <Typography variant="caption" sx={{ color: 'text.secondary', lineHeight: 1.4 }}>
          The map is open - look around while it works; the land appears when it&apos;s written.
        </Typography>
      )}

      {cancelled && (
        <Typography variant="caption" sx={{ color: 'text.secondary' }} data-testid="worldgen-cancelled">
          Stopped - nothing was changed.
        </Typography>
      )}

      {error && (
        <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
          <Typography variant="caption" color="error" sx={{ flex: 1, minWidth: 0, wordBreak: 'break-word' }} data-testid="worldgen-error">
            {error}
          </Typography>
          <Button size="small" color="inherit" onClick={() => dismissProgress(editor)} data-testid="worldgen-dismiss">
            Dismiss
          </Button>
        </Box>
      )}
    </Box>
  );
}
