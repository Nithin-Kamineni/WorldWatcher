/** Map menu › World › City or town… (Plan 12 S12). The city generator's settings in one
 * purpose-built dialog - the same groups as the New map screen's City and Town kinds (`CityFields`)
 * plus the seed. "Generate" replaces what the last run made (ONE undo step, `generateCity`);
 * "Remove city" takes it all away (one step, `removeCity`). Hand-made items always stay.
 *
 * Opens on the map's last run, else the defaults with a random seed; a From-context detail map
 * starts on the site its spot suggests (coast, river, crossroads). The dialog only gathers
 * settings; the caller (EditorMapMenu) runs the job, so closing the dialog never orphans a run. */
import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import type { Editor } from '../../../editor/core/Editor';
import { cityRecordOf } from '../../../editor/core/worldgen/applyCity';
import { cityRecordSummary } from '../../../editor/core/worldgen/city/record';
import { normalizeCitySettings } from '../../../editor/core/worldgen/city/settings';
import type { CitySettings } from '../../../editor/core/worldgen/city/types';
import { CityFields } from './CityFields';
import { initialCitySettings } from './cityUi';

export function CityDialog({ editor, onClose, onGenerate, onRemove }: { editor: Editor; onClose: () => void; onGenerate: (settings: CitySettings) => void; onRemove: () => void }) {
  const record = cityRecordOf(editor);
  const [s, setS] = useState<CitySettings>(() => initialCitySettings(editor));
  const set = (patch: Partial<CitySettings>) => setS((v) => ({ ...v, ...patch }));

  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth data-testid="city-dialog" slotProps={{ paper: { sx: { borderRadius: 2 } } }}>
      <DialogTitle sx={{ pb: 0.5 }}>
        City or town
        <Typography variant="body2" color="text.secondary">
          Streets, walls and gates, districts, buildings and the places worth a visit - all editable afterwards.
        </Typography>
      </DialogTitle>
      <DialogContent sx={{ pt: '8px !important' }}>
        <Stack spacing={1.5}>
          {record && (
            <Box data-testid="city-summary" sx={{ px: 1.25, py: 1, borderRadius: 1, bgcolor: 'action.hover', border: 1, borderColor: 'divider' }}>
              <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.6 }}>
                On the map now
              </Typography>
              <Typography variant="body2">{cityRecordSummary(record)}</Typography>
              <Typography variant="caption" color="text.secondary">
                Generating again replaces what was generated; your own paths, shapes, pins and labels stay.
              </Typography>
            </Box>
          )}
          <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
            <CityFields value={s} onChange={set} seed={s.seed} onSeed={(seed) => set({ seed })} />
          </Box>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        {record && (
          <Button color="error" onClick={onRemove} data-testid="city-remove" sx={{ mr: 'auto' }}>
            Remove city
          </Button>
        )}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={() => onGenerate(normalizeCitySettings(s))} data-testid="city-generate">
          Generate
        </Button>
      </DialogActions>
    </Dialog>
  );
}
