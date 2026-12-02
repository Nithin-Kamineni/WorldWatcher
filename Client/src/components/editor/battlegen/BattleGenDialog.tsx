/** Map menu › Generate › Battle map… (Plan 12 S13), battlemaps only. Pick what to lay out
 * (dungeon, cave, wilderness, building, ship), set it in the same group the New map screen shows
 * (`BattleGenFields`), watch the live schematic, Generate. Generating replaces what the last run
 * made (ONE undo step); "Remove generated" takes it away; hand-made walls, shapes and stamps
 * always stay. The dialog only gathers settings - the caller (EditorMapMenu) runs the job, so
 * closing it never orphans a run. Dungeon, cave and wilderness fill the map's canvas; a building
 * or a ship is centred on it at its own size. */
import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CasinoIcon from '@mui/icons-material/Casino';
import { randomSeed } from '../../../editor/core/procgen/landmass';
import { BATTLE_DEFAULTS, normalizeBattleSettings } from '../../../editor/core/worldgen/battle/settings';
import { BATTLE_GEN_KINDS, type BattleGenKind, type BattleSettingsMap } from '../../../editor/core/worldgen/battle/types';
import { su } from '../../../theme/uiScale';
import { BattleGenFields } from './BattleGenFields';
import { BATTLE_GEN_TITLES } from './battleGenUi';
import { BattleGenPreview } from './BattleGenPreview';

export interface BattleGenRun {
  kind: BattleGenKind;
  settings: BattleSettingsMap[BattleGenKind];
}

const KIND_HINTS: Record<BattleGenKind, string> = {
  dungeon: 'Rooms, corridors, doors, secrets and traps',
  cave: 'Natural caverns, pools, ledges and fungus',
  wilderness: 'A clearing, a road, a river crossing, a ruin or a camp',
  building: 'Rooms on every storey, a cellar, stairs that line up',
  ship: 'A hull with its decks as floors',
};

export function BattleGenDialog({
  initial,
  canvasSquares,
  generated,
  onClose,
  onGenerate,
  onRemove,
}: {
  /** The map's last run, else null (then: a dungeon at the defaults with a new seed). */
  initial: BattleGenRun | null;
  /** The canvas in whole squares - dungeon, cave and wilderness lay out on it. */
  canvasSquares: [number, number];
  /** Something generated is on the map now (offers Remove). */
  generated: string | null;
  onClose: () => void;
  onGenerate: (run: BattleGenRun) => void;
  onRemove: () => void;
}) {
  const [kind, setKind] = useState<BattleGenKind>(initial?.kind ?? 'dungeon');
  const [byKind, setByKind] = useState<Partial<Record<BattleGenKind, BattleSettingsMap[BattleGenKind]>>>(() => (initial ? { [initial.kind]: initial.settings } : {}));
  const [seed, setSeed] = useState<number>(() => (initial ? (initial.settings.seed >>> 0) & 0x7fffffff : randomSeed() & 0x7fffffff));
  const [open, setOpen] = useState(true);
  const sized = kind === 'dungeon' || kind === 'cave' || kind === 'wilderness';
  const current = normalizeBattleSettings(kind, {
    ...(BATTLE_DEFAULTS[kind] as object),
    ...(byKind[kind] as object | undefined),
    ...(sized ? { widthSq: canvasSquares[0], heightSq: canvasSquares[1] } : {}),
    seed,
  } as Partial<BattleSettingsMap[BattleGenKind]>);
  const patch = (p: Partial<BattleSettingsMap[BattleGenKind]>) => setByKind((m) => ({ ...m, [kind]: { ...current, ...p } }));

  return (
    <Dialog open onClose={onClose} maxWidth="md" fullWidth data-testid="battle-gen-dialog" slotProps={{ paper: { sx: { borderRadius: 2 } } }}>
      <DialogTitle sx={{ pb: 0.5 }}>
        Generate battle map
        <Typography variant="body2" color="text.secondary">
          Walls, doors and lights included - ready for fog and line of sight the moment you send it to a campaign.
        </Typography>
      </DialogTitle>
      <DialogContent sx={{ pt: '8px !important' }}>
        <Stack direction="row" spacing={2} sx={{ alignItems: 'stretch', minHeight: su(420) }}>
          <Stack spacing={1.5} sx={{ width: su(340), flexShrink: 0 }}>
            <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.75 }} role="radiogroup" aria-label="What to generate">
              {BATTLE_GEN_KINDS.map((k) => (
                <Tooltip key={k} title={KIND_HINTS[k]} disableInteractive>
                  <Chip
                    role="radio"
                    aria-checked={k === kind}
                    size="small"
                    label={BATTLE_GEN_TITLES[k]}
                    color={k === kind ? 'primary' : 'default'}
                    variant={k === kind ? 'filled' : 'outlined'}
                    onClick={() => setKind(k)}
                    data-testid={`battle-gen-kind-${k}`}
                  />
                </Tooltip>
              ))}
            </Stack>
            {generated && (
              <Box data-testid="battle-gen-current" sx={{ px: 1.25, py: 1, borderRadius: 1, bgcolor: 'action.hover', border: 1, borderColor: 'divider' }}>
                <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.6 }}>
                  On the map now
                </Typography>
                <Typography variant="body2">{generated}</Typography>
                <Typography variant="caption" color="text.secondary">
                  Generating again replaces what was generated; your own walls, shapes and stamps stay.
                </Typography>
              </Box>
            )}
            <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
              <BattleGenFields kind={kind} value={current} onChange={patch} open={open} onToggle={() => setOpen((o) => !o)} />
            </Box>
            <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', px: 0.5 }}>
              <Typography variant="body2">Seed</Typography>
              <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5 }}>
                <TextField
                  size="small"
                  value={String(seed)}
                  onChange={(e) => {
                    const n = Number(e.target.value.replace(/\D/g, ''));
                    if (Number.isFinite(n)) setSeed(n % 2147483648);
                  }}
                  sx={{ width: su(120), '& .MuiInputBase-input': { py: 0.5 } }}
                  slotProps={{ htmlInput: { 'data-testid': 'battle-gen-seed', inputMode: 'numeric', 'aria-label': 'Seed' } }}
                />
                <Tooltip title="A different seed - a new layout with the same settings">
                  <IconButton size="small" onClick={() => setSeed(randomSeed() & 0x7fffffff)} data-testid="battle-gen-reroll" aria-label="Re-roll the seed">
                    <CasinoIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </Stack>
            </Stack>
            {sized && (
              <Typography variant="caption" color="text.secondary">
                Fills the map: {canvasSquares[0]} × {canvasSquares[1]} squares. Resize the canvas (Map menu) for a bigger one.
              </Typography>
            )}
          </Stack>
          <Box sx={{ flex: 1, minWidth: 0, display: 'flex' }}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <BattleGenPreview kind={kind} settings={current} compact />
            </Box>
          </Box>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        {generated && (
          <Button color="error" onClick={onRemove} data-testid="battle-gen-remove" sx={{ mr: 'auto' }}>
            Remove generated
          </Button>
        )}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={() => onGenerate({ kind, settings: current })} data-testid="battle-gen-generate">
          Generate
        </Button>
      </DialogActions>
    </Dialog>
  );
}
