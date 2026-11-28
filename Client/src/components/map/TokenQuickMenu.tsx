import { useEffect, useMemo } from 'react';
import Popover from '@mui/material/Popover';
import Stack from '@mui/material/Stack';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import Divider from '@mui/material/Divider';
import AssignmentIndOutlinedIcon from '@mui/icons-material/AssignmentIndOutlined';
import TuneIcon from '@mui/icons-material/Tune';
import FavoriteIcon from '@mui/icons-material/Favorite';
import type { PlacedToken } from '../../types/token';
import { CONDITION_FALLBACK_NAMES } from '../../types/effect';
import { useEffectCatalogStore } from '../../store/useEffectCatalogStore';
import { EffectAvatar } from './EffectVisuals';
import { su } from '../../theme/uiScale';

interface TokenQuickMenuProps {
  token: PlacedToken | null;
  anchorPosition: { top: number; left: number } | null;
  onClose: () => void;
  /** Toggles one effect on the token - one undo step per tick. */
  onToggleEffect: (tokenId: string, name: string) => void;
  onToggleConcentrating: (tokenId: string) => void;
  /** Opens the damage/heal box on this token. */
  onDamage: (tokenId: string) => void;
  onOpenStats: (token: PlacedToken) => void;
  /** The full editor - this token's row under Tokens > On map. */
  onEditInSidebar: (tokenId: string) => void;
}

/**
 * Right-click on a token (report.md: "add a condition, 3-4 -> 2"): the 5e conditions as one
 * row of chips, ticked in place. It stays open so a second condition is one more click, and
 * links through to the sidebar row for everything else a token carries.
 */
export function TokenQuickMenu({
  token,
  anchorPosition,
  onClose,
  onToggleEffect,
  onToggleConcentrating,
  onDamage,
  onOpenStats,
  onEditInSidebar,
}: TokenQuickMenuProps) {
  const entries = useEffectCatalogStore((state) => state.entries);
  const fetchCatalog = useEffectCatalogStore((state) => state.fetchCatalog);
  useEffect(() => {
    fetchCatalog();
  }, [fetchCatalog]);

  // The conditions table when it loaded, else the built-in names - the same fallback the
  // full effects picker uses.
  const conditions = useMemo(() => {
    const fromCatalog = entries.filter((e) => e.group === 'condition').map((e) => e.name);
    return (fromCatalog.length > 0 ? fromCatalog : CONDITION_FALLBACK_NAMES).slice().sort((a, b) => a.localeCompare(b));
  }, [entries]);

  const open = !!token && !!anchorPosition;
  const applied = new Set((token?.effects ?? []).map((e) => e.toLowerCase()));
  // Effects on the token that are not conditions (spells, custom) still show, so the row is a
  // true picture of the token.
  const others = (token?.effects ?? []).filter((e) => !conditions.some((c) => c.toLowerCase() === e.toLowerCase()));

  return (
    <Popover
      open={open}
      onClose={onClose}
      anchorReference="anchorPosition"
      anchorPosition={anchorPosition ?? undefined}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {token && (
        <Stack spacing={1} sx={{ p: 1.5, width: su(340) }}>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <Typography variant="subtitle2" noWrap sx={{ flexGrow: 1 }}>
              {token.name}
            </Typography>
            {token.hp && (
              <Typography variant="caption" color="text.secondary">
                {token.hp.current}/{token.hp.max} HP
              </Typography>
            )}
          </Stack>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
            {conditions.map((name) => {
              const on = applied.has(name.toLowerCase());
              return (
                <Chip
                  key={name}
                  size="small"
                  label={name}
                  color={on ? 'primary' : 'default'}
                  variant={on ? 'filled' : 'outlined'}
                  avatar={<EffectAvatar name={name} size={su(18)} />}
                  onClick={() => onToggleEffect(token.id, name)}
                />
              );
            })}
            <Chip
              size="small"
              label="Concentrating"
              color={token.concentrating ? 'info' : 'default'}
              variant={token.concentrating ? 'filled' : 'outlined'}
              onClick={() => onToggleConcentrating(token.id)}
            />
            {others.map((name) => (
              <Chip
                key={name}
                size="small"
                label={name}
                color="secondary"
                avatar={<EffectAvatar name={name} size={su(18)} />}
                onDelete={() => onToggleEffect(token.id, name)}
              />
            ))}
          </Box>
          <Divider />
          <Stack direction="row" spacing={0.5} sx={{ flexWrap: 'wrap' }}>
            <Button
              size="small"
              startIcon={<FavoriteIcon fontSize="small" />}
              onClick={() => {
                onClose();
                onDamage(token.id);
              }}
            >
              Damage / heal
            </Button>
            <Button
              size="small"
              startIcon={<AssignmentIndOutlinedIcon fontSize="small" />}
              onClick={() => {
                onClose();
                onOpenStats(token);
              }}
            >
              Stat block
            </Button>
            <Button
              size="small"
              startIcon={<TuneIcon fontSize="small" />}
              onClick={() => {
                onClose();
                onEditInSidebar(token.id);
              }}
            >
              Edit…
            </Button>
          </Stack>
          <Typography variant="caption" color="text.secondary">
            Tip: select a token and just type a number - <b>-7</b> damages, <b>+5</b> heals, <b>2d6</b> rolls.
          </Typography>
        </Stack>
      )}
    </Popover>
  );
}
