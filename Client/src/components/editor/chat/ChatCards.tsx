/** The map chat's bubbles and cards (Plan/11 §5.4, W19-W22), drawn from the static sample.
 *
 * "Real, not faked" (CLAUDE.md): in this phase every card is a still picture of a state - no
 * timer, no spinner, no progress that moves. Each one carries an *Example* tag, its buttons are
 * disabled, and nothing here touches the map. UI9 feeds the same cards from a live plan. */
import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import LinearProgress from '@mui/material/LinearProgress';
import Typography from '@mui/material/Typography';
import { alpha, type Theme } from '@mui/material/styles';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import CheckIcon from '@mui/icons-material/Check';
import CheckBoxIcon from '@mui/icons-material/CheckBox';
import CheckBoxOutlineBlankIcon from '@mui/icons-material/CheckBoxOutlineBlank';
import CloseIcon from '@mui/icons-material/Close';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import HourglassTopIcon from '@mui/icons-material/HourglassTop';
import RadioButtonUncheckedIcon from '@mui/icons-material/RadioButtonUnchecked';
import GestureIcon from '@mui/icons-material/Gesture';
import { su } from '../../../theme/uiScale';
import type { SampleMessage, SamplePlanStep, SampleProgressStep } from './sampleConversation';

export const CHAT_MONO = 'ui-monospace, SFMono-Regular, Consolas, monospace';

type Tone = 'primary' | 'info' | 'success' | 'error';

/** The italic "Example" tag every sample bubble and card carries (W23). */
export function ExampleTag() {
  return (
    <Typography component="span" data-testid="chat-example-tag" sx={{ fontSize: su(11), fontStyle: 'italic', color: 'text.disabled', letterSpacing: '0.02em' }}>
      Example
    </Typography>
  );
}

function Card({ tone, title, aside, children, testid }: { tone: Tone; title: ReactNode; aside?: ReactNode; children: ReactNode; testid: string }) {
  return (
    <Box
      data-testid={testid}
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
        <ExampleTag />
      </Box>
      <Box sx={{ px: 1.25, pb: 1 }}>{children}</Box>
    </Box>
  );
}

