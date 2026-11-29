import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CheckIcon from '@mui/icons-material/Check';
import ColorizeIcon from '@mui/icons-material/Colorize';
import { FACTION_PALETTE, factionFallbackColour } from '../../editor/core/atlas/links';
import { su } from '../../theme/uiScale';

const HEX = /^#[0-9a-fA-F]{6}$/;

/** The faction's map colour (map editor Phase 8, 5R): what an atlas territory linked to it is
 * drawn with. "Auto" (null) = the heraldic colour hashed from the faction's id, the same one the
 * map shows when nothing is picked; the 12 palette swatches; or any custom colour. */
export function FactionColourField({ factionId, value, onChange }: { factionId?: string; value: string | null | undefined; onChange: (colour: string | null) => void }) {
  const explicit = value && HEX.test(value) ? value.toLowerCase() : null;
  const auto = factionId ? factionFallbackColour(factionId) : null;
  const custom = explicit && !(FACTION_PALETTE as readonly string[]).includes(explicit) ? explicit : null;
  const size = su(26);
  const swatch = (colour: string, selected: boolean, label: string, onClick: () => void, testId: string) => (
    <Tooltip key={testId} title={label}>
      <ButtonBase
        aria-label={label}
        aria-pressed={selected}
        data-testid={testId}
        onClick={onClick}
        sx={{
          width: size,
          height: size,
          borderRadius: '50%',
          bgcolor: colour,
          color: '#fff',
          boxShadow: selected ? (t) => `0 0 0 2px ${t.palette.background.paper}, 0 0 0 4px ${t.palette.primary.main}` : 'inset 0 0 0 1px rgba(0,0,0,0.25)',
          transition: 'box-shadow 120ms, transform 120ms',
          '&:hover': { transform: 'scale(1.08)' },
        }}
      >
        {selected && <CheckIcon sx={{ fontSize: su(16), filter: 'drop-shadow(0 0 1px rgba(0,0,0,0.8))' }} />}
      </ButtonBase>
    </Tooltip>
  );
  return (
    <Box data-testid="faction-colour-field">
      <Typography variant="body2" sx={{ mb: 0.75 }}>
        Map colour
        <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 1 }}>
          territories linked to this faction on the atlas
        </Typography>
      </Typography>
      <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
        <Tooltip title={auto ? `Auto - ${auto}, picked from the faction's id` : 'Auto - picked from the faction once it is saved'}>
          <ButtonBase
            aria-label="Automatic colour"
            aria-pressed={!explicit}
            data-testid="faction-colour-auto"
            onClick={() => onChange(null)}
            sx={{
              height: size,
              px: 1,
              borderRadius: size,
              gap: 0.5,
              border: 1,
              borderColor: !explicit ? 'primary.main' : 'divider',
              bgcolor: !explicit ? 'action.selected' : 'transparent',
              typography: 'caption',
            }}
          >
            <Box sx={{ width: su(14), height: su(14), borderRadius: '50%', bgcolor: auto ?? 'transparent', backgroundImage: auto ? undefined : 'repeating-linear-gradient(45deg, #888 0 3px, transparent 3px 6px)', boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.25)' }} />
            Auto
          </ButtonBase>
        </Tooltip>
        {FACTION_PALETTE.map((c) => swatch(c, explicit === c, c, () => onChange(c), `faction-colour-${c.slice(1)}`))}
        <Tooltip title="Custom colour">
          <Box
            component="label"
            sx={{
              position: 'relative',
              width: size,
              height: size,
              borderRadius: '50%',
              display: 'grid',
              placeItems: 'center',
              cursor: 'pointer',
              bgcolor: custom ?? 'transparent',
              border: custom ? 0 : 1,
              borderStyle: 'dashed',
              borderColor: 'text.secondary',
              boxShadow: custom ? (t) => `0 0 0 2px ${t.palette.background.paper}, 0 0 0 4px ${t.palette.primary.main}` : undefined,
            }}
          >
            <ColorizeIcon sx={{ fontSize: su(14), color: custom ? '#fff' : 'text.secondary' }} />
            <Box
              component="input"
              type="color"
              aria-label="Custom faction colour"
              data-testid="faction-colour-custom"
              value={explicit ?? auto ?? '#808080'}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange(e.target.value.toLowerCase())}
              sx={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer', width: '100%', height: '100%', p: 0, border: 0 }}
            />
          </Box>
        </Tooltip>
      </Stack>
    </Box>
  );
}
