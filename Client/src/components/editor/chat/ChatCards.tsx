/** The map chat's bubbles and the plan card (Plan/11 §5.4-5.5b, W19-W22), live.
 *
 * The plan card is the contract: it lists exactly the commands that will run. Its state is the
 * plan's `PlanPreview` (editor/core/chat/planPreview.ts) - Preview applies the ticked steps, each
 * row ticks ○ → ◌ → ✓ (ms) / ✕ as its step lands, unticking / re-rolling / editing a step replays
 * locally (no Claude call), and Keep makes the kept steps one undo step (or one each). The card
 * re-renders on the preview's own notifications only. */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonGroup from '@mui/material/ButtonGroup';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import LinearProgress from '@mui/material/LinearProgress';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { alpha, keyframes, type Theme } from '@mui/material/styles';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import CasinoOutlinedIcon from '@mui/icons-material/CasinoOutlined';
import CheckIcon from '@mui/icons-material/Check';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import CloseIcon from '@mui/icons-material/Close';
import WarningAmberOutlinedIcon from '@mui/icons-material/WarningAmberOutlined';
import ImageOutlinedIcon from '@mui/icons-material/ImageOutlined';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import RadioButtonUncheckedIcon from '@mui/icons-material/RadioButtonUnchecked';
import RemoveIcon from '@mui/icons-material/Remove';
import VerticalAlignTopIcon from '@mui/icons-material/VerticalAlignTop';
import type { PlanPreview, StepView } from '../../../editor/core/chat/planPreview';
import { useEditorUiStore } from '../../../store/useEditorUiStore';
import { su } from '../../../theme/uiScale';
import { useEditor, useEditorVersion } from '../EditorContext';
import { useEditorKeymap } from '../editorKeymap';
import type { ChatSession } from './chatSession';
import { stepRangeText } from './chatState';
import { CHAT_REFINEMENTS } from './chatSuggestions';
import type { MapChatPlan, StoredChatMessage } from './mapChatProtocol';

export const CHAT_MONO = 'ui-monospace, SFMono-Regular, Consolas, monospace';

export type Tone = 'primary' | 'info' | 'success' | 'error' | 'warning';

export function Card({ tone, title, aside, children, testid, state }: { tone: Tone; title: ReactNode; aside?: ReactNode; children: ReactNode; testid: string; state?: string }) {
  return (
    <Box
      data-testid={testid}
      data-state={state}
      sx={{
        border: 1,
        borderColor: (t: Theme) => alpha(t.palette[tone].main, 0.35),
        borderLeft: (t: Theme) => `${su(3)}px solid ${t.palette[tone].main}`,
        borderRadius: 1.5,
        bgcolor: (t: Theme) => alpha(t.palette[tone].main, t.palette.mode === 'dark' ? 0.07 : 0.045),
        overflow: 'hidden',
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1.25, pt: 0.75, pb: 0.5 }}>
        <Typography component="div" sx={{ flex: 1, minWidth: 0, fontSize: su(11), fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: `${tone}.main`, lineHeight: 1.4 }}>
          {title}
        </Typography>
        {aside}
      </Box>
      <Box sx={{ px: 1.25, pb: 1 }}>{children}</Box>
    </Box>
  );
}

