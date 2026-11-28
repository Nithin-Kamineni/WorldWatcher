import { useEffect, useState } from 'react';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Popover from '@mui/material/Popover';
import Box from '@mui/material/Box';
import CasinoIcon from '@mui/icons-material/CasinoOutlined';
import { DicePanel } from './DicePanel';
import { isDiceHotkey } from '../../utils/hotkeys';
import { su } from '../../theme/uiScale';

/** The rest of the dice beside the top bar's d20 (D8). The map page has the full DicePanel in
 * its sidebar; the Play page only had a one-tap d20, so a 2d6+3 or a d8 meant leaving the
 * session. This opens that same panel - count, modifier, d4-d20, history - in a popover, so
 * there is still exactly one dice UI to maintain.
 *
 * `D` opens it from anywhere with the notation box focused, so "roll 8d6" is `D`, `8d6⏎`
 * (report.md section 1: it was nine clicks on the steppers). The map page binds `D` itself
 * (the rollDice shortcut opens its sidebar's dice section); a page that claims the key with
 * preventDefault keeps it, which is checked after the event has finished dispatching so the
 * order the two listeners were added in does not matter. */
export function DiceMenuButton() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [buttonEl, setButtonEl] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (!buttonEl) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isDiceHotkey(e)) return;
      // Let every other listener see the event first, then honour a claim on it.
      window.setTimeout(() => {
        if (e.defaultPrevented) return;
        setAnchor(buttonEl);
      }, 0);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [buttonEl]);

  return (
    <>
      <Tooltip title="More dice (D) - type 8d6, d20+5…">
        <IconButton
          ref={setButtonEl}
          size="small"
          aria-label="More dice"
          aria-keyshortcuts="D"
          onClick={(e) => setAnchor(e.currentTarget)}
          sx={{ flexShrink: 0 }}
        >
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
        <Box sx={{ width: su(300), height: su(500) }}>
          <DicePanel autoFocusNotation />
        </Box>
      </Popover>
    </>
  );
}
