import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import TextField from '@mui/material/TextField';
import IconButton from '@mui/material/IconButton';
import Button from '@mui/material/Button';
import Tooltip from '@mui/material/Tooltip';
import CircularProgress from '@mui/material/CircularProgress';
import AddIcon from '@mui/icons-material/Add';
import RemoveIcon from '@mui/icons-material/Remove';
import CloseIcon from '@mui/icons-material/Close';
import EditIcon from '@mui/icons-material/Edit';
import CheckIcon from '@mui/icons-material/Check';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import AutoFixHighIcon from '@mui/icons-material/AutoFixHigh';
import * as creaturesApi from '../../../api/resources/creatures';
import {
  emptyTokenResources,
  RESOURCE_MAX,
  type TokenResourceCounter,
  type TokenResources,
} from '../../../types/token';
import { mergeResources, suggestResourcesFromCreature } from '../../../utils/creatureResources';
import { su } from '../../../theme/uiScale';

interface TokenResourcesEditorProps {
  resources: TokenResources | undefined;
  onChange: (resources: TokenResources | undefined) => void;
  /** When set, offers "From stat block" - see suggestResourcesFromCreature. */
  creatureId?: string;
}

const ORDINALS = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th'];
/** Above this many, a pool is shown as "- n/max +" rather than one pip per use. */
const MAX_PIPS = 10;

function clamp(n: number, max = RESOURCE_MAX): number {
  return Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n))) : 0;
}

/** A pool's remaining uses as pips: filled = available. Clicking a filled pip spends down to
 * it, clicking an empty one restores up to it - the same toggle the death-save boxes use. */
function UsePips({ current, max, onChange, label }: { current: number; max: number; onChange: (n: number) => void; label: string }) {
  if (max > MAX_PIPS) {
    return (
      <Stack direction="row" sx={{ alignItems: 'center' }}>
        <IconButton size="small" aria-label={`Spend ${label}`} disabled={current <= 0} onClick={() => onChange(current - 1)}>
          <RemoveIcon sx={{ fontSize: su(14) }} />
        </IconButton>
        <Typography variant="caption" sx={{ minWidth: su(34), textAlign: 'center' }}>
          {current}/{max}
        </Typography>
        <IconButton size="small" aria-label={`Restore ${label}`} disabled={current >= max} onClick={() => onChange(current + 1)}>
          <AddIcon sx={{ fontSize: su(14) }} />
        </IconButton>
      </Stack>
    );
  }
  return (
    <Stack direction="row" spacing={0.25} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
      {Array.from({ length: max }, (_, i) => {
        const filled = i < current;
        return (
          <Box
            key={i}
            component="button"
            type="button"
            aria-label={`${label}: ${filled ? 'spend' : 'restore'} use ${i + 1}`}
            onClick={() => onChange(filled ? i : i + 1)}
            sx={{
              width: su(12),
              height: su(12),
              p: 0,
              borderRadius: '50%',
              border: '1.5px solid',
              borderColor: 'primary.main',
              bgcolor: filled ? 'primary.main' : 'transparent',
              cursor: 'pointer',
            }}
          />
        );
      })}
    </Stack>
  );
}

