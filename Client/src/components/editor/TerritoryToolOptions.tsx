import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { BORDER_STYLES, type BorderStyle } from '../../editor/core/document/vector';
import { setNextTerritoryName, startNewTerritory, territoryState } from '../../editor/core/tools/territoryTool';
import { formatArea } from '../../editor/core/vector/polygon';
import type { Editor } from '../../editor/core/Editor';
import {
  TERRITORY_TOOL_ID,
  deleteTerritory,
  moveTerritory,
  numOf,
  renameTerritory,
  selectedTerritory,
  setTerritoryStyle,
  territoryAreaText,
  territoryStyle,
  type TerritoryStyle,
} from '../../editor/core/vector/regionActions';
import { onTerritoryOverlay, territoryOverlay } from '../../editor/core/vector/territoryOverlay';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';
import { TerritoryFactionSection } from './TerritoryFactionSection';
import { SelectionCard } from './SelectionCard';
import { ToolField } from './ToolFields';

const STYLE_LABEL: Record<BorderStyle, string> = { solid: 'Solid', dash: 'Dashed', darkDot: 'Dark dots', gradient: 'Gradient' };

/** The territory tool's options (Plan/03 §7, WD's Regions panel): colour, border width, border
 * style, inner opacity, smoothing, sort order and name, plus the area in map units² and px².
 * With a territory selected the panel shows and edits IT (one undo step per change, on release);
 * the values are also remembered as the tool's options for the next territory (U5). Plan/11 UI2
 * (W12): the selection opens a card with its name, faction, area and order / delete actions, and
 * Name / Colour / Border style / Faction are the essentials - the rest is under "More".
 * Plan/11 UI4 (W12): the area is LIVE - `TerritoryArea` follows the overlay at one re-render a
 * frame, so it counts up while a point is dragged or the draft's rubber band moves, and
 * "+ New territory" arms the one click that starts a territory inside another. */

/** The area readout. It subscribes to the territory overlay (written on every pointer move) and
 * coalesces to one re-render a frame, so only this line re-renders during a drag - not the panel
 * (a panel re-render costs ~4 ms, which is the whole of a drag's frame budget). */
