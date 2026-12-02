/** Map menu › World › Magic… (Plan 12 S8). The Magic stage's settings in one purpose-built dialog:
 * Ley lines, Zones (wild / dead / planar in one row), Floating islands and the seed - the same rows
 * as the New map screen's Magic group (`MagicFields`). "Weave magic" replaces what the last run
 * made (ONE undo step, `weaveMagic`); "Remove magic" takes it all away (one step, `removeMagic`).
 * Hand-made pins, paths and labels always stay.
 *
 * The dialog only gathers settings; the caller (EditorMapMenu) runs the job, so closing the dialog
 * never orphans a run. */
import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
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
import type { Editor } from '../../../editor/core/Editor';
import { randomSeed } from '../../../editor/core/procgen/landmass';
import { magicRecordOf } from '../../../editor/core/worldgen/applyMagic';
import { magicRecordSummary } from '../../../editor/core/worldgen/magic/record';
import { MAGIC_DEFAULTS, normalizeMagicSettings } from '../../../editor/core/worldgen/magic/settings';
import type { MagicSettings } from '../../../editor/core/worldgen/magic/types';
import { normalizeWorldgen } from '../../../editor/core/worldgen/record';
import { su } from '../../../theme/uiScale';
import { MagicFields } from './MagicFields';

export function MagicDialog({ editor, onClose, onWeave, onRemove }: { editor: Editor; onClose: () => void; onWeave: (settings: MagicSettings) => void; onRemove: () => void }) {
  const record = magicRecordOf(editor);
  const [s, setS] = useState<MagicSettings>(() => {
    if (record) return normalizeMagicSettings(record.settings);
    const seed = normalizeWorldgen(editor.doc.worldgen)?.settings.seed ?? randomSeed();
    return normalizeMagicSettings({ ...MAGIC_DEFAULTS, seed: (seed >>> 0) & 0x7fffffff });
  });
  const set = (patch: Partial<MagicSettings>) => setS((v) => ({ ...v, ...patch }));

  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth data-testid="magic-dialog" slotProps={{ paper: { sx: { borderRadius: 2 } } }}>
      <DialogTitle sx={{ pb: 0.5 }}>
        Magic
        <Typography variant="body2" color="text.secondary">
          Ley lines along the faults and ridges, nexuses where they meet, wild and dead magic, thin places and floating islands.
        </Typography>
      </DialogTitle>
      <DialogContent sx={{ pt: '8px !important' }}>
        <Stack spacing={1.5}>
          {record && (
            <Box data-testid="magic-summary" sx={{ px: 1.25, py: 1, borderRadius: 1, bgcolor: 'action.hover', border: 1, borderColor: 'divider' }}>
              <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.6 }}>
                Woven now
              </Typography>
              <Typography variant="body2">{magicRecordSummary(record)}</Typography>
              <Typography variant="caption" color="text.secondary">
                Weaving again replaces what was generated; your own pins, paths and labels stay.
              </Typography>
            </Box>
          )}
          <MagicFields value={s} onChange={set} testIdPrefix="magic" />
          <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
            <Typography variant="body2">Seed</Typography>
            <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5 }}>
              <TextField
                size="small"
                value={String(s.seed >>> 0)}
                onChange={(e) => {
                  const n = Number(e.target.value.replace(/\D/g, ''));
                  if (Number.isFinite(n)) set({ seed: n % 2147483648 });
                }}
                sx={{ width: su(120), '& .MuiInputBase-input': { py: 0.5 } }}
                slotProps={{ htmlInput: { 'data-testid': 'magic-seed', inputMode: 'numeric', 'aria-label': 'Seed' } }}
              />
              <Tooltip title="A different seed - new ley lines, zones and islands">
                <IconButton size="small" onClick={() => set({ seed: randomSeed() & 0x7fffffff })} data-testid="magic-seed-reroll" aria-label="Re-roll the seed">
                  <CasinoIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            </Stack>
          </Stack>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        {record && (
          <Button color="error" onClick={onRemove} data-testid="magic-remove" sx={{ mr: 'auto' }}>
            Remove magic
          </Button>
        )}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={() => onWeave(s)} data-testid="magic-weave">
          Weave magic
        </Button>
      </DialogActions>
    </Dialog>
  );
}