function CounterRow({
  counter,
  editing,
  onChange,
  onRemove,
}: {
  counter: TokenResourceCounter;
  editing: boolean;
  onChange: (next: TokenResourceCounter) => void;
  onRemove: () => void;
}) {
  const [name, setName] = useState(counter.name);
  useEffect(() => setName(counter.name), [counter.name]);

  if (editing) {
    return (
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <TextField
          size="small"
          variant="standard"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            const trimmed = name.trim();
            if (trimmed && trimmed !== counter.name) onChange({ ...counter, name: trimmed });
            else setName(counter.name);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
          sx={{ flexGrow: 1 }}
        />
        <TextField
          type="number"
          size="small"
          variant="standard"
          label="Max"
          value={counter.max}
          onChange={(e) => {
            const max = clamp(Number(e.target.value));
            onChange({ ...counter, max, current: Math.min(counter.current, max) });
          }}
          sx={{ width: su(48) }}
          slotProps={{ htmlInput: { min: 0, max: RESOURCE_MAX } }}
        />
        <IconButton size="small" aria-label={`Remove ${counter.name}`} onClick={onRemove}>
          <CloseIcon sx={{ fontSize: su(16) }} />
        </IconButton>
      </Stack>
    );
  }

  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
      <Typography variant="caption" noWrap sx={{ flexShrink: 1, minWidth: 0 }}>
        {counter.name}
      </Typography>
      <UsePips
        current={counter.current}
        max={counter.max}
        label={counter.name}
        onChange={(current) => onChange({ ...counter, current: clamp(current, counter.max) })}
      />
    </Stack>
  );
}

/**
 * Per-token resource tracking (F1.5): spell slots by level and a few named counters
 * ("Legendary actions 3/3", "Ki 4/5"). Deliberately light - the DM sets maxima, ticks uses off
 * and refills; nothing is computed from class levels. Persisted with the token in
 * map_tokens.raw_data, so it survives reloads and follows the token through undo.
 *
 * Two modes so a mid-combat glance is not a wall of inputs: the normal view is pips only, and
 * the pencil opens the set-up view (slot maxima, counter names and sizes, add/remove).
 */
