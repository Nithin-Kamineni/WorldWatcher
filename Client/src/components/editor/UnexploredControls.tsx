/** Plan/10 GLB1 chrome for the Unexplored ("terra incognita") blackout of an atlas map:
 *
 *   - `UnexploredToolOptions`: the F / Shift+F tools' panel - Reveal / Hide switch, the look
 *     (style, edge, GM veil, label), "Preview as players", and the area actions (reveal a
 *     territory, the lasso selection, everything / hide everything). Size and softness are the
 *     generic sliders above it (EditorToolOptions). Plan/11 UI2: Size, "Players see" and
 *     "Preview as players" are the essentials, the rest is under "More"; the Reveal / Hide pair
 *     picks the TOOL (like the strip), so it is not one of the tool's fields.
 *   - `UnexploredPreviewButton`: the view cluster's eye (Plan/11 UI1 moved it there from the top
 *     bar) - same state as the panel's switch and `unexplored.preview`.
 *   - (`unexploredMenuItems.tsx`: the Map menu's entries.)
 *
 * Every action calls core/unexplored/unexploredActions.ts - the same code the automation runs. */
import { useMemo, useState, type ReactElement } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import {
  findUnexploredLayer,
  UNEXPLORED_STYLE_LABELS,
  UNEXPLORED_STYLES,
  unexploredFraction,
  unexploredParams,
  type UnexploredStyle,
} from '../../editor/core/document/unexplored';
import type { Editor } from '../../editor/core/Editor';
import { gridActive } from '../../editor/core/overlay/grid';
import { hideArea, revealArea, setUnexploredLook, setUnexploredPreview, unexploredUi } from '../../editor/core/unexplored/unexploredActions';
import {
  REVEAL_BY,
  REVEAL_BY_LABEL,
  revealByOf,
  revealDraft,
  revealPathWidth,
  setRevealBy,
  setRevealPathWidth,
  UNEXPLORED_HIDE_TOOL_ID,
  UNEXPLORED_REVEAL_TOOL_ID,
  type RevealBy,
} from '../../editor/core/tools/unexploredTools';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';
import { useEditorKeymap, withKey } from './editorKeymap';
import { ToolField } from './ToolFields';

/** Swatches beside the style names (what players see). */
const STYLE_SWATCH: Record<UnexploredStyle, string> = {
  parchment: 'repeating-linear-gradient(45deg, #e8d6a8 0 5px, #d9c48f 5px 6px)',
  black: '#0b0b0d',
  mist: 'radial-gradient(circle at 35% 40%, #ffffff, #d6dde3)',
};

/** Share of the map still unexplored, recomputed only when the mask changes. */
function useUnexploredShare(editor: Editor): number | null {
  const layer = findUnexploredLayer(editor.doc);
  const store = layer ? editor.raster.get(layer.id) : undefined;
  const version = store?.version ?? -1;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (store ? unexploredFraction(store) : null), [store, version]);
}

const REVEAL_BY_CAPTION: Record<RevealBy, string | null> = {
  brush: null,
  path: 'Click points, double-click to finish - or click a drawn path',
  territory: 'Click inside a territory',
  cell: 'Click or drag across cells',
};

/** Plan 12 S10 R8: "Reveal by" (Brush | Path | Territory | Cell) and Path's band width - rendered
 * above the generic size / softness rows, which EditorToolOptions hides where the mode doesn't use
 * them (`unexploredFieldHidden`). */