function Mono({ children }: { children: ReactNode }) {
  return (
    <Box component="span" sx={{ fontFamily: CHAT_MONO, fontSize: su(11), color: 'text.secondary', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
      {children}
    </Box>
  );
}

function PlanRow({ step, n }: { step: SamplePlanStep; n: number }) {
  const Tick = step.included ? CheckBoxIcon : CheckBoxOutlineBlankIcon;
  return (
    <Box
      data-testid="chat-plan-step"
      sx={{ display: 'grid', gridTemplateColumns: `${su(18)}px ${su(18)}px minmax(0,1fr) auto ${su(14)}px`, alignItems: 'center', columnGap: 0.75, minHeight: su(30), opacity: step.included ? 1 : 0.55 }}
    >
      <Tick sx={{ fontSize: su(16), color: step.included ? 'primary.main' : 'text.disabled' }} />
      <Typography sx={{ fontSize: su(11), color: 'text.secondary', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{n}</Typography>
      <Box sx={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <Typography sx={{ fontSize: su(13), lineHeight: 1.3, textDecoration: step.included ? 'none' : 'line-through' }} noWrap>
          {step.label}
          {step.detail && (
            <Box component="span" sx={{ ml: 0.75, fontSize: su(11), color: 'text.secondary' }}>
              {step.detail}
            </Box>
          )}
        </Typography>
        <Mono>{step.commands}</Mono>
      </Box>
      <Box />
      <ChevronRightIcon sx={{ fontSize: su(14), color: 'text.disabled' }} />
    </Box>
  );
}

/** W19 / §5.4: the plan - the exact commands that would run, as one undo step. */
export function PlanCard({ title, estimate, steps }: { title: string; estimate: string; steps: SamplePlanStep[] }) {
  return (
    <Card tone="primary" testid="chat-plan-card" title={`Plan · ${title} · ${steps.length} steps · ${estimate}`}>
      <Box sx={{ display: 'flex', flexDirection: 'column' }}>
        {steps.map((s, i) => (
          <PlanRow key={i} step={s} n={i + 1} />
        ))}
      </Box>
      <Typography sx={{ mt: 0.75, fontSize: su(12), color: 'text.secondary' }}>
        Applies as ONE undo step: “Map chat: {title}”
      </Typography>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 0.75, mt: 0.75, flexWrap: 'wrap' }}>
        <Button size="small" disabled sx={{ textTransform: 'none' }}>
          Edit plan
        </Button>
        <Button size="small" variant="outlined" disabled sx={{ textTransform: 'none' }}>
          Preview
        </Button>
        <Button size="small" variant="contained" disabled sx={{ textTransform: 'none' }}>
          Apply
        </Button>
      </Box>
    </Card>
  );
}

function ProgressRow({ step, n }: { step: SampleProgressStep; n: number }) {
  const icon =
    step.state === 'done' ? (
      <CheckIcon sx={{ fontSize: su(14), color: 'success.main' }} />
    ) : step.state === 'running' ? (
      <HourglassTopIcon sx={{ fontSize: su(14), color: 'info.main' }} />
    ) : (
      <RadioButtonUncheckedIcon sx={{ fontSize: su(12), color: 'text.disabled' }} />
    );
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: `${su(16)}px ${su(18)}px minmax(0,1fr) auto`, alignItems: 'center', columnGap: 0.75, minHeight: su(26) }}>
      {icon}
      <Typography sx={{ fontSize: su(11), color: 'text.secondary', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{n}</Typography>
      <Typography noWrap sx={{ fontSize: su(13), color: step.state === 'pending' ? 'text.secondary' : 'text.primary' }}>
        {step.label}
      </Typography>
      <Mono>{step.state === 'done' ? `${step.ms} ms` : (step.detail ?? '')}</Mono>
    </Box>
  );
}

/** W20: a plan while it applies (a still of step 6 of 11 - nothing here moves). */
export function ApplyingCard({ step, total, steps }: { title: string; step: number; total: number; steps: SampleProgressStep[] }) {
  const pct = Math.round((step / total) * 100);
  return (
    <Card
      tone="info"
      testid="chat-applying-card"
      title={`Applying · step ${step} of ${total} · ${pct}%`}
      aside={
        <Button size="small" disabled sx={{ textTransform: 'none', minWidth: 0, py: 0 }}>
          Stop
        </Button>
      }
    >
      <LinearProgress variant="determinate" value={pct} color="info" sx={{ height: su(4), borderRadius: su(2), mb: 0.75 }} />
      {steps.map((s, i) => (
        <ProgressRow key={i} step={s} n={i + 1} />
      ))}
      {steps.length < total && <Typography sx={{ fontSize: su(12), color: 'text.disabled', pl: 0.5 }}>…</Typography>}
    </Card>
  );
}

/** W21: applied, one undo step, and the refinements offered next. */
export function DoneCard({ title, steps, seconds, refinements }: { title: string; steps: number; seconds: number; refinements: string[] }) {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
      <Card tone="success" testid="chat-done-card" title={`Applied · ${title} · ${steps} steps · ${seconds} s`}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <Typography sx={{ flex: 1, minWidth: su(160), fontSize: su(12), color: 'text.secondary' }}>One undo step: “Map chat: {title}”</Typography>
          <Button size="small" variant="outlined" disabled sx={{ textTransform: 'none' }}>
            Undo
          </Button>
          <Button size="small" disabled sx={{ textTransform: 'none' }} startIcon={<ChevronRightIcon />}>
            Steps
          </Button>
        </Box>
      </Card>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }}>
        <Typography sx={{ fontSize: su(12), color: 'text.secondary', mr: 0.5 }}>Want changes?</Typography>
        {refinements.map((r) => (
          <Chip key={r} size="small" label={r} variant="outlined" disabled />
        ))}
      </Box>
    </Box>
  );
}

