/** The two things every editor menu needs (Plan/11 UI1): a section heading and a key hint.
 *
 * The key hint exists so no menu ever writes a key as a literal (target T6). Pass it the value
 * `useEditorKeymap().keyFor(...)` returned - if the DM remaps the key in the `?` sheet, the menu
 * says the new one, and `menuKeys.test.ts` fails the build if a literal creeps back in. */
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { su } from '../../theme/uiScale';

/** An overline heading between menu sections (W3). Not a MenuItem: it is not selectable. */
export function MenuSection({ label, first }: { label: string; first?: boolean }) {
  return (
    <Typography
      variant="overline"
      component="div"
      sx={{ px: 1.5, pt: first ? 0.5 : 1, pb: 0.25, fontSize: su(11), lineHeight: 1.6, color: 'text.secondary', letterSpacing: '0.08em' }}
    >
      {label}
    </Typography>
  );
}

/** The live key of a menu item, right-aligned. `k` comes from the keymap; '' draws nothing. */
export function MenuKey({ k }: { k: string }) {
  if (!k) return null;
  return (
    <Box component="span" sx={{ ml: 3, fontSize: su(11), color: 'text.secondary', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
      {k}
    </Box>
  );
}