export function UnexploredRevealBy() {
  const editor = useEditor();
  useEditorVersion();
  const by = revealByOf(editor);
  const draftPts = revealDraft(editor).points.length / 2;
  const long = Math.max(editor.doc.canvas.width, editor.doc.canvas.height);
  const maxWidth = Math.max(64, Math.round(long * 0.1));
  const width = Math.min(maxWidth, revealPathWidth(editor));
  const gridless = by === 'cell' && !gridActive(editor.doc.canvas.grid);
  const caption = REVEAL_BY_CAPTION[by];
  return (
    <Stack spacing={1} sx={{ mb: 1 }}>
      <ToolField id="revealBy">
        <Box>
          <Typography variant="caption" color="text.secondary">
            Reveal by
          </Typography>
          <ToggleButtonGroup exclusive size="small" fullWidth value={by} onChange={(_, v: RevealBy | null) => v && setRevealBy(editor, v)} aria-label="Reveal by" data-testid="unexplored-reveal-by">
            {REVEAL_BY.map((b) => (
              <ToggleButton key={b} value={b} data-testid={`unexplored-reveal-by-${b}`} sx={{ textTransform: 'none', px: 0.5 }}>
                {REVEAL_BY_LABEL[b]}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </Box>
      </ToolField>
      {by === 'path' && (
        <ToolField id="pathWidth">
          <Box>
            <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
              <Typography variant="caption">Path width</Typography>
              <Typography variant="caption" color="text.secondary">
                {Math.round(width)}px
              </Typography>
            </Stack>
            <Slider size="small" aria-label="Reveal path width" min={8} max={maxWidth} step={4} value={width} onChange={(_, v) => setRevealPathWidth(editor, v as number)} data-testid="unexplored-path-width" />
          </Box>
        </ToolField>
      )}
      {caption && (
        <Typography variant="caption" color="text.secondary" data-testid="unexplored-reveal-by-caption">
          {by === 'path' && draftPts > 0 ? `${draftPts} point${draftPts === 1 ? '' : 's'} - double-click or Enter to finish, Esc to cancel, Backspace drops the last` : caption}
          {gridless ? ' (no grid on this map: hexes of the Size below)' : ''}
        </Typography>
      )}
    </Stack>
  );
}

export function UnexploredToolOptions() {
  const editor = useEditor();
  useEditorVersion();
  const keys = useEditorKeymap();
  const layer = findUnexploredLayer(editor.doc);
  const look = unexploredParams(layer);
  const preview = unexploredUi(editor).preview;
  const share = useUnexploredShare(editor);
  const reveal = editor.activeToolId !== UNEXPLORED_HIDE_TOOL_ID;
  const [territory, setTerritory] = useState('');
  const [labelDraft, setLabelDraft] = useState<string | null>(null);
  const territories = editor.doc.regions.filter((r) => r.points.length >= 6);
  const noLayer = !layer ? 'Nothing is unexplored yet - hide part of the map first' : null;
  const noSel = !editor.selection.active ? 'Draw a selection with the lasso (L) first' : null;
  const commitLabel = () => {
    if (labelDraft === null) return;
    void setUnexploredLook(editor, { label: labelDraft });
    setLabelDraft(null);
  };

  return (
    <Stack spacing={1.25} sx={{ mt: 1.25 }} data-testid="unexplored-options">
      <ToggleButtonGroup exclusive size="small" fullWidth value={reveal ? 'reveal' : 'hide'} onChange={(_, v: 'reveal' | 'hide' | null) => v && editor.setTool(v === 'reveal' ? UNEXPLORED_REVEAL_TOOL_ID : UNEXPLORED_HIDE_TOOL_ID)} aria-label="Reveal or hide">
        <ToggleButton value="reveal" data-testid="unexplored-mode-reveal">
          {withKey('Reveal', keys.keyFor(`tool.${UNEXPLORED_REVEAL_TOOL_ID}`))}
        </ToggleButton>
        <ToggleButton value="hide" data-testid="unexplored-mode-hide">
          {withKey('Hide', keys.keyFor(`tool.${UNEXPLORED_HIDE_TOOL_ID}`))}
        </ToggleButton>
      </ToggleButtonGroup>

      <ToolField id="playersSee">
        <TextField
          select
          fullWidth
          size="small"
          label="Players see"
          value={look.style}
          onChange={(e) => void setUnexploredLook(editor, { style: e.target.value as UnexploredStyle })}
          slotProps={{ htmlInput: { 'data-testid': 'unexplored-style' } }}
        >
          {UNEXPLORED_STYLES.map((s) => (
            <MenuItem key={s} value={s}>
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <Box sx={{ width: su(18), height: su(14), borderRadius: 0.5, border: 1, borderColor: 'divider', background: STYLE_SWATCH[s] }} />
                <span>{s === 'parchment' ? 'Parchment "terra incognita"' : UNEXPLORED_STYLE_LABELS[s]}</span>
              </Stack>
            </MenuItem>
          ))}
        </TextField>
      </ToolField>

      <ToolField id="edge">
        <Box>
          <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
            <Typography variant="caption">Edge</Typography>
            <Typography variant="caption" color="text.secondary">
              {look.edge < 0.25 ? 'crisp' : look.edge < 0.7 ? 'soft' : 'very soft'}
            </Typography>
          </Stack>
          <Slider size="small" aria-label="Unexplored edge softness" min={0} max={1} step={0.05} defaultValue={look.edge} key={`e${look.edge}`} onChangeCommitted={(_, v) => void setUnexploredLook(editor, { edge: v as number })} />
        </Box>
      </ToolField>
      <ToolField id="gmVeil">
        <Box>
          <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
            <Typography variant="caption">GM veil</Typography>
            <Typography variant="caption" color="text.secondary">
              {Math.round(look.gmOpacity * 100)}%
            </Typography>
          </Stack>
          <Slider size="small" aria-label="GM veil opacity" min={0.1} max={0.95} step={0.05} defaultValue={look.gmOpacity} key={`g${look.gmOpacity}`} onChangeCommitted={(_, v) => void setUnexploredLook(editor, { gmOpacity: v as number })} />
        </Box>
      </ToolField>
      <ToolField id="words">
        <TextField
          size="small"
          fullWidth
          label="Words across it (optional)"
          placeholder="Terra incognita"
          value={labelDraft ?? look.label ?? ''}
          onChange={(e) => setLabelDraft(e.target.value)}
          onBlur={commitLabel}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitLabel();
          }}
          slotProps={{ htmlInput: { maxLength: 64, 'data-testid': 'unexplored-label' } }}
        />
      </ToolField>
      <ToolField id="preview">
        <FormControlLabel
          control={<Switch size="small" checked={preview} onChange={(_, v) => setUnexploredPreview(editor, v)} slotProps={{ input: { 'aria-label': 'Preview as players', 'data-testid': 'unexplored-preview-switch' } as Record<string, unknown> }} />}
          label={<Typography variant="body2">Preview as players</Typography>}
        />
      </ToolField>

      <Divider />
      <ToolField id="revealTerritory">
        <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
          <TextField select size="small" label="Territory" value={territory} onChange={(e) => setTerritory(e.target.value)} sx={{ flex: 1, minWidth: 0 }} disabled={!territories.length} slotProps={{ htmlInput: { 'data-testid': 'unexplored-territory' } }}>
            {territories.map((t) => (
              <MenuItem key={t.id} value={t.id}>
                {t.name?.trim() || `Territory ${t.id.slice(-4)}`}
              </MenuItem>
            ))}
          </TextField>
          <Tooltip title={noLayer ?? (territory ? 'Reveal everything inside its outline' : 'Pick a territory')}>
            <span>
              <Button size="small" variant="outlined" disabled={!!noLayer || !territory} onClick={() => void revealArea(editor, { kind: 'territory', id: territory })} data-testid="unexplored-reveal-territory">
                Reveal
              </Button>
            </span>
          </Tooltip>
        </Stack>
      </ToolField>
      <ToolField id="areaActions">
        <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.75 }}>
          <ActionButton why={noLayer ?? noSel} label="Reveal selection" onClick={() => void revealArea(editor, { kind: 'selection' })} testId="unexplored-reveal-selection" />
          <ActionButton why={noSel} label="Hide selection" onClick={() => void hideArea(editor, { kind: 'selection' })} testId="unexplored-hide-selection" />
          <ActionButton why={null} label="Hide everything" onClick={() => void hideArea(editor, { kind: 'all' })} testId="unexplored-hide-all" />
          <ActionButton why={noLayer} label="Reveal everything" onClick={() => void revealArea(editor, { kind: 'all' })} testId="unexplored-reveal-all" />
        </Stack>
      </ToolField>
      <Typography variant="caption" color="text.secondary" data-testid="unexplored-share">
        {share === null || share === 0 ? 'Nothing is unexplored - players see the whole map.' : `${Math.round(share * 100)}% of the map is unexplored. Players never see under it: the player render draws it, and pins, names and territories under it are left out.`}
      </Typography>
    </Stack>
  );
}