export function Mono({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <Box component="span" title={title} sx={{ fontFamily: CHAT_MONO, fontSize: su(11), color: 'text.secondary', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
      {children}
    </Box>
  );
}

const textBtn = { textTransform: 'none', fontSize: su(12), minWidth: 0 } as const;

// ------------------------------------------------------------------ bubbles

function Bubble({ side, children, testid }: { side: 'user' | 'reply'; children: ReactNode; testid: string }) {
  const user = side === 'user';
  return (
    <Box data-testid={testid} sx={{ display: 'flex', flexDirection: 'column', alignItems: user ? 'flex-end' : 'flex-start', gap: 0.25 }}>
      <Box
        sx={{
          maxWidth: '88%',
          minWidth: 0,
          px: 1.25,
          py: 0.75,
          borderRadius: 2,
          borderTopRightRadius: user ? su(4) : undefined,
          borderTopLeftRadius: user ? undefined : su(4),
          bgcolor: (t: Theme) => (user ? alpha(t.palette.primary.main, t.palette.mode === 'dark' ? 0.22 : 0.12) : t.palette.action.hover),
          border: 1,
          borderColor: 'editor.chromeBorder',
        }}
      >
        {children}
      </Box>
      {!user && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, px: 0.5 }}>
          <AutoAwesomeIcon sx={{ fontSize: su(11), color: 'primary.main' }} />
          <Typography sx={{ fontSize: su(11), color: 'text.disabled' }}>Map chat</Typography>
        </Box>
      )}
    </Box>
  );
}

const ROLE_NAMES: Record<string, string> = { sketch: 'Sketch', reference: 'Reference', mood: 'Mood', view: 'Map view' };

function BodyText({ text }: { text: string }) {
  return <Typography sx={{ fontSize: su(13), whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{text}</Typography>;
}

export function UserBubble({ message, thumbs }: { message: StoredChatMessage; thumbs: Map<string, string> }) {
  return (
    <Bubble side="user" testid="chat-message-user">
      {!!message.images?.length && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mb: message.text ? 0.5 : 0 }}>
          {message.images.map((img) => {
            const url = thumbs.get(img.id);
            return (
              <Box key={img.id} data-testid="chat-message-image" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
                {url ? (
                  <Box component="img" src={url} alt={img.name} sx={{ width: su(40), height: su(40), objectFit: 'cover', borderRadius: 1, border: 1, borderColor: 'editor.chromeBorder' }} />
                ) : (
                  <Box sx={{ width: su(40), height: su(40), borderRadius: 1, display: 'grid', placeItems: 'center', bgcolor: 'atlas.parchment', border: 1, borderColor: 'editor.chromeBorder' }}>
                    <ImageOutlinedIcon sx={{ fontSize: su(20), color: 'text.secondary' }} />
                  </Box>
                )}
                <Box sx={{ minWidth: 0 }}>
                  <Typography noWrap sx={{ fontSize: su(12), maxWidth: su(160) }}>
                    {img.name}
                  </Typography>
                  <Typography sx={{ fontSize: su(11), color: 'text.secondary' }}>{ROLE_NAMES[img.role] ?? img.role}</Typography>
                </Box>
              </Box>
            );
          })}
        </Box>
      )}
      {message.text && <BodyText text={message.text} />}
    </Bubble>
  );
}

export function AssistantBubble({ text }: { text: string }) {
  return (
    <Bubble side="reply" testid="chat-message-assistant">
      <BodyText text={text} />
    </Bubble>
  );
}

const shimmer = keyframes`
  0% { background-position: 100% 0; }
  100% { background-position: 0 0; }
`;

/** A turn in flight (§5.8 "Thinking"): the shimmer line is the backend's own words ("Reading your
 * sketch…"), the streamed reply under it, and Stop. The shimmer means "waiting on Claude" - it
 * never pretends to measure progress. */
export function ThinkingBubble({ line, text, onStop }: { line: string; text: string; onStop: () => void }) {
  return (
    <Box data-testid="chat-thinking" sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.25 }}>
      <Box sx={{ maxWidth: '88%', minWidth: su(160), px: 1.25, py: 0.75, borderRadius: 2, borderTopLeftRadius: su(4), bgcolor: 'action.hover', border: 1, borderColor: 'editor.chromeBorder' }}>
        {text && <BodyText text={text} />}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: text ? 0.5 : 0 }}>
          <Typography
            data-testid="chat-thinking-line"
            sx={{
              flex: 1,
              fontSize: su(12),
              fontStyle: 'italic',
              color: 'transparent',
              backgroundImage: (t: Theme) => `linear-gradient(90deg, ${t.palette.text.secondary} 0%, ${t.palette.text.secondary} 40%, ${t.palette.primary.main} 50%, ${t.palette.text.secondary} 60%, ${t.palette.text.secondary} 100%)`,
              backgroundSize: '300% 100%',
              backgroundClip: 'text',
              WebkitBackgroundClip: 'text',
              animation: `${shimmer} 1.8s linear infinite`,
              '@media (prefers-reduced-motion: reduce)': { animation: 'none', color: 'text.secondary', backgroundImage: 'none' },
            }}
          >
            {line}
          </Typography>
          <Button size="small" onClick={onStop} data-testid="chat-stop" sx={{ ...textBtn, py: 0 }}>
            Stop
          </Button>
        </Box>
      </Box>
    </Box>
  );
}

