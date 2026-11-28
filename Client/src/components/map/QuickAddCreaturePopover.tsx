import { useEffect, useMemo, useState } from 'react';
import Popover from '@mui/material/Popover';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import type { Creature } from '../../types/creature';
import { apiCreatureToCreature } from '../../api/adapters';
import * as creaturesApi from '../../api/resources/creatures';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { TokenThumbnail } from './TokenThumbnail';
import { su } from '../../theme/uiScale';

interface QuickAddCreaturePopoverProps {
  campaignId: string;
  anchorPosition: { top: number; left: number };
  /** This campaign's own creatures - matched instantly, before the compendium search lands. */
  campaignCreatures: Creature[];
  onPick: (creature: Creature) => void;
  onClose: () => void;
}

const MAX_RESULTS = 8;

/**
 * Quick Add Combatant (Alt+Q): type a creature, Enter drops it at the centre of the view - and,
 * mid-combat, rolls its initiative (report.md: "add a creature mid-combat, 4 -> 2"). Searches
 * the campaign's creatures plus the shared compendium, the same scope as the Tokens panel.
 */
export function QuickAddCreaturePopover({ campaignId, anchorPosition, campaignCreatures, onPick, onClose }: QuickAddCreaturePopoverProps) {
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const [remote, setRemote] = useState<Creature[]>([]);
  const [loading, setLoading] = useState(false);
  const debounced = useDebouncedValue(query.trim(), 200);

  useEffect(() => {
    if (!debounced) {
      setRemote([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    creaturesApi
      .listCreatures({ campaign_id: campaignId, scope: 'own_or_global', q: debounced, limit: MAX_RESULTS, offset: 0 })
      .then((page) => {
        if (!cancelled) setRemote(page.items.map(apiCreatureToCreature));
      })
      .catch(() => {
        if (!cancelled) setRemote([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [debounced, campaignId]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    // Campaign creatures first (starts-with before contains), then compendium hits not already listed.
    const local = campaignCreatures
      .filter((c) => c.name.toLowerCase().includes(q))
      .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)) || a.name.localeCompare(b.name));
    const seen = new Set(local.map((c) => c.id));
    return [...local, ...remote.filter((c) => !seen.has(c.id))].slice(0, MAX_RESULTS);
  }, [query, campaignCreatures, remote]);

  useEffect(() => {
    setHighlight(0);
  }, [query]);

  const pick = (creature: Creature | undefined) => {
    if (!creature) return;
    onPick(creature);
    onClose();
  };

  return (
    <Popover
      open
      onClose={onClose}
      anchorReference="anchorPosition"
      anchorPosition={anchorPosition}
      anchorOrigin={{ vertical: 'center', horizontal: 'center' }}
      transformOrigin={{ vertical: 'top', horizontal: 'center' }}
    >
      <Stack spacing={1} sx={{ p: 1.5, width: su(320) }}>
        <Typography variant="subtitle2">Quick add combatant</Typography>
        <TextField
          autoFocus
          size="small"
          placeholder="Creature name…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setHighlight((h) => Math.min(results.length - 1, h + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setHighlight((h) => Math.max(0, h - 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              pick(results[highlight]);
            }
          }}
          slotProps={{
            input: { endAdornment: loading ? <CircularProgress size={su(16)} /> : undefined },
            htmlInput: { 'aria-label': 'Creature name', role: 'combobox', 'aria-expanded': results.length > 0 },
          }}
        />
        <Stack role="listbox" spacing={0.25}>
          {results.map((creature, i) => (
            <Stack
              key={creature.id}
              role="option"
              aria-selected={i === highlight}
              direction="row"
              spacing={1}
              onMouseEnter={() => setHighlight(i)}
              onClick={() => pick(creature)}
              sx={{
                alignItems: 'center',
                p: 0.5,
                borderRadius: 1,
                cursor: 'pointer',
                bgcolor: i === highlight ? 'action.selected' : 'transparent',
              }}
            >
              <TokenThumbnail src={creature.tokenImage} name={creature.name} size={su(28)} />
              <Box sx={{ minWidth: 0, flexGrow: 1 }}>
                <Typography variant="body2" noWrap>
                  {creature.name}
                </Typography>
                <Typography variant="caption" color="text.secondary" noWrap>
                  {[creature.cr && `CR ${creature.cr}`, creature.type].filter(Boolean).join(' · ')}
                </Typography>
              </Box>
            </Stack>
          ))}
          {query.trim() && !loading && results.length === 0 && (
            <Typography variant="caption" color="text.secondary">
              No creature matches.
            </Typography>
          )}
        </Stack>
        <Typography variant="caption" color="text.secondary">
          Enter drops it in the middle of the view{'; '}during combat its initiative is rolled.
        </Typography>
      </Stack>
    </Popover>
  );
}
