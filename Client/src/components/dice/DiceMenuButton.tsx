import { useState } from 'react';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Popover from '@mui/material/Popover';
import Box from '@mui/material/Box';
import CasinoIcon from '@mui/icons-material/CasinoOutlined';
import { DicePanel } from './DicePanel';
import { su } from '../../theme/uiScale';

/** The rest of the dice beside the top bar's d20 (D8). The map page has the full DicePanel in
 * its sidebar; the Play page only had a one-tap d20, so a 2d6+3 or a d8 meant leaving the
 * session. This opens that same panel - count, modifier, d4-d20, history - in a popover, so
 * there is still exactly one dice UI to maintain. */
export function DiceMenuButton() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <Tooltip title="More dice (d4-d20, count, modifier)">
        <IconButton size="small" aria-label="More dice" onClick={(e) => setAnchor(e.currentTarget)} sx={{ flexShrink: 0 }}>
          <CasinoIcon sx={{ fontSize: su(20) }} />
        </IconButton>
      </Tooltip>
      <Popover
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        <Box sx={{ width: su(300), height: su(440) }}>
          <DicePanel />
        </Box>
      </Popover>
    </>
  );
}