// ------------------------------------------------------------------ the plan card

function usePreview(p: PlanPreview | null): number {
  return useSyncExternalStore(
    (cb) => (p ? p.subscribe(cb) : () => undefined),
    () => (p ? p.version : -1),
  );
}

const commandsText = (step: StepView) => {
  const counts = new Map<string, number>();
  for (const c of step.commands) counts.set(c.name, (counts.get(c.name) ?? 0) + 1);
  return [...counts].map(([n, k]) => (k > 1 ? `${n} ×${k}` : n)).join(' · ');
};

/** A seed on the step, shown like W19's "seed 4417". */
const seedOf = (step: StepView): number | null => {
  for (const c of step.commands) {
    const s = (c.args as Record<string, unknown> | undefined)?.seed;
    if (typeof s === 'number') return s;
  }
  return null;
};

function StateIcon({ step }: { step: StepView }) {
  const sz = su(14);
  switch (step.state) {
    case 'done':
      return <CheckIcon aria-label="done" sx={{ fontSize: sz, color: 'success.main' }} />;
    case 'running':
      return <CircularProgress aria-label="running" size={sz - 2} thickness={5} color="info" />;
    case 'failed':
      return <CloseIcon aria-label="failed" sx={{ fontSize: sz, color: 'error.main' }} />;
    case 'skipped':
    case 'unticked':
      return <RemoveIcon aria-label={step.state} sx={{ fontSize: sz, color: 'text.disabled' }} />;
    default:
      return <RadioButtonUncheckedIcon aria-label="pending" sx={{ fontSize: sz - 2, color: 'text.disabled' }} />;
  }
}

/** One command's arguments as JSON, applied on blur (§5.4: change a seed, a density or a name). */
function ArgsField({ value, disabled, onApply, testid }: { value: Record<string, unknown> | undefined; disabled: boolean; onApply: (args: Record<string, unknown>) => void; testid: string }) {
  const text = JSON.stringify(value ?? {}, null, 1);
  const [draft, setDraft] = useState(text);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setDraft(text), [text]);
  return (
    <Box>
      <InputBase
        value={draft}
        multiline
        minRows={1}
        maxRows={10}
        disabled={disabled}
        onChange={(e) => {
          setDraft(e.target.value);
          setError(null);
        }}
        onBlur={() => {
          if (draft === text) return;
          try {
            const v: unknown = JSON.parse(draft || '{}');
            if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Arguments are an object: { "name": value }');
            onApply(v as Record<string, unknown>);
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          }
        }}
        inputProps={{ 'data-testid': testid, 'aria-label': 'Arguments (JSON)', spellCheck: false }}
        sx={{ width: '100%', fontFamily: CHAT_MONO, fontSize: su(11), px: 0.75, py: 0.25, borderRadius: 1, border: 1, borderColor: error ? 'error.main' : 'editor.chromeBorder', bgcolor: 'background.paper' }}
      />
      {error && <Typography sx={{ fontSize: su(11), color: 'error.main' }}>{error}</Typography>}
    </Box>
  );
}

type Pending = { index: number; kind: 'untick' | 'reroll'; dependents: number[] };

