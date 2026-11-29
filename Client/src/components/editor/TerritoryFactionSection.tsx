import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import FormControlLabel from '@mui/material/FormControlLabel';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import ShieldOutlinedIcon from '@mui/icons-material/ShieldOutlined';
import LinkOffIcon from '@mui/icons-material/LinkOff';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import type { RegionItem } from '../../editor/core/document/vector';
import { editorTerritoryColour, linkTerritoryFaction, territoryFaction } from '../../editor/core/atlas/territoryFaction';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { openFactionPicker } from './atlasUi';

/** The territory panel's faction section (Phase 8, 5R / Q7): which faction the selected territory
 * belongs to (any campaign of the world) - it then draws in the faction's colour - and whether
 * that is a secret ("GM-only": players see the shape, not the faction). One undo step each. */
export function TerritoryFactionSection({ territory }: { territory: RegionItem }) {
  const editor = useEditor();
  const f = territoryFaction(editor, territory);
  const colour = editorTerritoryColour(editor, territory);
  const linked = !!territory.factionId;
  const missing = !!f?.missing;
  const open = (e: React.MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    openFactionPicker(editor, territory.id, { x: r.left - 400, y: r.top });
  };
  return (
    <Box data-testid="territory-faction" sx={{ p: 1, borderRadius: 2, border: 1, borderColor: linked ? alpha(colour, 0.55) : 'divider', bgcolor: linked ? alpha(colour, 0.08) : 'transparent' }}>
      <Typography variant="caption" sx={{ fontWeight: 600 }}>
        Faction
      </Typography>
      {linked ? (
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mt: 0.5 }}>
          <Box sx={{ width: su(26), height: su(26), borderRadius: 1, bgcolor: colour, display: 'grid', placeItems: 'center', color: '#fff', boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.2)', flexShrink: 0 }}>
            <ShieldOutlinedIcon sx={{ fontSize: su(16) }} />
          </Box>
          <Box sx={{ minWidth: 0, flex: 1 }}>
            <Typography variant="body2" noWrap sx={{ fontWeight: 700, color: missing ? 'error.main' : undefined }} data-testid="territory-faction-name">
              {missing ? 'Missing faction' : (f?.name ?? '…')}
            </Typography>
            <Typography variant="caption" color="text.secondary" noWrap component="div">
              {missing ? 'Deleted - the territory keeps its own colour' : `Colour from the faction · ${colour}`}
            </Typography>
          </Box>
          {missing && <WarningAmberIcon color="error" fontSize="small" />}
        </Stack>
      ) : (
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.25 }}>
          Link a faction and the territory takes its colour; the Atlas opens the faction on click.
        </Typography>
      )}
      {f?.campaignName && <Chip size="small" variant="outlined" label={f.campaignName} sx={{ mt: 0.75, height: su(20), fontSize: su(10.5) }} />}
      <Stack direction="row" sx={{ gap: 0.5, mt: 1, flexWrap: 'wrap' }}>
        <Button size="small" variant={linked ? 'outlined' : 'contained'} startIcon={<ShieldOutlinedIcon />} onClick={open} data-testid="territory-link-faction">
          {linked ? 'Change faction' : 'Link faction…'}
        </Button>
        {linked && (
          <Tooltip title="The territory goes back to its own colour">
            <Button size="small" variant="outlined" startIcon={<LinkOffIcon />} onClick={() => void linkTerritoryFaction(editor, territory.id, null)} data-testid="territory-clear-faction">
              Clear
            </Button>
          </Tooltip>
        )}
      </Stack>
      <Tooltip title="Players see the shape, but not which faction it is (or its name)" placement="left">
        <FormControlLabel
          sx={{ mt: 0.5, ml: 0 }}
          control={<Switch size="small" checked={!!territory.gmOnly} onChange={(e) => void linkTerritoryFaction(editor, territory.id, undefined, e.target.checked)} slotProps={{ input: { 'aria-label': 'GM-only (secret faction)', 'data-testid': 'territory-gm-only' } as Record<string, unknown> }} />}
          label={<Typography variant="body2">GM-only (secret faction)</Typography>}
        />
      </Tooltip>
    </Box>
  );
}
