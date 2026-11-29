import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddLocationAltOutlinedIcon from '@mui/icons-material/AddLocationAltOutlined';
import LockPersonIcon from '@mui/icons-material/LockPerson';
import PersonOutlineIcon from '@mui/icons-material/PersonOutlineOutlined';
import { SUGGESTED_PIN_GROUPS, pinGroupStyle, type PinGlyph } from '../../editor/core/document/pins';
import type { Layer } from '../../editor/core/document/types';
import { addPinGroup, pinGroups, updatePinGroup } from '../../editor/core/atlas/pinActions';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { GlyphPicker, Marker } from './PinToolOptions';

/** "Add pin group": the four suggested groups (Cities, Dungeons, Quests, GM notes [GM-only]) not
 * yet on the map, plus a custom one. A button (pin panel) or a menu (layers panel's + menu). */
export function AddPinGroupMenu({ variant, onDone }: { variant: 'button' | 'items'; onDone?: () => void }) {
  const editor = useEditor();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const have = new Set(pinGroups(editor).map((g) => g.name.toLowerCase()));
  const add = (init: Parameters<typeof addPinGroup>[1]) => {
    setAnchor(null);
    onDone?.();
    void addPinGroup(editor, init);
  };
  const items = [
    <Typography key="h" variant="caption" color="text.secondary" sx={{ px: 2, pt: 0.5, pb: 0.25, display: 'block', fontWeight: 600 }}>
      Pin groups
    </Typography>,
    ...SUGGESTED_PIN_GROUPS.map((g) => (
      <MenuItem key={g.name} dense disabled={have.has(g.name.toLowerCase())} onClick={() => add(g)} data-testid={`add-pin-group-${g.name.toLowerCase().replace(/\s+/g, '-')}`}>
        <ListItemIcon>
          <Marker colour={g.colour} glyph={g.glyph} size={su(20)} />
        </ListItemIcon>
        <ListItemText primary={g.name} secondary={g.gmOnly ? 'GM-only - hidden from players' : undefined} />
      </MenuItem>
    )),
    <MenuItem key="custom" dense onClick={() => add({ name: uniqueName(have), colour: '#2f5d8a', glyph: 'pin' })} data-testid="add-pin-group-custom">
      <ListItemIcon>
        <AddLocationAltOutlinedIcon fontSize="small" />
      </ListItemIcon>
      <ListItemText primary="Custom pin group" secondary="Rename it in the layers panel" />
    </MenuItem>,
  ];
  if (variant === 'items') return <>{items}</>;
  return (
    <>
      <Button size="small" variant="outlined" startIcon={<AddLocationAltOutlinedIcon />} onClick={(e) => setAnchor(e.currentTarget)} data-testid="add-pin-group">
        Add pin group
      </Button>
      <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)}>
        {items}
      </Menu>
    </>
  );
}

function uniqueName(have: Set<string>): string {
  for (let i = 1; ; i++) {
    const n = i === 1 ? 'Pin group' : `Pin group ${i}`;
    if (!have.has(n.toLowerCase())) return n;
  }
}

/** The active pin group's look in its layer row: colour swatch and glyph (one undo step each). */
export function PinGroupLayerControls({ layer }: { layer: Layer }) {
  const editor = useEditor();
  const style = pinGroupStyle(layer);
  return (
    <Stack spacing={1} sx={{ pl: 1, pr: 1, pt: 0.5, pb: 0.75 }} onClick={(e) => e.stopPropagation()} data-testid="pin-group-controls">
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
        <Marker colour={style.colour} glyph={style.glyph} size={su(26)} />
        <Typography variant="caption" sx={{ flex: 1 }}>
          Colour
        </Typography>
        <Tooltip title="Group colour - every pin in the group">
          <Box
            component="input"
            type="color"
            aria-label={`Colour of ${layer.name}`}
            data-testid="pin-group-colour"
            key={style.colour}
            defaultValue={style.colour}
            onBlur={(e: React.FocusEvent<HTMLInputElement>) => e.target.value !== style.colour && void updatePinGroup(editor, layer.id, { colour: e.target.value })}
            sx={{ width: su(36), height: su(22), p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer' }}
          />
        </Tooltip>
      </Stack>
      <GlyphPicker
        colour={style.colour}
        value={style.glyph === 'pin' ? null : style.glyph}
        fallback="pin"
        label="Group glyph"
        defaultLabel="By link type"
        onChange={(g: PinGlyph | null) => void updatePinGroup(editor, layer.id, { glyph: g ?? 'pin' })}
      />
    </Stack>
  );
}

/** The GM-only switch every layer row shows on atlas maps (a GM-only layer, and everything on it,
 * never reaches players). */
export function GmOnlyToggle({ layer }: { layer: Layer }) {
  const editor = useEditor();
  const on = layer.gmOnly;
  return (
    <Tooltip title={on ? 'GM-only - hidden from players (click to show to players)' : 'Shown to players (click to make GM-only)'}>
      <IconButton
        size="small"
        aria-label={on ? `Show ${layer.name} to players` : `Make ${layer.name} GM-only`}
        aria-pressed={on}
        data-testid={`layer-gm-${layer.id}`}
        onClick={(e) => {
          e.stopPropagation();
          void editor.setLayer(layer.id, { gmOnly: !on }, on ? `Show "${layer.name}" to players` : `Make "${layer.name}" GM-only`);
        }}
        sx={{ color: on ? 'warning.main' : 'text.disabled' }}
      >
        {on ? <LockPersonIcon sx={{ fontSize: su(16) }} /> : <PersonOutlineIcon sx={{ fontSize: su(16), opacity: 0.6 }} />}
      </IconButton>
    </Tooltip>
  );
}

