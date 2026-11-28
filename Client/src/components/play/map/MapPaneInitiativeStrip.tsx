import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import SkipNextIcon from '@mui/icons-material/SkipNext';
import SkipPreviousIcon from '@mui/icons-material/SkipPrevious';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import PlayCircleOutlineIcon from '@mui/icons-material/PlayCircleOutlined';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import FormatListNumberedIcon from '@mui/icons-material/FormatListNumbered';
import { TokenThumbnail } from '../../map/TokenThumbnail';
import type { InitiativeState } from '../../../types/initiative';
import type { PlacedToken } from '../../../types/token';
import type { Encounter } from '../../../types/encounter';
import { sortInitiative } from '../../../utils/combat';
import { su } from '../../../theme/uiScale';

interface MapPaneInitiativeStripProps {
  initiative: InitiativeState;
  tokens: PlacedToken[];
  encounters: Encounter[];
  onPrevious: () => void;
  onNext: () => void;
  onStart: () => void;
  onRunEncounter: (encounterId: string) => void;
  onShowToken: (token: PlacedToken) => void;
  /** Opens the full initiative panel (typed rolls, locks, End / Cancel encounter) - PM3. */
  onOpenInitiative: (anchor: HTMLElement) => void;
  /** Hotkey labels for the tooltips, e.g. "N". */
  nextLabel: string;
  previousLabel: string;
}

function hpLabel(token: PlacedToken): string {
  return token.hp ? `${token.hp.current}/${token.hp.max}` : '';
}

/** One combatant as a chip: portrait, name, HP. Clicking opens its stat block in Items. */
function Combatant({ token, current, onShow }: { token: PlacedToken; current: boolean; onShow: (t: PlacedToken) => void }) {
  return (
    <Box
      component="button"
      type="button"
      onClick={() => onShow(token)}
      title={`${token.name} - open its stat block`}
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 0.75,
        minWidth: 0,
        border: 0,
        bgcolor: 'transparent',
        color: 'inherit',
        cursor: 'pointer',
        p: 0,
        font: 'inherit',
        opacity: current ? 1 : 0.75,
      }}
    >
      <TokenThumbnail src={token.imageSrc} name={token.name} size={su(current ? 30 : 22)} border={current ? '2px solid #f5c518' : undefined} />
      <Box sx={{ minWidth: 0, textAlign: 'left' }}>
        <Typography variant="body2" noWrap sx={{ fontWeight: current ? 700 : 500, lineHeight: 1.2 }}>
          {token.name}
        </Typography>
        {token.hp && (
          <Typography variant="caption" color="text.secondary" noWrap sx={{ display: 'block', lineHeight: 1.1 }}>
            HP {hpLabel(token)}
          </Typography>
        )}
      </Box>
    </Box>
  );
}

/**
 * The Map pane's initiative row (full tier only): whose turn it is and who is next, Prev / Next,
 * and the two ways a fight starts - Start combat with what is on the board, or Run encounter,
 * which is the map page's Run-on-map logic (useMapSession.handleRunEncounter) behind a menu.
 * The list button opens the map page's own InitiativePanel in a popover for everything else:
 * typing each PC's d20, locks, Roll / Cancel roll, End and Cancel encounter (PM3).
 */
export function MapPaneInitiativeStrip({
  initiative,
  tokens,
  encounters,
  onPrevious,
  onNext,
  onStart,
  onRunEncounter,
  onShowToken,
  onOpenInitiative,
  nextLabel,
  previousLabel,
}: MapPaneInitiativeStripProps) {
  const [runAnchor, setRunAnchor] = useState<HTMLElement | null>(null);
  const active = initiative.status === 'active';
  const tokenById = new Map(tokens.map((t) => [t.id, t]));
  const order = sortInitiative(initiative.entries).filter((e) => tokenById.has(e.tokenId));
  const currentIndex = order.findIndex((e) => e.id === initiative.currentEntryId);
  const current = currentIndex >= 0 ? tokenById.get(order[currentIndex].tokenId) : undefined;
  const next = order.length > 1 && currentIndex >= 0 ? tokenById.get(order[(currentIndex + 1) % order.length].tokenId) : undefined;

  const runMenu = (
    <>
      <Button
        size="small"
        variant={active ? 'text' : 'outlined'}
        startIcon={<PlayCircleOutlineIcon fontSize="small" />}
        endIcon={<ArrowDropDownIcon fontSize="small" />}
        onClick={(e) => setRunAnchor(e.currentTarget)}
        disabled={encounters.length === 0}
        sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}
      >
        {active ? 'Add encounter' : 'Run encounter'}
      </Button>
      <Menu
        anchorEl={runAnchor}
        open={!!runAnchor}
        onClose={() => setRunAnchor(null)}
        slotProps={{ paper: { sx: { maxHeight: su(420) } } }}
      >
        {encounters.map((enc) => (
          <MenuItem
            key={enc.id}
            onClick={() => {
              setRunAnchor(null);
              onRunEncounter(enc.id);
            }}
          >
            <ListItemText
              primary={enc.name}
              secondary={enc.resolutionType === 'random_table' ? 'Random - roll it on the full map first' : `${enc.creatures.reduce((n, c) => n + c.quantity, 0)} creatures`}
            />
          </MenuItem>
        ))}
      </Menu>
    </>
  );

  const initiativeButton = (
    <Tooltip title="Initiative - type rolls, End or Cancel encounter">
      <IconButton size="small" aria-label="Open initiative" onClick={(e) => onOpenInitiative(e.currentTarget)} sx={{ flexShrink: 0 }}>
        <FormatListNumberedIcon fontSize="small" />
      </IconButton>
    </Tooltip>
  );

  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        px: 1,
        py: 0.5,
        minHeight: su(44),
        borderBottom: 1,
        borderColor: 'divider',
        bgcolor: 'background.default',
        minWidth: 0,
      }}
    >
      {active ? (
        <>
          <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0, fontWeight: 600 }}>
            Round {initiative.round}
          </Typography>
          <Tooltip title={`Previous turn (${previousLabel})`}>
            <IconButton size="small" aria-label="Previous turn" onClick={onPrevious}>
              <SkipPreviousIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, minWidth: 0, flex: 1, overflow: 'hidden' }}>
            {current ? <Combatant token={current} current onShow={onShowToken} /> : <Typography variant="body2">-</Typography>}
            {next && (
              <>
                <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>
                  next
                </Typography>
                <Combatant token={next} current={false} onShow={onShowToken} />
              </>
            )}
          </Box>
          <Tooltip title={`Next turn (${nextLabel})`}>
            <Button size="small" variant="contained" endIcon={<SkipNextIcon fontSize="small" />} onClick={onNext} sx={{ flexShrink: 0 }}>
              Next
            </Button>
          </Tooltip>
          {runMenu}
          {initiativeButton}
        </>
      ) : (
        <>
          <Typography variant="body2" color="text.secondary" noWrap sx={{ flex: 1, minWidth: 0 }}>
            {initiative.status === 'rolling' ? 'Initiative rolled - start when ready.' : 'No combat running.'}
          </Typography>
          <Button
            size="small"
            variant="contained"
            startIcon={<PlayArrowIcon fontSize="small" />}
            onClick={onStart}
            disabled={tokens.length === 0 && initiative.status !== 'rolling'}
            sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}
          >
            Start combat
          </Button>
          {runMenu}
          {initiativeButton}
        </>
      )}
    </Box>
  );
}
