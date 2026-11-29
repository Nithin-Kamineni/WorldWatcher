import { useEffect, useState, type ReactElement } from 'react';
import Box from '@mui/material/Box';
import Checkbox from '@mui/material/Checkbox';
import Divider from '@mui/material/Divider';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AlignHorizontalCenterIcon from '@mui/icons-material/AlignHorizontalCenter';
import AlignHorizontalLeftIcon from '@mui/icons-material/AlignHorizontalLeft';
import AlignHorizontalRightIcon from '@mui/icons-material/AlignHorizontalRight';
import AlignVerticalBottomIcon from '@mui/icons-material/AlignVerticalBottom';
import AlignVerticalCenterIcon from '@mui/icons-material/AlignVerticalCenter';
import AlignVerticalTopIcon from '@mui/icons-material/AlignVerticalTop';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DeleteIcon from '@mui/icons-material/Delete';
import FlipIcon from '@mui/icons-material/Flip';
import FlipToBackIcon from '@mui/icons-material/FlipToBack';
import FlipToFrontIcon from '@mui/icons-material/FlipToFront';
import LinkIcon from '@mui/icons-material/Link';
import LinkOffIcon from '@mui/icons-material/LinkOff';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import TableRowsIcon from '@mui/icons-material/TableRows';
import ViewColumnIcon from '@mui/icons-material/ViewColumn';
import type { Editor } from '../../editor/core/Editor';
import { findLayer } from '../../editor/core/document/createDocument';
import { DEFAULT_SHADOW, layerShadow, type ObjectShadow, type PlacedObject } from '../../editor/core/document/objects';
import {
  SELECT_TOOL_ID,
  alignSelection,
  boxOf,
  deleteSelection,
  distributeSelection,
  duplicateSelection,
  endStylePreview,
  ensureStylePreview,
  groupSelection,
  orderSelection,
  styleSelection,
  transformSelection,
  ungroupSelection,
  updateStylePreview,
} from '../../editor/core/objects/objectActions';
import { objectSelection, selectedObjects } from '../../editor/core/objects/objectSelection';
import type { ObjectStylePatch } from '../../editor/core/objects/style';
import type { AlignMode, OrderMode } from '../../editor/core/objects/transform';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';

const plural = (n: number) => `${n} object${n === 1 ? '' : 's'}`;
const deg = (r: number) => Math.round(((r * 180) / Math.PI) * 10) / 10;

/** The select tool's options and the selection's properties (Plan/03 §6): how to pick
 * (box / lasso, active layer / all stamps layers), position / rotation / scale, flips, align,
 * distribute, order, group, and the look - 3 custom colours, HSV, tint, outline, drop shadow.
 *
 * Every edit is ONE undo step: number fields and buttons commit once; sliders and colour pickers
 * preview LIVE through an object stroke (objectActions' style preview) and seal on release. */
export function ObjectPropertiesPanel() {
  const editor = useEditor();
  useEditorVersion();
  // Seal a preview left open (a colour picker still focused) when the panel goes away.
  useEffect(() => () => void endStylePreview(editor), [editor]);
  const sel = objectSelection(editor);
  const objs = selectedObjects(editor);
  const o = editor.toolOptions(SELECT_TOOL_ID);
  const layer = sel.layerId ? findLayer(editor.doc, sel.layerId) : editor.activeLayer;

  return (
    <Box sx={{ mt: 1 }} data-testid="object-properties">
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <ToggleButtonGroup size="small" exclusive value={(o.lasso ?? 0) >= 0.5 ? 'lasso' : 'box'} onChange={(_, v: string | null) => v && editor.setToolOptions(SELECT_TOOL_ID, { lasso: v === 'lasso' ? 1 : 0 })}>
          <Tooltip title="Drag a box over empty space (Alt+drag still lassos)">
            <ToggleButton value="box" data-testid="select-mode-box" sx={{ px: 1, py: 0.25, textTransform: 'none', fontSize: 'caption.fontSize' }}>
              Box
            </ToggleButton>
          </Tooltip>
          <Tooltip title="Drag a freehand lasso over empty space">
            <ToggleButton value="lasso" data-testid="select-mode-lasso" sx={{ px: 1, py: 0.25, textTransform: 'none', fontSize: 'caption.fontSize' }}>
              Lasso
            </ToggleButton>
          </Tooltip>
        </ToggleButtonGroup>
        <Tooltip title="Click picks from every visible stamps layer, not only the active one">
          <FormControlLabel
            sx={{ m: 0 }}
            control={<Checkbox size="small" checked={(o.allLayers ?? 0) >= 0.5} onChange={(e) => editor.setToolOptions(SELECT_TOOL_ID, { allLayers: e.target.checked ? 1 : 0 })} slotProps={{ input: { 'aria-label': 'Pick from all stamps layers' } }} />}
            label={<Typography variant="caption">All layers</Typography>}
          />
        </Tooltip>
      </Stack>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }} data-testid="object-selection-summary">
        {objs.length ? `${plural(objs.length)} on ${layer?.name ?? 'a stamps layer'}${objs.some((x) => x.group) ? ' · grouped' : ''}` : `Nothing selected${layer?.kind === 'stamps' ? ` · Ctrl+A selects all on ${layer.name}` : ''}`}
      </Typography>
      {objs.length > 0 && <SelectionProperties editor={editor} objs={objs} />}
    </Box>
  );
}