export function TokenResourcesEditor({ resources, onChange, creatureId }: TokenResourcesEditorProps) {
  const [editing, setEditing] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestNote, setSuggestNote] = useState<string | null>(null);
  const current = resources ?? emptyTokenResources();
  const visibleSlots = current.spellSlots.map((slot, i) => ({ ...slot, level: i + 1 })).filter((s) => s.max > 0);
  const isEmpty = visibleSlots.length === 0 && current.counters.length === 0;

  /** Writes back, collapsing to undefined when nothing is tracked so raw_data stays clean. */
  const commit = (next: TokenResources) => {
    const empty = next.counters.length === 0 && next.spellSlots.every((s) => s.max === 0);
    onChange(empty ? undefined : next);
  };

  const setSlot = (index: number, patch: Partial<{ current: number; max: number }>) => {
    const spellSlots = current.spellSlots.map((slot, i) => {
      if (i !== index) return slot;
      const max = patch.max !== undefined ? clamp(patch.max) : slot.max;
      const cur = patch.current !== undefined ? patch.current : patch.max !== undefined ? Math.min(slot.current, max) : slot.current;
      return { max, current: clamp(cur, max) };
    });
    commit({ ...current, spellSlots });
  };

  const setCounter = (id: string, next: TokenResourceCounter | null) => {
    const counters = next
      ? current.counters.map((c) => (c.id === id ? next : c))
      : current.counters.filter((c) => c.id !== id);
    commit({ ...current, counters });
  };

  const addCounter = () => {
    setEditing(true);
    commit({
      ...current,
      counters: [...current.counters, { id: crypto.randomUUID(), name: `Counter ${current.counters.length + 1}`, current: 3, max: 3 }],
    });
  };

  /** Long rest / new round: every pool back to its maximum. */
  const refillAll = () =>
    commit({
      spellSlots: current.spellSlots.map((s) => ({ ...s, current: s.max })),
      counters: current.counters.map((c) => ({ ...c, current: c.max })),
    });

  const fillFromStatBlock = async () => {
    if (!creatureId) return;
    setSuggesting(true);
    setSuggestNote(null);
    try {
      const detail = await creaturesApi.getCreature(creatureId);
      const suggested = suggestResourcesFromCreature(detail);
      if (!suggested) {
        setSuggestNote('No legendary actions, legendary resistance or spell slots in this stat block.');
        return;
      }
      commit(mergeResources(resources, suggested));
    } catch {
      setSuggestNote('Could not load the stat block.');
    } finally {
      setSuggesting(false);
    }
  };

  // The header's tooltips open to the LEFT and are non-interactive: below the buttons they
  // sat on top of the pips, and an interactive one stayed open while the pointer crossed it,
  // so the first pip click after Edit/Done landed on the tooltip (F1.5b).
  return (
    <Box>
      <Stack direction="row" sx={{ alignItems: 'center' }}>
        <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
          Resources
        </Typography>
        {creatureId && (
          <Tooltip placement="left" disableInteractive title="Add legendary actions, legendary resistance and spell slots from the linked stat block">
            <span>
              <IconButton size="small" aria-label="Fill from stat block" disabled={suggesting} onClick={() => void fillFromStatBlock()}>
                {suggesting ? <CircularProgress size={su(14)} /> : <AutoFixHighIcon sx={{ fontSize: su(16) }} />}
              </IconButton>
            </span>
          </Tooltip>
        )}
        {!isEmpty && (
          <Tooltip placement="left" disableInteractive title="Refill everything (long rest, or legendary actions at the start of its turn)">
            <IconButton size="small" aria-label="Refill all resources" onClick={refillAll}>
              <RestartAltIcon sx={{ fontSize: su(16) }} />
            </IconButton>
          </Tooltip>
        )}
        <Tooltip placement="left" disableInteractive title={editing ? 'Done' : 'Set up spell slots and counters'}>
          <IconButton size="small" aria-label={editing ? 'Done editing resources' : 'Edit resources'} onClick={() => setEditing((e) => !e)}>
            {editing ? <CheckIcon sx={{ fontSize: su(16) }} /> : <EditIcon sx={{ fontSize: su(16) }} />}
          </IconButton>
        </Tooltip>
      </Stack>

      {suggestNote && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          {suggestNote}
        </Typography>
      )}

      {editing ? (
        <Stack spacing={0.75} sx={{ mt: 0.5 }}>
          <Typography variant="caption" color="text.secondary">
            Spell slots (max per level)
          </Typography>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 0.75 }}>
            {current.spellSlots.map((slot, i) => (
              <TextField
                key={i}
                type="number"
                size="small"
                variant="standard"
                label={ORDINALS[i]}
                value={slot.max}
                onChange={(e) => setSlot(i, { max: Number(e.target.value) })}
                slotProps={{ htmlInput: { min: 0, max: RESOURCE_MAX } }}
              />
            ))}
          </Box>
          <Typography variant="caption" color="text.secondary" sx={{ pt: 0.5 }}>
            Counters
          </Typography>
          {current.counters.map((counter) => (
            <CounterRow
              key={counter.id}
              counter={counter}
              editing
              onChange={(next) => setCounter(counter.id, next)}
              onRemove={() => setCounter(counter.id, null)}
            />
          ))}
          <Button size="small" startIcon={<AddIcon />} onClick={addCounter} sx={{ alignSelf: 'flex-start' }}>
            Add counter
          </Button>
        </Stack>
      ) : isEmpty ? (
        <Button size="small" startIcon={<AddIcon />} onClick={addCounter} sx={{ alignSelf: 'flex-start' }}>
          Track a resource
        </Button>
      ) : (
        <Stack spacing={0.5} sx={{ mt: 0.25 }}>
          {visibleSlots.map((slot) => (
            <Stack key={slot.level} direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
              <Typography variant="caption">{ORDINALS[slot.level - 1]} level</Typography>
              <UsePips
                current={slot.current}
                max={slot.max}
                label={`${ORDINALS[slot.level - 1]} level slot`}
                onChange={(n) => setSlot(slot.level - 1, { current: n })}
              />
            </Stack>
          ))}
          {current.counters.map((counter) => (
            <CounterRow
              key={counter.id}
              counter={counter}
              editing={false}
              onChange={(next) => setCounter(counter.id, next)}
              onRemove={() => setCounter(counter.id, null)}
            />
          ))}
        </Stack>
      )}
    </Box>
  );
}