function ActionButton({ why, label, onClick, testId }: { why: string | null; label: string; onClick: () => void; testId: string }): ReactElement {
  return (
    <Tooltip title={why ?? ''}>
      <span>
        <Button size="small" variant="outlined" disabled={!!why} onClick={onClick} data-testid={testId}>
          {label}
        </Button>
      </span>
    </Tooltip>
  );
}

/** The view cluster's eye (Plan/11 §3.6; it was a top-bar button until UI1): whose view the
 * canvas is drawing. It says which one it is rather than what clicking it would do, because the
 * one thing that must never happen is forgetting the preview is on - the canvas also takes an
 * amber frame while it is (EditorPage's players-preview banner). Atlas maps with a blackout. */
export function UnexploredPreviewButton() {
  const editor = useEditor();
  useEditorVersion();
  if (editor.doc.mode !== 'atlas' || !findUnexploredLayer(editor.doc)) return null;
  const on = unexploredUi(editor).preview;
  return (
    <Tooltip title={on ? 'Showing the map as players see it - click for the GM view (veil and dashed edge)' : 'Preview as players: the unexplored blackout, GM-only layers and GM-only pins exactly as the player map shows them'}>
      <Button
        size="small"
        onClick={() => setUnexploredPreview(editor, !on)}
        aria-pressed={on}
        aria-label={on ? 'Previewing as players' : 'GM view'}
        data-testid="unexplored-preview"
        startIcon={on ? <VisibilityIcon sx={{ fontSize: su(16) }} /> : <VisibilityOffIcon sx={{ fontSize: su(16) }} />}
        sx={{
          height: su(28),
          minWidth: 0,
          px: 1,
          ml: 0.25,
          whiteSpace: 'nowrap',
          fontSize: su(12),
          textTransform: 'none',
          borderRadius: `${su(8)}px`,
          color: on ? 'warning.main' : 'text.secondary',
          bgcolor: on ? 'action.selected' : 'transparent',
          '& .MuiButton-startIcon': { mr: 0.5 },
        }}
      >
        {on ? 'Players' : 'GM'}
      </Button>
    </Tooltip>
  );
}