function SelectionProperties({ editor, objs }: { editor: Editor; objs: PlacedObject[] }) {
  const first = objs[0];
  const single = objs.length === 1;
  const box = boxOf(editor, objs);
  const cx = single ? first.x : box ? (box.minX + box.maxX) / 2 : 0;
  const cy = single ? first.y : box ? (box.minY + box.maxY) / 2 : 0;
  const maxColours = Math.min(3, Math.max(0, ...objs.map((x) => editor.assets.get(x.asset)?.customColours ?? 0)));
  const layer = findLayer(editor.doc, objectSelection(editor).layerId ?? '');
  const inherited = layerShadow(layer?.params);

  const button = (label: string, keys: string, icon: ReactElement, run: () => void, testId: string, why?: string | null) => (
    <Tooltip key={testId} title={why ?? `${label}${keys ? ` (${keys})` : ''}`}>
      <span>
        <IconButton size="small" aria-label={label} data-testid={`obj-${testId}`} disabled={!!why} onClick={run} sx={{ width: su(30), height: su(30) }}>
          {icon}
        </IconButton>
      </span>
    </Tooltip>
  );
  const align = (m: AlignMode) => () => void alignSelection(editor, m, single ? 'canvas' : 'selection');
  const order = (m: OrderMode) => () => void orderSelection(editor, m);
  const twoUnits = objs.length < 2 ? 'Select two or more' : null;
  const threeUnits = objs.length < 3 ? 'Select three or more' : null;

  /** A slider that previews live and records one step on release. */
  const live = (label: string, patch: (v: number) => ObjectStylePatch) => ({
    onChange: (_: Event, v: number | number[]) => {
      if (!ensureStylePreview(editor, label)) return;
      updateStylePreview(editor, patch(v as number));
    },
    onChangeCommitted: () => void endStylePreview(editor),
  });
  const hsv = first.hsv ?? { h: 0, s: 1, v: 1 };
  const tint = first.tint ?? { colour: '#c8a165', amount: 0 };
  const outline = first.outline ?? { width: 0, colour: '#000000' };
  const shadowMode = first.shadow === undefined ? 'inherit' : first.shadow === null ? 'off' : 'custom';
  const shadow: ObjectShadow = first.shadow ?? inherited ?? DEFAULT_SHADOW;

  return (
    <Stack spacing={1} sx={{ mt: 1 }}>
      <Section title="Transform">
        <Stack direction="row" sx={{ gap: 0.5, flexWrap: 'wrap' }}>
          <NumField label="X" value={cx} onCommit={(v) => void transformSelection(editor, { dx: v - cx })} testId="x" />
          <NumField label="Y" value={cy} onCommit={(v) => void transformSelection(editor, { dy: v - cy })} testId="y" />
          {single ? (
            <>
              <NumField label="Rot°" value={deg(first.rot ?? 0)} onCommit={(v) => void transformSelection(editor, { rotate: v - deg(first.rot ?? 0), pivot: { x: first.x, y: first.y } })} testId="rot" />
              <NumField label="Scale" value={Math.round((first.scale ?? 1) * 1000) / 1000} min={0.02} onCommit={(v) => void transformSelection(editor, { scale: v / (first.scale ?? 1), pivot: { x: first.x, y: first.y } })} testId="scale" />
            </>
          ) : (
            <>
              <NumField label="Rotate by°" value={0} onCommit={(v) => v && void transformSelection(editor, { rotate: v })} testId="rot" resetAfter />
              <NumField label="Scale by" value={1} min={0.02} onCommit={(v) => v !== 1 && void transformSelection(editor, { scale: v })} testId="scale" resetAfter />
            </>
          )}
        </Stack>
        <Stack direction="row" sx={{ flexWrap: 'wrap', mt: 0.5 }}>
          {button('Flip left-right', 'Shift+H', <FlipIcon fontSize="small" />, () => void transformSelection(editor, { flipX: true }, `Flip ${plural(objs.length)} left-right`), 'flip-x')}
          {button('Flip top-bottom', 'Shift+V', <FlipIcon fontSize="small" sx={{ transform: 'rotate(90deg)' }} />, () => void transformSelection(editor, { flipY: true }, `Flip ${plural(objs.length)} top-bottom`), 'flip-y')}
          {button('Duplicate', 'Ctrl+D', <ContentCopyIcon fontSize="small" />, () => void duplicateSelection(editor), 'duplicate')}
          {button('Delete', 'Del', <DeleteIcon fontSize="small" />, () => void deleteSelection(editor), 'delete')}
        </Stack>
      </Section>

      <Section title={single ? 'Arrange (align to the map)' : 'Arrange'}>
        <Stack direction="row" sx={{ flexWrap: 'wrap' }}>
          {button('Align left', '', <AlignHorizontalLeftIcon fontSize="small" />, align('left'), 'align-left')}
          {button('Align centre', '', <AlignHorizontalCenterIcon fontSize="small" />, align('centre'), 'align-centre')}
          {button('Align right', '', <AlignHorizontalRightIcon fontSize="small" />, align('right'), 'align-right')}
          {button('Align top', '', <AlignVerticalTopIcon fontSize="small" />, align('top'), 'align-top')}
          {button('Align middle', '', <AlignVerticalCenterIcon fontSize="small" />, align('middle'), 'align-middle')}
          {button('Align bottom', '', <AlignVerticalBottomIcon fontSize="small" />, align('bottom'), 'align-bottom')}
          {button('Distribute horizontally', '', <ViewColumnIcon fontSize="small" />, () => void distributeSelection(editor, 'x'), 'distribute-x', threeUnits)}
          {button('Distribute vertically', '', <TableRowsIcon fontSize="small" />, () => void distributeSelection(editor, 'y'), 'distribute-y', threeUnits)}
        </Stack>
        <Stack direction="row" sx={{ flexWrap: 'wrap' }}>
          {button('Bring to front', 'Shift+]', <FlipToFrontIcon fontSize="small" />, order('front'), 'front')}
          {button('Bring forward', ']', <ArrowUpwardIcon fontSize="small" />, order('forward'), 'forward')}
          {button('Send backward', '[', <ArrowDownwardIcon fontSize="small" />, order('backward'), 'backward')}
          {button('Send to back', 'Shift+[', <FlipToBackIcon fontSize="small" />, order('back'), 'back')}
          {button('Group', 'Ctrl+G', <LinkIcon fontSize="small" />, () => void groupSelection(editor), 'group', twoUnits)}
          {button('Ungroup', 'Ctrl+Shift+G', <LinkOffIcon fontSize="small" />, () => void ungroupSelection(editor), 'ungroup', objs.some((x) => x.group) ? null : 'Nothing selected is grouped')}
        </Stack>
      </Section>

      <Section title="Colour">
        {maxColours > 0 ? (
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
            {Array.from({ length: maxColours }, (_, slot) => (
              <ColourField
                key={slot}
                label={`Custom colour ${slot + 1}`}
                value={first.colours?.[slot] ?? null}
                testId={`colour-${slot}`}
                onPreview={(c) => {
                  if (!ensureStylePreview(editor, `Custom colour ${slot + 1}`)) return;
                  updateStylePreview(editor, { colour: { slot, value: c } });
                }}
                onCommit={() => void endStylePreview(editor)}
                onReset={() => void styleSelection(editor, { colour: { slot, value: null } }, `Reset custom colour ${slot + 1}`)}
              />
            ))}
          </Stack>
        ) : (
          <Typography variant="caption" color="text.secondary" component="div">
            No custom-colour masks on {single ? 'this stamp' : 'these stamps'} - use HSV or tint.
          </Typography>
        )}
        <SliderRow label="Hue" value={hsv.h} display={`${Math.round(hsv.h)}°`} min={-180} max={180} step={1} testId="hue" {...live('Hue', (h) => ({ hsv: { ...hsv, h } }))} />
        <SliderRow label="Saturation" value={hsv.s} display={hsv.s.toFixed(2)} min={0} max={2} step={0.05} testId="saturation" {...live('Saturation', (s) => ({ hsv: { ...hsv, s } }))} />
        <SliderRow label="Brightness" value={hsv.v} display={hsv.v.toFixed(2)} min={0} max={2} step={0.05} testId="value" {...live('Brightness', (v) => ({ hsv: { ...hsv, v } }))} />
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
          <ColourField
            label="Tint colour"
            value={tint.colour}
            testId="tint-colour"
            onPreview={(c) => {
              if (!ensureStylePreview(editor, 'Tint')) return;
              updateStylePreview(editor, { tint: { colour: c ?? tint.colour, amount: tint.amount || 0.5 } });
            }}
            onCommit={() => void endStylePreview(editor)}
          />
          <Box sx={{ flex: 1 }}>
            <SliderRow label="Tint" value={tint.amount} display={`${Math.round(tint.amount * 100)}%`} min={0} max={1} step={0.05} testId="tint" {...live('Tint', (amount) => ({ tint: { ...tint, amount } }))} />
          </Box>
        </Stack>
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
          <ColourField
            label="Outline colour"
            value={outline.colour}
            testId="outline-colour"
            onPreview={(c) => {
              if (!ensureStylePreview(editor, 'Outline')) return;
              updateStylePreview(editor, { outline: { colour: c ?? outline.colour, width: outline.width || 2 } });
            }}
            onCommit={() => void endStylePreview(editor)}
          />
          <Box sx={{ flex: 1 }}>
            <SliderRow label="Outline" value={outline.width} display={`${outline.width}px`} min={0} max={16} step={0.5} testId="outline" {...live('Outline', (width) => ({ outline: { ...outline, width } }))} />
          </Box>
        </Stack>
        {button('Reset colours', '', <RestartAltIcon fontSize="small" />, () => void styleSelection(editor, { colours: null, hsv: null, tint: null, outline: null }, `Reset colours of ${plural(objs.length)}`), 'reset-colours')}
      </Section>

      <Section title="Drop shadow">
        <ToggleButtonGroup
          size="small"
          exclusive
          value={shadowMode}
          onChange={(_, v: string | null) => {
            if (!v) return;
            void styleSelection(editor, { shadow: v === 'inherit' ? 'inherit' : v === 'off' ? null : { ...(inherited ?? DEFAULT_SHADOW) } }, `Shadow of ${plural(objs.length)}`);
          }}
        >
          {(
            [
              ['inherit', `Layer's (${inherited ? 'on' : 'off'})`],
              ['off', 'Off'],
              ['custom', 'Custom'],
            ] as const
          ).map(([v, l]) => (
            <ToggleButton key={v} value={v} data-testid={`obj-shadow-${v}`} sx={{ px: 1, py: 0.25, textTransform: 'none', fontSize: 'caption.fontSize' }}>
              {l}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        {shadowMode === 'custom' && <ShadowSliders shadow={shadow} live={(label, f) => live(label, (v) => ({ shadow: f(v) }))} />}
      </Section>
    </Stack>
  );
}

/** Offset / blur / opacity sliders for a shadow (also the layer default's editor). */
export function ShadowSliders({
  shadow,
  live,
}: {
  shadow: ObjectShadow;
  live: (label: string, f: (v: number) => ObjectShadow) => { onChange: (e: Event, v: number | number[]) => void; onChangeCommitted: () => void };
}) {
  return (
    <>
      <SliderRow label="Offset X" value={shadow.dx} display={`${shadow.dx}px`} min={-64} max={64} step={1} testId="shadow-dx" {...live('Shadow offset', (dx) => ({ ...shadow, dx }))} />
      <SliderRow label="Offset Y" value={shadow.dy} display={`${shadow.dy}px`} min={-64} max={64} step={1} testId="shadow-dy" {...live('Shadow offset', (dy) => ({ ...shadow, dy }))} />
      <SliderRow label="Blur" value={shadow.blur} display={`${shadow.blur}px`} min={0} max={64} step={1} testId="shadow-blur" {...live('Shadow blur', (blur) => ({ ...shadow, blur }))} />
      <SliderRow label="Opacity" value={shadow.opacity} display={`${Math.round(shadow.opacity * 100)}%`} min={0} max={1} step={0.05} testId="shadow-opacity" {...live('Shadow opacity', (opacity) => ({ ...shadow, opacity }))} />
    </>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Box>
      <Divider sx={{ mb: 0.5 }} />
      <Typography variant="caption" color="text.secondary" component="div" sx={{ fontWeight: 600 }}>
        {title}
      </Typography>
      {children}
    </Box>
  );
}

export function SliderRow({
  label,
  value,
  display,
  min,
  max,
  step,
  testId,
  onChange,
  onChangeCommitted,
}: {
  label: string;
  value: number;
  display: string;
  min: number;
  max: number;
  step: number;
  testId: string;
  onChange: (e: Event, v: number | number[]) => void;
  onChangeCommitted: () => void;
}) {
  return (
    <Box>
      <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
        <Typography variant="caption">{label}</Typography>
        <Typography variant="caption" color="text.secondary">
          {display}
        </Typography>
      </Stack>
      <Slider size="small" aria-label={label} data-testid={`obj-${testId}`} min={min} max={max} step={step} value={value} onChange={onChange} onChangeCommitted={onChangeCommitted} />
    </Box>
  );
}

/** A number that commits on Enter or blur (one undo step), Esc reverts. `resetAfter` puts the
 * shown value back after a commit ("Rotate by" fields). */
function NumField({ label, value, onCommit, testId, min, resetAfter }: { label: string; value: number; onCommit: (v: number) => void; testId: string; min?: number; resetAfter?: boolean }) {
  const shown = String(Math.round(value * 100) / 100);
  const [text, setText] = useState(shown);
  const [editing, setEditing] = useState(false);
  const commit = () => {
    setEditing(false);
    const v = Number(text);
    if (text.trim() !== '' && Number.isFinite(v) && (min === undefined || v >= min) && String(v) !== shown) onCommit(v);
    if (resetAfter) setText(shown);
  };
  return (
    <Box sx={{ width: su(76) }}>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ lineHeight: 1.2 }}>
        {label}
      </Typography>
      <InputBase
        value={editing ? text : shown}
        onFocus={() => {
          setText(shown);
          setEditing(true);
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          else if (e.key === 'Escape') {
            setText(shown);
            setEditing(false);
            (e.target as HTMLInputElement).blur();
          }
        }}
        inputProps={{ 'aria-label': label, 'data-testid': `obj-${testId}`, inputMode: 'decimal' }}
        sx={{ fontSize: 'caption.fontSize', border: 1, borderColor: 'divider', borderRadius: 1, px: 0.5, width: '100%' }}
      />
    </Box>
  );
}

/** A colour swatch input (the same native picker as the colour brush, ColourPaintOptions):
 * previews while the picker moves, commits when it closes. */
function ColourField({ label, value, testId, onPreview, onCommit, onReset }: { label: string; value: string | null; testId: string; onPreview: (c: string | null) => void; onCommit: () => void; onReset?: () => void }) {
  return (
    <Stack direction="row" sx={{ alignItems: 'center' }}>
      <Tooltip title={value ? `${label}: ${value}` : `${label}: the art's own`}>
        <Box
          component="input"
          type="color"
          aria-label={label}
          data-testid={`obj-${testId}`}
          value={value ?? '#ffffff'}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => onPreview(e.target.value)}
          onBlur={onCommit}
          sx={{ width: su(32), height: su(24), p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer', opacity: value ? 1 : 0.45 }}
        />
      </Tooltip>
      {onReset && value && (
        <Tooltip title={`Reset ${label.toLowerCase()} to the art's own`}>
          <IconButton size="small" aria-label={`Reset ${label}`} onClick={onReset} sx={{ width: su(22), height: su(22) }}>
            <RestartAltIcon sx={{ fontSize: su(14) }} />
          </IconButton>
        </Tooltip>
      )}
    </Stack>
  );
}
