import { useEffect, useRef, useState } from 'react';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import Popover from '@mui/material/Popover';
import TextField from '@mui/material/TextField';
import MenuItem from '@mui/material/MenuItem';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Box from '@mui/material/Box';
import WhatshotIcon from '@mui/icons-material/Whatshot';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import CloseIcon from '@mui/icons-material/Close';
import { useMapUiStore, type AoeSaveAbility } from '../../store/useMapUiStore';
import { su } from '../../theme/uiScale';

export interface AoeApplyRequest {
  /** Damage as typed - a number or dice, rolled once for everyone (5e: one damage roll per spell). */
  expression: string;
  ability: AoeSaveAbility;
  dc: number;
  onSuccess: 'half' | 'none';
  targetIds: string[];
}

interface AoeTargetBarProps {
  /** e.g. "20 ft radius". */
  sizeLabel: string;
  targets: { id: string; name: string }[];
  onApply: (request: AoeApplyRequest) => void;
  onDelete: () => void;
  onDeselect: () => void;
}

const ABILITY_LABELS: Record<AoeSaveAbility, string> = {
  str: 'STR save',
  dex: 'DEX save',
  con: 'CON save',
  int: 'INT save',
  wis: 'WIS save',
  cha: 'CHA save',
  none: 'No save',
};

/**
 * The selected template as a targeting tool (report.md: "Fireball on 4 goblins, ~10 -> 3"):
 * how many tokens it covers and one button to hurt them. Apply opens with the damage field
 * focused and the last save remembered, so the usual path is Apply, type "8d6", Enter - each
 * creature then rolls its own save from its stat block and takes full or half.
 */
export function AoeTargetBar({ sizeLabel, targets, onApply, onDelete, onDeselect }: AoeTargetBarProps) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [expression, setExpression] = useState('');
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const ability = useMapUiStore((s) => s.aoeSaveAbility);
  const dc = useMapUiStore((s) => s.aoeSaveDc);
  const onSuccess = useMapUiStore((s) => s.aoeSaveOnSuccess);
  const setAoeSave = useMapUiStore((s) => s.setAoeSave);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const targetKey = targets.map((t) => t.id).join(',');

  // A different set of tokens inside is a different target list - forget exclusions.
  useEffect(() => {
    setExcluded(new Set());
  }, [targetKey]);

  const chosen = targets.filter((t) => !excluded.has(t.id));

  const submit = () => {
    if (!expression.trim() || chosen.length === 0) return;
    onApply({ expression: expression.trim(), ability, dc, onSuccess, targetIds: chosen.map((t) => t.id) });
    setExpression('');
    setAnchor(null);
  };

  return (
    <Paper
      elevation={4}
      sx={{
        pointerEvents: 'auto',
        bgcolor: 'rgba(0,0,0,0.6)',
        backdropFilter: 'blur(3px)',
        color: 'common.white',
        borderRadius: 3,
        px: 1.5,
        py: 0.5,
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        width: 'fit-content',
      }}
    >
      <Typography variant="body2">
        {sizeLabel ? `${sizeLabel} · ` : ''}
        {targets.length} {targets.length === 1 ? 'token' : 'tokens'} inside
      </Typography>
      <Button
        size="small"
        variant="contained"
        color="error"
        startIcon={<WhatshotIcon fontSize="small" />}
        disabled={targets.length === 0}
        onClick={(e) => setAnchor(e.currentTarget)}
      >
        Apply to {targets.length}
      </Button>
      <Tooltip title="Delete this template (Delete)">
        <IconButton size="small" onClick={onDelete} sx={{ color: 'common.white' }} aria-label="Delete template">
          <DeleteOutlineIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Tooltip title="Deselect">
        <IconButton size="small" onClick={onDeselect} sx={{ color: 'common.white' }} aria-label="Deselect template">
          <CloseIcon fontSize="small" />
        </IconButton>
      </Tooltip>

      <Popover
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        transformOrigin={{ vertical: 'top', horizontal: 'center' }}
        slotProps={{ transition: { onEntered: () => inputRef.current?.focus() } }}
      >
        <Stack spacing={1.25} sx={{ p: 2, width: su(320) }}>
          <TextField
            autoFocus
            inputRef={inputRef}
            size="small"
            label="Damage"
            placeholder="8d6 or 28"
            value={expression}
            onChange={(e) => setExpression(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submit();
              }
            }}
          />
          <Stack direction="row" spacing={1}>
            <TextField
              select
              size="small"
              value={ability}
              onChange={(e) => setAoeSave({ ability: e.target.value as AoeSaveAbility })}
              sx={{ flexGrow: 1 }}
            >
              {(Object.keys(ABILITY_LABELS) as AoeSaveAbility[]).map((a) => (
                <MenuItem key={a} value={a}>
                  {ABILITY_LABELS[a]}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              size="small"
              type="number"
              label="DC"
              value={dc}
              disabled={ability === 'none'}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) setAoeSave({ dc: n });
              }}
              sx={{ width: su(80) }}
            />
          </Stack>
          {ability !== 'none' && (
            <ToggleButtonGroup
              size="small"
              exclusive
              fullWidth
              value={onSuccess}
              onChange={(_e, v) => v && setAoeSave({ onSuccess: v })}
            >
              <ToggleButton value="half">Half on save</ToggleButton>
              <ToggleButton value="none">None on save</ToggleButton>
            </ToggleButtonGroup>
          )}
          <Box sx={{ maxHeight: su(180), overflowY: 'auto' }}>
            {targets.map((t) => (
              <FormControlLabel
                key={t.id}
                sx={{ display: 'flex', mr: 0 }}
                control={
                  <Checkbox
                    size="small"
                    checked={!excluded.has(t.id)}
                    onChange={() =>
                      setExcluded((prev) => {
                        const next = new Set(prev);
                        if (next.has(t.id)) next.delete(t.id);
                        else next.add(t.id);
                        return next;
                      })
                    }
                  />
                }
                label={<Typography variant="body2">{t.name}</Typography>}
              />
            ))}
          </Box>
          <Button variant="contained" color="error" disabled={!expression.trim() || chosen.length === 0} onClick={submit}>
            Roll and apply to {chosen.length}
          </Button>
          <Typography variant="caption" color="text.secondary">
            Each creature rolls its own save (d20 + its save bonus from the stat block) against the DC.
          </Typography>
        </Stack>
      </Popover>
    </Paper>
  );
}
