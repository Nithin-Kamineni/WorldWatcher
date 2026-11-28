import { useState } from 'react';
import Popover from '@mui/material/Popover';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { parseQuickHpInput, type QuickHpParse } from '../../utils/combat';
import { su } from '../../theme/uiScale';

interface QuickHpPopoverProps {
  anchorPosition: { top: number; left: number };
  /** Who it applies to, for the heading. */
  targetLabel: string;
  /** The key that opened it - the first character of the entry, so no keystroke is lost. */
  initialValue: string;
  onSubmit: (result: QuickHpParse) => void;
  onClose: () => void;
}

/**
 * Select a token and type (report.md: "damage one token, 3 -> 2"): the box opens on the first
 * digit, "-" or "+" and Enter applies it. "-7" or "7" damages, "+5" heals, "2d6+3" rolls once.
 * Parsing lives in utils/combat parseQuickHpInput, dice through utils/dice.
 */
export function QuickHpPopover({ anchorPosition, targetLabel, initialValue, onSubmit, onClose }: QuickHpPopoverProps) {
  const [value, setValue] = useState(initialValue);
  // Dice are rolled on submit, not per keystroke - the preview only says what kind of entry it is.
  const isDice = /d/i.test(value);
  const preview = isDice ? null : parseQuickHpInput(value);
  const kindLabel = value.trim().startsWith('+') ? 'Heal' : 'Damage';

  const submit = () => {
    const result = parseQuickHpInput(value);
    if (result) onSubmit(result);
    onClose();
  };

  return (
    <Popover
      open
      onClose={onClose}
      anchorReference="anchorPosition"
      anchorPosition={anchorPosition}
      anchorOrigin={{ vertical: 'center', horizontal: 'center' }}
      transformOrigin={{ vertical: 'center', horizontal: 'center' }}
    >
      <Stack spacing={1} sx={{ p: 2, width: su(260) }}>
        <Typography variant="subtitle2" noWrap>
          {targetLabel}
        </Typography>
        <TextField
          autoFocus
          size="small"
          value={value}
          placeholder="-7, +5 or 2d6+3"
          onChange={(e) => setValue(e.target.value)}
          onFocus={(e) => {
            // Caret after the character that opened the box, not before it.
            const end = e.target.value.length;
            e.target.setSelectionRange(end, end);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              submit();
            }
          }}
          slotProps={{ htmlInput: { 'aria-label': 'Damage or healing amount', inputMode: 'text' } }}
        />
        <Typography variant="caption" color="text.secondary">
          {isDice
            ? `${kindLabel}: roll ${value.replace(/^[+-]/, '')} - Enter to roll and apply`
            : preview
              ? `${preview.kind === 'heal' ? 'Heal' : 'Damage'} ${preview.amount} - Enter to apply`
              : '-N damages, +N heals, dice are rolled'}
        </Typography>
      </Stack>
    </Popover>
  );
}
