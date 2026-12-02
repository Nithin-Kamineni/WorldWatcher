import { useState } from 'react';
import Button from '@mui/material/Button';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import FormControlLabel from '@mui/material/FormControlLabel';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { RIVER_LIMITS } from '../../editor/core/procgen/river';
import { redrawRiver, removeRiver } from '../../editor/core/procgen/riverEdit';
import { selectRiver, selectedRiver } from '../../editor/core/tools/riverPick';
import { renameFeature } from '../../editor/core/atlas/featureActions';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { SelectionCard } from './SelectionCard';

/** The card for a PLACED river (Plan/11 UI4, ED3a 5). A laid river is remembered in `doc.rivers`,
 * so clicking it - with the river tool or with V - shows what it was and lets it be changed:
 * drag its handles on the canvas, or move a slider here. Either way its old water comes out of
 * the freshwater mask and the new river goes in, as ONE "Re-draw river" undo step. "Re-roll" is
 * the same river with fresh noise - re-drawing with nothing changed would do nothing at all.
 *
 * Shown by both the river tool's panel and the select tool's, so a river reads the same wherever
 * it was picked up. Each slider commits on release (one step per change, not one per pixel). */
/** R9 (Plan 12 S5): the river's ONE name (doc.featureNames[river id]) - shared with every label
 * naming it and with the parent / child maps it runs through. Commits on Enter or blur, one step. */
function RiverNameField({ riverId }: { riverId: string }) {
  const editor = useEditor();
  const stored = editor.doc.featureNames?.[riverId]?.name ?? '';
  const [draft, setDraft] = useState(stored);
  const commit = () => {
    if (draft.trim() && draft.trim() !== stored) void renameFeature(editor, riverId, 'river', draft, 'Rename river');
    else setDraft(stored);
  };
  return (
    <TextField
      size="small"
      variant="standard"
      fullWidth
      placeholder="Unnamed river"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation(); // typing must not switch tools
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') setDraft(stored);
      }}
      slotProps={{ htmlInput: { 'aria-label': 'River name', 'data-testid': 'river-sel-name', maxLength: 80 } }}
      sx={{ mb: 0.5, '& input': { fontSize: 'body2.fontSize' } }}
    />
  );
}

export function RiverSelectionCard() {
  const editor = useEditor();
  const river = selectedRiver(editor);
  if (!river) return null;
  const points = river.points.length / 2;

  const slider = (key: 'width' | 'roughness' | 'meander', label: string, min: number, max: number, step: number, hint: string) => (
    <Stack key={key} sx={{ mt: 0.25 }}>
      <Stack direction="row" sx={{ alignItems: 'baseline', justifyContent: 'space-between' }}>
        <Typography variant="caption" color="text.secondary">
          {label}
        </Typography>
        <Typography variant="caption">{Math.round(river[key] * 100) / 100}</Typography>
      </Stack>
      <Tooltip title={hint} placement="left">
        <Slider
          size="small"
          data-testid={`river-sel-${key}`}
          min={min}
          max={max}
          step={step}
          value={river[key]}
          // Live dragging would re-draw the water on every pixel; commit on release.
          onChangeCommitted={(_, v) => void redrawRiver(editor, river.id, { [key]: v as number })}
          aria-label={label}
          sx={{ py: 0.5 }}
        />
      </Tooltip>
    </Stack>
  );

  const toggle = (key: 'fadeIn' | 'taper', label: string, hint: string) => (
    <Tooltip key={key} title={hint} placement="left">
      <FormControlLabel
        sx={{ m: 0, justifyContent: 'space-between', width: '100%' }}
        labelPlacement="start"
        label={<Typography variant="caption">{label}</Typography>}
        control={<Switch size="small" data-testid={`river-sel-${key}`} checked={river[key]} onChange={(_, v) => void redrawRiver(editor, river.id, { [key]: v })} slotProps={{ input: { 'aria-label': label } }} />}
      />
    </Tooltip>
  );

  return (
    <SelectionCard
      testId="river-selection"
      title="river"
      subtitle={`${points} points · drag a handle to move the course · Del erases it`}
      actions={
        <>
          <Tooltip title="Lay this river again with fresh noise - the same course, a different wander and different banks (one undo step)">
            <Button size="small" variant="outlined" data-testid="river-sel-redraw" sx={{ minHeight: su(26) }} onClick={() => void redrawRiver(editor, river.id, { seed: (river.seed + 1) >>> 0 })}>
              Re-roll
            </Button>
          </Tooltip>
          <Tooltip title="Take this river out of the map (Del)">
            <Button size="small" color="error" data-testid="river-sel-remove" sx={{ minHeight: su(26) }} onClick={() => void removeRiver(editor, river.id).then(() => selectRiver(editor, null))}>
              Erase
            </Button>
          </Tooltip>
          <Button size="small" data-testid="river-sel-done" sx={{ minHeight: su(26) }} onClick={() => selectRiver(editor, null)}>
            Done
          </Button>
        </>
      }
    >
      <RiverNameField key={river.id} riverId={river.id} />
      {slider('width', 'Width', RIVER_LIMITS.width.min, 256, 1, 'Width at the mouth, world px')}
      {slider('meander', 'Meander distance', 0, 400, 2, 'How far it wanders off the clicked course')}
      {slider('roughness', 'Roughness', 0, 1, 0.05, 'Ragged banks')}
      {toggle('fadeIn', 'Source fade-in', 'The river starts as a hairline and widens from its source')}
      {toggle('taper', 'Width tapering', 'Narrow at the source, full width at the mouth')}
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
        Re-drawing erases this river&apos;s old water first - freshwater painted by hand under it does not come back.
      </Typography>
    </SelectionCard>
  );
}