function TerritoryArea({ editor }: { editor: Editor }) {
  const frame = useRef(0);
  const tick = useSyncExternalStore(
    (cb) =>
      onTerritoryOverlay(editor, () => {
        if (frame.current) return;
        frame.current = requestAnimationFrame(() => {
          frame.current = 0;
          cb();
        });
      }),
    () => territoryOverlay(editor).version,
  );
  void tick;
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const units = editor.doc.canvas.units;
  const sel = selectedTerritory(editor);
  const draftArea = territoryState(editor).clicks.length ? territoryOverlay(editor).draftArea : 0;
  const area = sel ? territoryAreaText(editor, sel) : draftArea > 0 ? formatArea(draftArea, units.perPixel, units.name) : null;
  return (
    <Box data-testid="territory-area">
      <Typography variant="caption" sx={{ fontWeight: 600 }}>
        Area
      </Typography>
      <Typography variant="caption" color="text.secondary" component="div">
        {area ?? 'Draw or select a territory'}
      </Typography>
    </Box>
  );
}
export function TerritoryToolOptions() {
  const editor = useEditor();
  useEditorVersion();
  const sel = selectedTerritory(editor);
  const opts = territoryStyle(editor.toolOptions(TERRITORY_TOOL_ID));
  const st = territoryState(editor);
  const shown: TerritoryStyle = sel
    ? { colour: sel.colour, borderWidth: sel.borderWidth, borderStyle: sel.borderStyle, innerOpacity: sel.innerOpacity, smoothing: sel.smoothing ?? 0, sort: sel.sort ?? 0 }
    : opts;
  // Live slider values (committed on release).
  const [live, setLive] = useState<Partial<TerritoryStyle>>({});
  useEffect(() => setLive({}), [sel?.id]);
  const v = { ...shown, ...live };
  const [name, setName] = useState('');
  const selName = sel ? (sel.name ?? '') : null;
  useEffect(() => setName(selName ?? st.nextName), [sel?.id, selName, st.nextName]);

  const remember = (key: keyof TerritoryStyle, value: TerritoryStyle[keyof TerritoryStyle]) => {
    const n = key === 'colour' ? numOf(value as string) : key === 'borderStyle' ? BORDER_STYLES.indexOf(value as BorderStyle) : (value as number);
    editor.setToolOptions(TERRITORY_TOOL_ID, { [key]: n });
  };
  const commit = <K extends keyof TerritoryStyle>(key: K, value: TerritoryStyle[K]) => {
    remember(key, value);
    setLive((l) => {
      const next = { ...l };
      delete next[key];
      return next;
    });
    if (sel) void setTerritoryStyle(editor, sel.id, key, value);
  };
  const slider = (key: 'borderWidth' | 'innerOpacity' | 'smoothing' | 'sort', label: string, min: number, max: number, step: number, hint: string) => (
    <Tooltip title={hint} placement="left">
      <Box>
        <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
          <Typography variant="caption">{label}</Typography>
          <Typography variant="caption" color="text.secondary">
            {step < 1 ? v[key].toFixed(2) : v[key]}
          </Typography>
        </Stack>
        <Slider
          size="small"
          aria-label={label}
          data-testid={`territory-${key}`}
          min={min}
          max={max}
          step={step}
          value={v[key]}
          onChange={(_, x) => setLive((l) => ({ ...l, [key]: x as number }))}
          onChangeCommitted={(_, x) => commit(key, x as number)}
        />
      </Box>
    </Tooltip>
  );

  const saveName = () => {
    if (sel) {
      if ((sel.name ?? '') !== name.trim()) void renameTerritory(editor, sel.id, name);
    } else setNextTerritoryName(editor, name);
  };

  // Name and Area read the selected territory when there is one, and the next territory's when
  // there is not - the same control in either place (Plan/11 UI2 §3.4 (5), W12).
  const nameField = (
    <ToolField id="name">
      <TextField
        size="small"
        fullWidth
        label={sel ? 'Name' : 'Name (next territory)'}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={saveName}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
        slotProps={{ htmlInput: { 'data-testid': 'territory-name' } }}
      />
    </ToolField>
  );
  const areaBlock = <TerritoryArea editor={editor} />;

  return (
    <Stack spacing={1} sx={{ mt: 1 }} data-testid="territory-options">
      {sel ? (
        <SelectionCard
          title="territory"
          count={1}
          testId="territory-selection"
          subtitle={`${sel.name ? `"${sel.name}" · ` : ''}the options below edit it · Esc deselects`}
          actions={
            <>
              <Tooltip title="Bring forward past the next overlapping territory (])">
                <Button size="small" variant="outlined" onClick={() => void moveTerritory(editor, sel.id, 'forward')} data-testid="territory-forward">
                  Forward
                </Button>
              </Tooltip>
              <Tooltip title="Send backward under the next overlapping territory ([)">
                <Button size="small" variant="outlined" onClick={() => void moveTerritory(editor, sel.id, 'backward')} data-testid="territory-backward">
                  Backward
                </Button>
              </Tooltip>
              <Tooltip title="Delete this territory (Del)">
                <Button size="small" color="error" variant="outlined" onClick={() => void deleteTerritory(editor, sel.id)} data-testid="territory-delete">
                  Delete
                </Button>
              </Tooltip>
            </>
          }
        >
          <Stack spacing={1}>
            {nameField}
            {editor.doc.mode === 'atlas' && (
              <ToolField id="faction">
                <TerritoryFactionSection territory={sel} />
              </ToolField>
            )}
            {areaBlock}
          </Stack>
        </SelectionCard>
      ) : (
        <>
          <Typography variant="caption" color="text.secondary">
            {st.clicks.length ? `Drawing: ${st.clicks.length} point${st.clicks.length === 1 ? '' : 's'} · Enter finishes` : 'New territory'}
          </Typography>
          {nameField}
        </>
      )}
      <ToolField id="colour">
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
          <Typography variant="caption" sx={{ minWidth: su(48) }}>
            Colour
          </Typography>
          <Tooltip title="Territory colour (fill and border)">
            <Box
              component="input"
              type="color"
              aria-label="Territory colour"
              data-testid="territory-colour"
              value={v.colour}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setLive((l) => ({ ...l, colour: e.target.value }))}
              onBlur={(e: React.FocusEvent<HTMLInputElement>) => e.target.value !== shown.colour && commit('colour', e.target.value)}
              sx={{ width: su(36), height: su(24), p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer' }}
            />
          </Tooltip>
          <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace' }}>
            {v.colour}
          </Typography>
        </Stack>
      </ToolField>
      <ToolField id="borderStyle">
        <Box>
          <Typography variant="caption">Border style</Typography>
          <ToggleButtonGroup
            size="small"
            exclusive
            value={v.borderStyle}
            onChange={(_, x: BorderStyle | null) => x && commit('borderStyle', x)}
            sx={{ display: 'flex', flexWrap: 'wrap', mt: 0.5 }}
            aria-label="Border style"
          >
            {BORDER_STYLES.map((s) => (
              <ToggleButton key={s} value={s} data-testid={`territory-border-${s}`} sx={{ flex: 1, py: 0.25, fontSize: su(11) }}>
                {STYLE_LABEL[s]}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </Box>
      </ToolField>
      <ToolField id="borderWidth">{slider('borderWidth', 'Border width', 0, 64, 1, 'Image px; the border lies inside the territory')}</ToolField>
      <ToolField id="innerOpacity">{slider('innerOpacity', 'Inner opacity', 0, 1, 0.05, 'How strongly the territory is filled with its colour')}</ToolField>
      <ToolField id="smoothing">{slider('smoothing', 'Smoothing', 0, 1, 0.05, 'Rounds the corners of the outline')}</ToolField>
      <ToolField id="sortOrder">{slider('sort', 'Sort order', -20, 20, 1, 'A higher territory hides lower ones (fill and border) where they overlap')}</ToolField>
      {!sel && areaBlock}
      <Button
        size="small"
        variant="outlined"
        onClick={() => startNewTerritory(editor)}
        disabled={st.clicks.length > 0}
        data-testid="territory-new"
      >
        + New territory
      </Button>
      <Typography variant="caption" color="text.secondary">
        {editor.doc.mode === 'atlas' ? 'Hold Shift to snap points to the coast (Alt: no snapping). ' : ''}Click inside a territory to edit it: drag a square handle to move a point, a + to add one, Del
        to remove it. Click empty space - or "+ New territory", or Ctrl+click - to start another.
      </Typography>
    </Stack>
  );
}
