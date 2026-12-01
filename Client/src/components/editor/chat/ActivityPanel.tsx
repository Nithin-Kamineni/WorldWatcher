/** The map chat's Activity tab (Plan/11 §5.6, W24, closes ED1ba 5) - REAL in this phase.
 *
 * Every automated batch that ran on this map, newest first: the command palette, the desktop
 * bridge (AI agents), template recipes and, later, the map chat. The rows come from the map's
 * `ActivityLog` (editor/core/automation/activityLog.ts), which `CommandRegistry.runBatch` feeds.
 *
 * Cost: mounted only while the dock shows this tab. It re-renders when a batch lands (the log's
 * version) or when the newest history step changes (for "Undo") - never per frame. */
import { memo, useMemo, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DashboardCustomizeIcon from '@mui/icons-material/DashboardCustomize';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import PowerIcon from '@mui/icons-material/Power';
import SearchIcon from '@mui/icons-material/Search';
import type { SvgIconComponent } from '@mui/icons-material';
import type { Editor } from '../../../editor/core/Editor';
import {
  ACTIVITY_CAPACITY,
  ACTIVITY_SOURCE_KINDS,
  activityLogFor,
  entryCommandsJson,
  filterActivity,
  isLatestStep,
  type ActivityEntry,
  type ActivitySourceKind,
} from '../../../editor/core/automation/activityLog';
import { su } from '../../../theme/uiScale';
import { CHAT_MONO } from './ChatCards';
import type { ChatSession } from './chatSession';

const ACTIVITY_SOURCES: Record<ActivitySourceKind, { label: string; Icon: SvgIconComponent; hint: string }> = {
  chat: { label: 'Chat', Icon: AutoAwesomeIcon, hint: 'From the map chat' },
  palette: { label: 'Palette', Icon: SearchIcon, hint: 'From the command palette' },
  bridge: { label: 'Bridge', Icon: PowerIcon, hint: 'Via automation (the desktop bridge or a script)' },
  template: { label: 'Templates', Icon: DashboardCustomizeIcon, hint: "A template's recipe" },
};

function time(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? '' : 's'}`;
}

/** The newest history step as a string key, so "Undo" re-renders only when it moves. */
function useHistoryKey(editor: Editor): string {
  return useSyncExternalStore(
    (cb) => editor.history.subscribe(cb),
    () => {
      const h = editor.history.snapshot();
      return `${h.cursor}:${h.cursor ? h.times[h.cursor - 1] : 0}:${h.labels.length}`;
    },
  );
}

const ActivityRow = memo(function ActivityRow({ entry, latest, onUndo }: { entry: ActivityEntry; latest: boolean; onUndo: () => void }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const src = ACTIVITY_SOURCES[entry.kind];
  const count = entry.calls.length + entry.omittedCalls;
  const failedAt = entry.failedIndex !== undefined ? entry.calls[entry.failedIndex] : undefined;
  const json = open ? entryCommandsJson(entry) : '';
  const copy = () => {
    void navigator.clipboard?.writeText(entryCommandsJson(entry)).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };
  return (
    <Box data-testid="activity-row" data-source={entry.kind} data-ok={entry.ok ? 'true' : 'false'} sx={{ borderBottom: 1, borderColor: 'editor.chromeBorder' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minHeight: su(36), px: 1 }}>
        <IconButton size="small" aria-label={open ? 'Hide the commands' : 'Show the commands'} aria-expanded={open} data-testid="activity-expand" onClick={() => setOpen((o) => !o)} sx={{ p: 0.25 }}>
          {open ? <ExpandMoreIcon sx={{ fontSize: su(16) }} /> : <ChevronRightIcon sx={{ fontSize: su(16) }} />}
        </IconButton>
        <Tooltip title={new Date(entry.at).toLocaleString()}>
          <Typography sx={{ fontSize: su(11), color: 'text.secondary', fontVariantNumeric: 'tabular-nums', flex: '0 0 auto' }}>{time(entry.at)}</Typography>
        </Tooltip>
        <Tooltip title={src.hint}>
          <src.Icon sx={{ fontSize: su(14), color: entry.kind === 'chat' ? 'primary.main' : 'text.secondary', flex: '0 0 auto' }} />
        </Tooltip>
        <Typography noWrap sx={{ flex: 1, minWidth: 0, fontSize: su(13) }} title={entry.label} data-testid="activity-label">
          {entry.label}
          {entry.repeat > 1 && (
            <Box component="span" sx={{ ml: 0.5, color: 'text.secondary', fontSize: su(11) }}>
              ×{entry.repeat}
            </Box>
          )}
        </Typography>
        <Tooltip title={`${plural(count, 'command')} · ${entry.ms} ms${entry.steps ? ` · ${plural(entry.steps, 'undo step')}` : ''}`}>
          <Typography sx={{ fontSize: su(11), color: 'text.secondary', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{plural(count, 'cmd')}</Typography>
        </Tooltip>
        {entry.ok ? (
          <CheckIcon aria-label="Succeeded" sx={{ fontSize: su(15), color: 'success.main' }} />
        ) : (
          <CloseIcon aria-label="Failed" sx={{ fontSize: su(15), color: 'error.main' }} />
        )}
        {latest && (
          <Tooltip title="Undo this batch (it is the newest step)">
            <Button size="small" onClick={onUndo} data-testid="activity-undo" sx={{ minWidth: 0, py: 0, px: 0.75, textTransform: 'none', fontSize: su(12) }}>
              Undo
            </Button>
          </Tooltip>
        )}
      </Box>
      {!entry.ok && (
        <Typography data-testid="activity-failure" sx={{ px: 1, pl: `${su(36)}px`, pb: 0.75, fontSize: su(12), color: 'error.main', fontFamily: CHAT_MONO, wordBreak: 'break-word' }}>
          {entry.failedIndex !== undefined ? `failed at ${entry.failedIndex + 1}: ` : ''}
          {failedAt?.error ? `${failedAt.name}: ${failedAt.error}` : (entry.error ?? 'failed')}
          {entry.rolledBack ? ' · rolled back, nothing changed' : ''}
        </Typography>
      )}
      {open && (
        <Box sx={{ px: 1, pb: 1, pl: `${su(36)}px` }}>
          <Box sx={{ position: 'relative' }}>
            <Box
              component="pre"
              data-testid="activity-json"
              sx={{ m: 0, p: 1, pr: 4, maxHeight: su(320), overflow: 'auto', fontFamily: CHAT_MONO, fontSize: su(11), lineHeight: 1.45, borderRadius: 1, bgcolor: 'action.hover', border: 1, borderColor: 'editor.chromeBorder', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
            >
              {json}
            </Box>
            <Tooltip title={copied ? 'Copied' : 'Copy as a bridge batch (POST /automation/command)'}>
              <IconButton size="small" aria-label="Copy the commands as JSON" data-testid="activity-copy" onClick={copy} sx={{ position: 'absolute', top: su(4), right: su(4) }}>
                {copied ? <CheckIcon sx={{ fontSize: su(14) }} /> : <ContentCopyIcon sx={{ fontSize: su(14) }} />}
              </IconButton>
            </Tooltip>
          </Box>
          {entry.omittedCalls > 0 && <Typography sx={{ mt: 0.5, fontSize: su(11), color: 'text.secondary' }}>…and {entry.omittedCalls} more commands, not kept.</Typography>}
        </Box>
      )}
    </Box>
  );
});

export function ActivityPanel({ editor, session }: { editor: Editor; session: ChatSession }) {
  const log = activityLogFor(editor);
  useSyncExternalStore(
    (cb) => log.subscribe(cb),
    () => log.version,
  );
  useHistoryKey(editor);
  // A fresh list per render - and this renders once per batch (the log's version) or history step.
  const all = log.list();
  const kinds = useMemo(() => new Set(session.activityFilter), [session.activityFilter]);
  const rows = filterActivity(all, kinds);
  const snap = editor.history.snapshot();
  const counts: Record<ActivitySourceKind, number> = { chat: 0, palette: 0, bridge: 0, template: 0 };
  for (const e of all) counts[e.kind]++;

  const toggle = (k: ActivitySourceKind) => {
    const next = kinds.has(k) ? session.activityFilter.filter((x) => x !== k) : [...session.activityFilter, k];
    session.setActivityFilter(next);
  };

  return (
    <Box data-testid="activity-panel" sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', alignItems: 'center', px: 1, py: 0.75, borderBottom: 1, borderColor: 'editor.chromeBorder' }}>
        <Chip
          size="small"
          label="All"
          data-testid="activity-filter-all"
          color={kinds.size ? 'default' : 'primary'}
          variant={kinds.size ? 'outlined' : 'filled'}
          onClick={() => session.setActivityFilter([])}
          sx={{ height: su(24), fontSize: su(12) }}
        />
        {ACTIVITY_SOURCE_KINDS.map((k) => {
          const s = ACTIVITY_SOURCES[k];
          const on = kinds.has(k);
          return (
            <Tooltip key={k} title={s.hint}>
              <Chip
                size="small"
                icon={<s.Icon sx={{ fontSize: `${su(14)}px !important` }} />}
                label={counts[k] ? `${s.label} ${counts[k]}` : s.label}
                data-testid={`activity-filter-${k}`}
                aria-pressed={on}
                color={on ? 'primary' : 'default'}
                variant={on ? 'filled' : 'outlined'}
                onClick={() => toggle(k)}
                sx={{ height: su(24), fontSize: su(12) }}
              />
            </Tooltip>
          );
        })}
      </Box>
      <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
        {rows.map((e) => (
          <ActivityRow key={e.id} entry={e} latest={isLatestStep(e, snap)} onUndo={() => void editor.undo()} />
        ))}
        {!rows.length && (
          <Box data-testid="activity-empty" sx={{ px: 2, py: 3, textAlign: 'center' }}>
            <Typography sx={{ fontSize: su(13), color: 'text.secondary' }}>
              {all.length ? 'Nothing from these sources yet.' : 'Nothing automated on this map yet.'}
            </Typography>
            <Typography sx={{ mt: 0.5, fontSize: su(12), color: 'text.disabled' }}>
              Commands run from the palette, template recipes and the desktop bridge's batches appear here, newest first, with their arguments.
            </Typography>
          </Box>
        )}
      </Box>
      {all.length > 0 && (
        <Typography sx={{ px: 1, py: 0.5, fontSize: su(11), color: 'text.disabled', borderTop: 1, borderColor: 'editor.chromeBorder' }}>
          This session · the last {ACTIVITY_CAPACITY} batches on this map
        </Typography>
      )}
    </Box>
  );
}