/** Plan 12 S1: one calm line under a step - out of the request (warning) or not allowed (blocked). */
function ScopeNote({ text, tone, testid }: { text: string; tone: 'warning' | 'blocked'; testid: string }) {
  const Icon = tone === 'blocked' ? LockOutlinedIcon : WarningAmberOutlinedIcon;
  return (
    <Box data-testid={testid} sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5, minWidth: 0, mt: 0.125 }}>
      <Icon sx={{ fontSize: su(12), mt: `${su(1.5)}px`, flex: '0 0 auto', color: tone === 'blocked' ? 'text.secondary' : 'warning.main' }} />
      <Typography sx={{ fontSize: su(11), lineHeight: 1.4, color: tone === 'blocked' ? 'text.secondary' : 'warning.main', wordBreak: 'break-word' }}>{text}</Typography>
    </Box>
  );
}

function StepRow({ preview, step, open, onToggleOpen, onAsk }: { preview: PlanPreview; step: StepView; open: boolean; onToggleOpen: () => void; onAsk: (p: Pending | null) => void }) {
  const status = preview.status;
  const busy = status === 'applying';
  const settled = status === 'kept' || status === 'discarded';
  const i = step.index;
  const seed = seedOf(step);
  const previewing = status === 'previewing';
  const dependents = () => (previewing ? preview.dependentsOf(i) : []);
  // Plan 12 S1: a blocked step (Protect land, a locked layer) can't be ticked; a ticked one that
  // became blocked can still be unticked.
  const blockedTick = !!step.blocked && !step.ticked;
  return (
    <Box data-testid={`plan-step-${i}`} data-state={step.state} data-ticked={step.ticked} data-blocked={step.blocked ? 'true' : undefined} data-scope-warning={step.scopeWarning ? 'true' : undefined}>
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: `${su(22)}px ${su(16)}px minmax(0,1fr) auto`,
          alignItems: 'center',
          columnGap: 0.5,
          minHeight: su(32),
          opacity: step.ticked ? 1 : 0.55,
        }}
      >
        <Tooltip disableInteractive title={blockedTick ? step.blocked! : ''}>
          <span style={{ display: 'inline-flex' }}>
            <Checkbox
              size="small"
              checked={step.ticked}
              disabled={busy || settled || blockedTick}
              {...(blockedTick ? { icon: <LockOutlinedIcon /> } : {})}
              onChange={(_, on) => {
                const deps = on ? [] : dependents();
                if (!on && deps.length) onAsk({ index: i, kind: 'untick', dependents: deps });
                else preview.setTicked(i, on);
              }}
              slotProps={{ input: { 'aria-label': blockedTick ? `Step ${i + 1} is blocked: ${step.blocked}` : `Include step ${i + 1}`, ...({ 'data-testid': `chat-step-tick-${i}` } as object) } }}
              sx={{ p: 0, '& .MuiSvgIcon-root': { fontSize: su(18) } }}
            />
          </span>
        </Tooltip>
        <Box sx={{ display: 'grid', placeItems: 'center' }}>
          {step.state === 'pending' && status === 'ready' ? (
            <Typography sx={{ fontSize: su(11), color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}>{i + 1}</Typography>
          ) : (
            <StateIcon step={step} />
          )}
        </Box>
        <Box sx={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <Typography noWrap title={step.label} sx={{ fontSize: su(13), lineHeight: 1.3, textDecoration: step.ticked ? 'none' : 'line-through' }}>
            {step.label}
          </Typography>
          <Box sx={{ display: 'flex', gap: 0.75, minWidth: 0 }}>
            <Mono title={commandsText(step)}>{commandsText(step)}</Mono>
            {seed !== null && <Mono>seed {seed}</Mono>}
          </Box>
          {!!step.effects && (
            <Typography noWrap data-testid={`plan-step-effects-${i}`} title={`Will change: ${step.effects}`} sx={{ fontSize: su(11), color: 'text.secondary', lineHeight: 1.4 }}>
              Will change: {step.effects}
            </Typography>
          )}
          {step.scopeWarning && <ScopeNote testid={`plan-step-warning-${i}`} tone="warning" text={step.scopeWarning} />}
          {step.blocked && <ScopeNote testid={`plan-step-blocked-${i}`} tone="blocked" text={step.blocked} />}
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
          {step.ms !== undefined && step.state === 'done' && <Mono>{step.ms < 1000 ? `${Math.round(step.ms)} ms` : `${(step.ms / 1000).toFixed(1)} s`}</Mono>}
          {step.rerollable && !settled && (
            <Tooltip disableInteractive title="Re-roll: a new seed for this step (no Claude call)">
              <span>
                <IconButton
                  size="small"
                  aria-label={`Re-roll step ${i + 1}`}
                  data-testid={`plan-step-reroll-${i}`}
                  disabled={busy || !step.ticked}
                  onClick={() => {
                    const deps = dependents();
                    if (deps.length) onAsk({ index: i, kind: 'reroll', dependents: deps });
                    else preview.reroll(i);
                  }}
                  sx={{ p: 0.25 }}
                >
                  <CasinoOutlinedIcon sx={{ fontSize: su(15) }} />
                </IconButton>
              </span>
            </Tooltip>
          )}
          {previewing && (
            <Tooltip disableInteractive title="Keep up to here: keep steps 1 to this one, drop the rest">
              <IconButton size="small" aria-label={`Keep up to step ${i + 1}`} data-testid={`plan-step-keep-to-${i}`} onClick={() => preview.keepUpTo(i)} sx={{ p: 0.25 }}>
                <VerticalAlignTopIcon sx={{ fontSize: su(15) }} />
              </IconButton>
            </Tooltip>
          )}
          <Tooltip disableInteractive title={open ? 'Hide the arguments' : 'Show and change the arguments'}>
            <IconButton size="small" aria-label={`Arguments of step ${i + 1}`} aria-expanded={open} data-testid={`plan-step-expand-${i}`} onClick={onToggleOpen} sx={{ p: 0.25 }}>
              <ChevronRightIcon sx={{ fontSize: su(15), transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 120ms' }} />
            </IconButton>
          </Tooltip>
        </Box>
      </Box>
      {step.error && (
        <Typography sx={{ pl: `${su(44)}px`, fontFamily: CHAT_MONO, fontSize: su(11), color: 'error.main', wordBreak: 'break-word' }}>{step.error}</Typography>
      )}
      {open && (
        <Box sx={{ pl: `${su(44)}px`, pr: 0.5, pb: 0.75, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          {preview.plan.steps[i]?.note && <Typography sx={{ fontSize: su(12), color: 'text.secondary', fontStyle: 'italic' }}>{preview.plan.steps[i].note}</Typography>}
          {step.commands.map((c, ci) => (
            <Box key={ci}>
              <Mono>{c.name}</Mono>
              <ArgsField value={c.args} disabled={busy || settled} testid={`plan-step-args-${i}-${ci}`} onApply={(args) => preview.setArgs(i, ci, args)} />
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
}

/** §5.5b: "Steps 3-9 use this land; they will be re-run" - asked before an early step changes. */
function DependencyWarning({ pending, onOk, onCancel }: { pending: Pending; onOk: () => void; onCancel: () => void }) {
  return (
    <Box
      data-testid={`plan-step-deps-${pending.index}`}
      sx={{ my: 0.5, px: 1, py: 0.75, borderRadius: 1, border: 1, borderColor: (t: Theme) => alpha(t.palette.warning.main, 0.5), bgcolor: (t: Theme) => alpha(t.palette.warning.main, 0.08) }}
    >
      <Typography sx={{ fontSize: su(12) }}>
        {stepRangeText(pending.dependents)} use{pending.dependents.length === 1 ? 's' : ''} what step {pending.index + 1} makes; {pending.dependents.length === 1 ? 'it' : 'they'} will be re-run.
      </Typography>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 0.5, mt: 0.25 }}>
        <Button size="small" onClick={onCancel} sx={textBtn}>
          Cancel
        </Button>
        <Button size="small" variant="outlined" color="warning" onClick={onOk} data-testid="plan-step-deps-ok" sx={textBtn}>
          {pending.kind === 'reroll' ? 'Re-roll and re-run' : 'Untick and re-run'}
        </Button>
      </Box>
    </Box>
  );
}

const totalSeconds = (steps: StepView[]) => steps.reduce((s, x) => s + (x.state === 'done' ? (x.ms ?? 0) : 0), 0) / 1000;

/** W21: applied, one undo step (or one per step), Undo while it is still the newest, refinements. */
function AppliedBox({ plan, steps, separate, onRefine }: { plan: MapChatPlan; steps: StepView[]; separate: boolean; onRefine: (text: string) => void }) {
  const editor = useEditor();
  useEditorVersion();
  const undoKey = useEditorKeymap().keyFor('edit.undo');
  const kept = steps.filter((s) => s.ticked && s.state === 'done').length;
  const count = separate ? kept : 1;
  const h = editor.history.snapshot();
  const sources = (h as { sources?: Array<string | undefined> }).sources ?? [];
  let ours = h.cursor >= count && count > 0;
  for (let k = 1; ours && k <= count; k++) ours = sources[h.cursor - k] === 'chat';
  const label = `Map chat: ${plan.title}`;
  return (
    <Box data-testid="plan-applied" sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <Typography sx={{ flex: 1, minWidth: su(160), fontSize: su(12), color: 'text.secondary' }}>
          {separate ? `${kept} undo steps, one per step` : `One undo step: “${label}”`}
          {undoKey ? ` · ${undoKey}` : ''}
        </Typography>
        <Tooltip title={ours ? (separate ? `Undo all ${count} steps` : `Undo “${label}”`) : 'Other changes came after it - use History to go back'}>
          <span>
            <Button
              size="small"
              variant="outlined"
              disabled={!ours}
              data-testid="plan-undo"
              onClick={() => {
                void (async () => {
                  for (let k = 0; k < count; k++) await editor.undo();
                })();
              }}
              sx={textBtn}
            >
              Undo
            </Button>
          </span>
        </Tooltip>
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }}>
        <Typography sx={{ fontSize: su(12), color: 'text.secondary', mr: 0.25 }}>Want changes?</Typography>
        {CHAT_REFINEMENTS.map((r) => (
          <Chip key={r} size="small" label={r} variant="outlined" data-testid="chat-refinement" onClick={() => onRefine(r)} sx={{ fontSize: su(11), height: su(22) }} />
        ))}
      </Box>
    </Box>
  );
}

/** W22: a step failed; the steps before it were rolled back. */
function FailedBox({ preview, steps, onEdit }: { preview: PlanPreview; steps: StepView[]; onEdit: (i: number) => void }) {
  const i = preview.failedStep ?? steps.findIndex((s) => s.state === 'failed');
  const step = i >= 0 ? steps[i] : undefined;
  return (
    <Box data-testid="plan-failed" sx={{ mt: 0.5, px: 1, py: 0.75, borderRadius: 1, border: 1, borderColor: (t: Theme) => alpha(t.palette.error.main, 0.45), bgcolor: (t: Theme) => alpha(t.palette.error.main, 0.06) }}>
      <Typography sx={{ fontSize: su(12), fontWeight: 600, color: 'error.main' }}>
        Stopped at step {i + 1} · nothing was changed
      </Typography>
      {step && <Typography sx={{ fontSize: su(13) }}>{step.label}</Typography>}
      <Typography sx={{ fontFamily: CHAT_MONO, fontSize: su(11), color: 'error.main', wordBreak: 'break-word' }}>{step?.error ?? preview.error ?? 'The step failed.'}</Typography>
      <Typography sx={{ fontSize: su(12), color: 'text.secondary', mt: 0.25 }}>Change its arguments, skip it, or try again. You can also ask the chat for a different plan.</Typography>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 0.5, mt: 0.5, flexWrap: 'wrap' }}>
        <Button size="small" onClick={() => onEdit(i)} data-testid="plan-failed-edit" sx={textBtn}>
          Edit step {i + 1}
        </Button>
        <Button size="small" onClick={() => preview.skipFailed()} data-testid="plan-failed-skip" sx={textBtn}>
          Skip it and apply the rest
        </Button>
        <Button size="small" variant="outlined" onClick={() => preview.retry()} data-testid="plan-failed-retry" sx={textBtn}>
          Retry
        </Button>
      </Box>
    </Box>
  );
}

function KeepButton({ onKeep }: { onKeep: (separate: boolean) => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <ButtonGroup size="small" variant="contained" disableElevation>
        <Button data-testid="plan-keep" onClick={() => onKeep(false)} sx={textBtn}>
          Keep
        </Button>
        <Button aria-label="Keep options" aria-haspopup="menu" data-testid="plan-keep-menu" onClick={(e) => setAnchor(e.currentTarget)} sx={{ px: 0.25, minWidth: 0 }}>
          <ArrowDropDownIcon sx={{ fontSize: su(18) }} />
        </Button>
      </ButtonGroup>
      <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)}>
        <MenuItem
          data-testid="plan-keep-one"
          onClick={() => {
            setAnchor(null);
            onKeep(false);
          }}
        >
          <ListItemText primary="Keep as one step" secondary="One Ctrl+Z takes the whole plan back" />
        </MenuItem>
        <MenuItem
          data-testid="plan-keep-separate"
          onClick={() => {
            setAnchor(null);
            onKeep(true);
          }}
        >
          <ListItemText primary="Keep as separate steps" secondary="One undo step per plan step" />
        </MenuItem>
      </Menu>
    </>
  );
}

const OUTCOME_TEXT: Record<string, string> = { kept: 'Kept earlier', 'kept-separate': 'Kept earlier, one undo step per step', discarded: 'Discarded earlier' };

/** W19-W22: the plan, live. */
export function PlanCard({ plan, outcome, session }: { plan: MapChatPlan; outcome?: StoredChatMessage['outcome']; session: ChatSession }) {
  const preview = session.previewFor(plan);
  usePreview(preview);
  // Plan 12 S1: a step's "blocked" is read live - re-render when Protect land is switched.
  useEditorUiStore((s) => s.chatProtectLand);
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const [pending, setPending] = useState<Pending | null>(null);
  if (!preview) return null;
  const status = preview.status;
  const steps = preview.steps();
  const ticked = steps.filter((s) => s.ticked).length;
  const doneCount = steps.filter((s) => s.ticked && s.state === 'done').length;
  const running = steps.findIndex((s) => s.state === 'running');
  const summary = preview.effectsSummary();
  const warned = steps.filter((s) => !s.ticked && (s.scopeWarning || s.blocked)).length;
  const toggleOpen = (i: number) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(i)) n.delete(i);
      else n.add(i);
      return n;
    });
  const confirmPending = () => {
    if (!pending) return;
    if (pending.kind === 'untick') preview.setTicked(pending.index, false);
    else preview.reroll(pending.index);
    setPending(null);
  };
  const separate = outcome?.action === 'kept-separate';
  const tone: Tone = status === 'failed' ? 'error' : status === 'kept' ? 'success' : status === 'previewing' ? 'warning' : status === 'applying' ? 'info' : 'primary';
  const title =
    status === 'applying'
      ? `Applying · step ${Math.max(1, running + 1)} of ${steps.length}`
      : status === 'previewing'
        ? `Previewing · ${plan.title}`
        : status === 'kept'
          ? `Applied · ${plan.title} · ${doneCount} step${doneCount === 1 ? '' : 's'} · ${totalSeconds(steps).toFixed(1)} s`
          : `Plan · ${plan.title} · ${steps.length} step${steps.length === 1 ? '' : 's'}`;
  const pct = steps.length ? Math.round((steps.filter((s) => s.state === 'done' || s.state === 'skipped').length / Math.max(1, ticked)) * 100) : 0;
  return (
    <Card
      tone={tone}
      testid="plan-card"
      state={status}
      title={title}
      aside={
        status === 'applying' ? (
          <Button size="small" onClick={() => preview.stop()} data-testid="plan-stop" sx={{ ...textBtn, py: 0 }}>
            Stop
          </Button>
        ) : undefined
      }
    >
      {status === 'applying' && <LinearProgress variant="determinate" value={Math.min(100, pct)} color="info" sx={{ height: su(4), borderRadius: su(2), mb: 0.5 }} />}
      {summary !== undefined && (
        <Typography data-testid="plan-effects" sx={{ fontSize: su(12), color: 'text.secondary', mb: 0.25 }}>
          {summary ? `Will change: ${summary}` : ticked ? 'Changes nothing on the map' : 'No steps ticked'}
          {warned > 0 && ` · ${warned} step${warned === 1 ? '' : 's'} left off (see below)`}
        </Typography>
      )}
      <Box sx={{ display: 'flex', flexDirection: 'column' }}>
        {steps.map((s) => (
          <Box key={s.index}>
            <StepRow preview={preview} step={s} open={open.has(s.index)} onToggleOpen={() => toggleOpen(s.index)} onAsk={setPending} />
            {pending?.index === s.index && <DependencyWarning pending={pending} onOk={confirmPending} onCancel={() => setPending(null)} />}
          </Box>
        ))}
      </Box>
      {status === 'failed' && (
        <FailedBox
          preview={preview}
          steps={steps}
          onEdit={(i) => {
            if (i >= 0) setOpen((s) => new Set(s).add(i));
          }}
        />
      )}
      {status === 'kept' && <AppliedBox plan={plan} steps={steps} separate={separate} onRefine={(t) => session.replaceDraft(t)} />}
      {status === 'ready' && (
        <Typography sx={{ mt: 0.75, fontSize: su(12), color: 'text.secondary' }}>
          {outcome ? `${OUTCOME_TEXT[outcome.action] ?? 'Done earlier'} · ` : ''}
          {session.previewFirst ? 'Preview shows it on the map before anything is kept.' : 'Applies as ONE undo step:'} “Map chat: {plan.title}”
        </Typography>
      )}
      {(status === 'discarded' || status === 'stopped') && (
        <Typography data-testid="plan-discarded" sx={{ mt: 0.75, fontSize: su(12), color: 'text.secondary' }}>
          {status === 'stopped' ? 'Stopped - nothing was changed.' : 'Discarded - nothing was changed.'}
        </Typography>
      )}
      {status === 'previewing' && (
        <Typography sx={{ mt: 0.75, fontSize: su(12), color: 'text.secondary' }}>
          Untick, re-roll or edit a step - the map updates without asking Claude. {ticked} of {steps.length} steps on.
        </Typography>
      )}
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 0.75, mt: 0.75, flexWrap: 'wrap' }}>
        {(status === 'previewing' || status === 'failed') && (
          <Button size="small" onClick={() => session.discardPlan(plan)} data-testid="plan-discard" sx={textBtn}>
            Discard
          </Button>
        )}
        {status === 'previewing' && <KeepButton onKeep={(sep) => session.keepPlan(plan, sep)} />}
        {(status === 'ready' || status === 'discarded' || status === 'stopped') && (
          <Button size="small" variant={session.previewFirst ? 'outlined' : 'contained'} disabled={!ticked} onClick={() => session.applyPlan(plan)} data-testid="plan-preview" sx={textBtn}>
            {status === 'ready' ? (session.previewFirst ? 'Preview' : 'Apply') : session.previewFirst ? 'Preview again' : 'Apply again'}
          </Button>
        )}
      </Box>
    </Card>
  );
}