/** W22: a step failed, so the whole plan was rolled back. */
export function ErrorCard({ step, label, message, hint, rolledBack }: { step: number; label: string; message: string; hint: string; rolledBack: number }) {
  return (
    <Card tone="error" testid="chat-error-card" title={`Stopped at step ${step} · nothing was changed`}>
      <Box sx={{ display: 'grid', gridTemplateColumns: `${su(16)}px ${su(18)}px minmax(0,1fr)`, columnGap: 0.75, alignItems: 'start' }}>
        <CloseIcon sx={{ fontSize: su(14), color: 'error.main', mt: 0.25 }} />
        <Typography sx={{ fontSize: su(11), color: 'text.secondary', textAlign: 'right', mt: 0.25 }}>{step}</Typography>
        <Box sx={{ minWidth: 0 }}>
          <Typography sx={{ fontSize: su(13) }}>{label}</Typography>
          <Typography sx={{ fontFamily: CHAT_MONO, fontSize: su(11), color: 'error.main', wordBreak: 'break-word' }}>{message}</Typography>
          <Typography sx={{ fontSize: su(12), color: 'text.secondary' }}>{hint}</Typography>
        </Box>
      </Box>
      <Typography sx={{ mt: 0.75, fontSize: su(12), color: 'text.secondary' }}>
        The {rolledBack} steps before it were rolled back.
      </Typography>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 0.75, mt: 0.75, flexWrap: 'wrap' }}>
        <Button size="small" disabled sx={{ textTransform: 'none' }}>
          Edit step {step}
        </Button>
        <Button size="small" disabled sx={{ textTransform: 'none' }}>
          Skip it and apply the rest
        </Button>
        <Button size="small" variant="outlined" disabled sx={{ textTransform: 'none' }}>
          Retry
        </Button>
      </Box>
    </Card>
  );
}

function Bubble({ side, children }: { side: 'user' | 'reply'; children: ReactNode }) {
  const user = side === 'user';
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: user ? 'flex-end' : 'flex-start', gap: 0.25 }}>
      <Box
        sx={{
          maxWidth: '88%',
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
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, px: 0.5 }}>
        {!user && <AutoAwesomeIcon sx={{ fontSize: su(11), color: 'primary.main' }} />}
        <ExampleTag />
      </Box>
    </Box>
  );
}

/** One message of the sample conversation. */
export function SampleMessageView({ m }: { m: SampleMessage }) {
  let body: ReactNode;
  switch (m.kind) {
    case 'user':
      body = (
        <Bubble side="user">
          {m.attachment && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mb: 0.5 }}>
              <Box sx={{ width: su(36), height: su(36), borderRadius: 1, display: 'grid', placeItems: 'center', bgcolor: 'atlas.parchment', border: 1, borderColor: 'editor.chromeBorder' }}>
                <GestureIcon sx={{ fontSize: su(20), color: 'text.secondary' }} />
              </Box>
              <Box sx={{ minWidth: 0 }}>
                <Typography noWrap sx={{ fontSize: su(12) }}>
                  {m.attachment.name}
                </Typography>
                <Typography sx={{ fontSize: su(11), color: 'text.secondary' }}>
                  {m.attachment.size} · {m.attachment.role}
                </Typography>
              </Box>
            </Box>
          )}
          <Typography sx={{ fontSize: su(13) }}>{m.text}</Typography>
        </Bubble>
      );
      break;
    case 'reply':
      body = (
        <Bubble side="reply">
          <Typography sx={{ fontSize: su(13) }}>{m.text}</Typography>
        </Bubble>
      );
      break;
    case 'plan':
      body = <PlanCard title={m.title} estimate={m.estimate} steps={m.steps} />;
      break;
    case 'applying':
      body = <ApplyingCard title={m.title} step={m.step} total={m.total} steps={m.steps} />;
      break;
    case 'done':
      body = <DoneCard title={m.title} steps={m.steps} seconds={m.seconds} refinements={m.refinements} />;
      break;
    case 'error':
      body = <ErrorCard step={m.step} label={m.label} message={m.message} hint={m.hint} rolledBack={m.rolledBack} />;
      break;
  }
  return <Box data-testid={`chat-sample-${m.kind}`}>{body}</Box>;
}
