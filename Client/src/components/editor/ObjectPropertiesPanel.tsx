import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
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
import { selectToolOptions } from '../../editor/core/tools/selectTool';
import { selectedRiver } from '../../editor/core/tools/riverPick';
import { RiverSelectionCard } from './RiverSelectionCard';
import type { ObjectStylePatch } from '../../editor/core/objects/style';
import type { AlignMode, OrderMode } from '../../editor/core/objects/transform';
import { useEditorUiStore } from '../../store/useEditorUiStore';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';
import { SelectionCard } from './SelectionCard';
import { ToolField } from './ToolFields';
import { beginReplaceSubstitute, keepSubstitute, substituteUi, substitutionFor } from '../../editor/core/objects/substitutes';
import { useAssetBrowserStore } from '../../store/useAssetBrowserStore';

const plural = (n: number) => `${n} object${n === 1 ? '' : 's'}`;
const deg = (r: number) => Math.round(((r * 180) / Math.PI) * 10) / 10;

/** The selection card keeps its OWN "More", separate from the select tool's: the tool's essentials
 * are only Box/Lasso and All layers, so the card's fields would all fall under the tool's
 * disclosure. Remembered in the same `toolMoreOpen` map, under a key no tool uses. */
const SELECTION_MORE_ID = 'select.selection';

/** The select tool's options and the selection's properties (Plan/03 §6): how to pick
 * (box / lasso, active layer / all stamps layers), position / rotation / scale, flips, align,
 * distribute, order, group, and the look - 3 custom colours, HSV, tint, outline, drop shadow.
 *
 * Plan/11 UI2 §3.4 (5): with something selected, those properties open in a `SelectionCard`
 * ABOVE the tool's essentials - Position, Rotation, Scale and Colour visible, HSV, tint, outline
 * and drop shadow under the card's own More.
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
  const o = selectToolOptions(editor);
  const layer = sel.layerId ? findLayer(editor.doc, sel.layerId) : editor.activeLayer;
  // D11: a selection can span layers, and the card says so rather than naming one of them.
  const layers = sel.layerCount;
  const where = layers > 1 ? `${layers} layers` : (layer?.name ?? 'a stamps layer');
  const summary = objs.length
    ? `${plural(objs.length)} on ${where}${objs.some((x) => x.group) ? ' · grouped' : ''}`
    : `Nothing selected${layer?.kind === 'stamps' ? ` · Ctrl+A selects all on ${o.allLayers ? 'every visible stamps layer' : layer.name}` : ''}`;

  // Plan/11 UI4: V also picks up a placed river (core/tools/riverPick.ts); its card opens here,
  // so a river reads the same whichever tool found it.
  const river = selectedRiver(editor);
  return (
    <Box sx={{ mt: 1 }} data-testid="object-properties">
      {river && <RiverSelectionCard />}
      {objs.length > 0 && <SelectionProperties editor={editor} objs={objs} summary={summary} />}
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <ToolField id="mode">
          <ToggleButtonGroup size="small" exclusive value={o.lasso ? 'lasso' : 'box'} onChange={(_, v: string | null) => v && editor.setToolOptions(SELECT_TOOL_ID, { lasso: v === 'lasso' ? 1 : 0 })}>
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
        </ToolField>
        <ToolField id="allLayers">
          <Tooltip title="Pick and drag across every visible stamps layer, not only the active one - one drag, one undo step">
            <FormControlLabel
              sx={{ m: 0 }}
              control={<Checkbox size="small" data-testid="select-all-layers" checked={o.allLayers} onChange={(e) => editor.setToolOptions(SELECT_TOOL_ID, { allLayers: e.target.checked ? 1 : 0 })} slotProps={{ input: { 'aria-label': 'Pick from all stamps layers' } }} />}
              label={<Typography variant="caption">All layers</Typography>}
            />
          </Tooltip>
        </ToolField>
        <ToolField id="guides">
          <Tooltip title="While you drag, line the selection up with what is around it and with the canvas - hold Alt to turn it off for one drag">
            <FormControlLabel
              sx={{ m: 0 }}
              control={<Checkbox size="small" data-testid="select-guides" checked={o.guides} onChange={(e) => editor.setToolOptions(SELECT_TOOL_ID, { guides: e.target.checked ? 1 : 0 })} slotProps={{ input: { 'aria-label': 'Snap to guides while dragging' } }} />}
              label={<Typography variant="caption">Guides</Typography>}
            />
          </Tooltip>
        </ToolField>
      </Stack>
      {objs.length === 0 && (
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }} data-testid="object-selection-summary">
          {summary}
        </Typography>
      )}
    </Box>
  );
}

function SelectionProperties({ editor, objs, summary }: { editor: Editor; objs: PlacedObject[]; summary: string }) {
  // The card's own disclosure (see SELECTION_MORE_ID). Store state, so it is remembered and no
  // pointer move writes it.
  const showMore = useEditorUiStore((s) => s.toolMoreOpen[SELECTION_MORE_ID] ?? false);
  const setMoreOpen = useEditorUiStore((s) => s.setToolMoreOpen);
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

  const actions = (
    <>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ width: '100%' }}>
        Order, arrange and align {single ? 'to the map' : 'within the selection'}
      </Typography>
      <Stack direction="row" sx={{ flexWrap: 'wrap' }}>
        {button('Bring to front', 'Shift+]', <FlipToFrontIcon fontSize="small" />, order('front'), 'front')}
        {button('Bring forward', ']', <ArrowUpwardIcon fontSize="small" />, order('forward'), 'forward')}
        {button('Send backward', '[', <ArrowDownwardIcon fontSize="small" />, order('backward'), 'backward')}
        {button('Send to back', 'Shift+[', <FlipToBackIcon fontSize="small" />, order('back'), 'back')}
        {button('Duplicate', 'Ctrl+D', <ContentCopyIcon fontSize="small" />, () => void duplicateSelection(editor), 'duplicate')}
        {button('Delete', 'Del', <DeleteIcon fontSize="small" />, () => void deleteSelection(editor), 'delete')}
      </Stack>
      <Stack direction="row" sx={{ flexWrap: 'wrap' }}>
        {button('Flip left-right', 'Shift+H', <FlipIcon fontSize="small" />, () => void transformSelection(editor, { flipX: true }, `Flip ${plural(objs.length)} left-right`), 'flip-x')}
        {button('Flip top-bottom', 'Shift+V', <FlipIcon fontSize="small" sx={{ transform: 'rotate(90deg)' }} />, () => void transformSelection(editor, { flipY: true }, `Flip ${plural(objs.length)} top-bottom`), 'flip-y')}
        {button('Align left', '', <AlignHorizontalLeftIcon fontSize="small" />, align('left'), 'align-left')}
        {button('Align centre', '', <AlignHorizontalCenterIcon fontSize="small" />, align('centre'), 'align-centre')}
        {button('Align right', '', <AlignHorizontalRightIcon fontSize="small" />, align('right'), 'align-right')}
        {button('Align top', '', <AlignVerticalTopIcon fontSize="small" />, align('top'), 'align-top')}
        {button('Align middle', '', <AlignVerticalCenterIcon fontSize="small" />, align('middle'), 'align-middle')}
        {button('Align bottom', '', <AlignVerticalBottomIcon fontSize="small" />, align('bottom'), 'align-bottom')}
        {button('Distribute horizontally', '', <ViewColumnIcon fontSize="small" />, () => void distributeSelection(editor, 'x'), 'distribute-x', threeUnits)}
        {button('Distribute vertically', '', <TableRowsIcon fontSize="small" />, () => void distributeSelection(editor, 'y'), 'distribute-y', threeUnits)}
        {button('Group', 'Ctrl+G', <LinkIcon fontSize="small" />, () => void groupSelection(editor), 'group', twoUnits)}
        {button('Ungroup', 'Ctrl+Shift+G', <LinkOffIcon fontSize="small" />, () => void ungroupSelection(editor), 'ungroup', objs.some((x) => x.group) ? null : 'Nothing selected is grouped')}
      </Stack>
    </>
  );

  return (
    <SelectionCard
      title="object"
      count={objs.length}
      subtitle={
        <Box component="span" data-testid="object-selection-summary">
          {summary}
        </Box>
      }
      actions={actions}
    >
      {single && <SubstituteLine editor={editor} objectId={first.id} />}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
        <Box data-tool-field="position" sx={{ display: 'flex', gap: 0.5 }}>
          <NumField label="X" value={cx} onCommit={(v) => void transformSelection(editor, { dx: v - cx })} testId="x" />
          <NumField label="Y" value={cy} onCommit={(v) => void transformSelection(editor, { dy: v - cy })} testId="y" />
        </Box>
        <Box data-tool-field="rotation">
          {single ? (
            <NumField label="Rot°" value={deg(first.rot ?? 0)} onCommit={(v) => void transformSelection(editor, { rotate: v - deg(first.rot ?? 0), pivot: { x: first.x, y: first.y } })} testId="rot" />
          ) : (
            <NumField label="Rotate by°" value={0} onCommit={(v) => v && void transformSelection(editor, { rotate: v })} testId="rot" resetAfter />
          )}
        </Box>
        <Box data-tool-field="scale">
          {single ? (
            <NumField label="Scale" value={Math.round((first.scale ?? 1) * 1000) / 1000} min={0.02} onCommit={(v) => void transformSelection(editor, { scale: v / (first.scale ?? 1), pivot: { x: first.x, y: first.y } })} testId="scale" />
          ) : (
            <NumField label="Scale by" value={1} min={0.02} onCommit={(v) => v !== 1 && void transformSelection(editor, { scale: v })} testId="scale" resetAfter />
          )}
        </Box>
      </Box>

      <Box data-tool-field="colours">
        <FieldLabel>Colour</FieldLabel>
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
        {button('Reset colours', '', <RestartAltIcon fontSize="small" />, () => void styleSelection(editor, { colours: null, hsv: null, tint: null, outline: null }, `Reset colours of ${plural(objs.length)}`), 'reset-colours')}
      </Box>

      {showMore && (
        <>
          <Box data-tool-field="hsv" data-more="true">
            <SliderRow label="Hue" value={hsv.h} display={`${Math.round(hsv.h)}°`} min={-180} max={180} step={1} testId="hue" {...live('Hue', (h) => ({ hsv: { ...hsv, h } }))} />
            <SliderRow label="Saturation" value={hsv.s} display={hsv.s.toFixed(2)} min={0} max={2} step={0.05} testId="saturation" {...live('Saturation', (s) => ({ hsv: { ...hsv, s } }))} />
            <SliderRow label="Brightness" value={hsv.v} display={hsv.v.toFixed(2)} min={0} max={2} step={0.05} testId="value" {...live('Brightness', (v) => ({ hsv: { ...hsv, v } }))} />
          </Box>
          <Box data-tool-field="tint" data-more="true">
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
          </Box>
          <Box data-tool-field="outline" data-more="true">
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
          </Box>
          <Box data-tool-field="shadow" data-more="true">
            <FieldLabel>Drop shadow</FieldLabel>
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
          </Box>
        </>
      )}

      <ButtonBase
        data-testid="selection-more"
        aria-expanded={showMore}
        onClick={() => setMoreOpen(SELECTION_MORE_ID, !showMore)}
        sx={{ mt: 0.75, px: 0.5, py: 0.25, borderRadius: 1, width: '100%', justifyContent: 'flex-start', gap: 0.5, minHeight: su(28), '&:hover': { bgcolor: 'action.hover' } }}
      >
        {showMore ? <ExpandLessIcon sx={{ fontSize: su(16) }} /> : <ExpandMoreIcon sx={{ fontSize: su(16) }} />}
        <Typography variant="caption" color="text.secondary">
          {showMore ? 'Less' : 'More (4)'}
        </Typography>
      </ButtonBase>
    </SelectionCard>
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

/** A field's heading inside the selection card. The card is the frame now, so the old Divider +
 * Section rules would only add noise to it (Plan/11 §3.1 "calm"). */
function FieldLabel({ children }: { children: ReactNode }) {
  return (
    <Typography variant="caption" color="text.secondary" component="div" sx={{ fontWeight: 600, mt: 0.5 }}>
      {children}
    </Typography>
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

/** Plan/11 UI4 (W15): the line a substituted stamp gets - what Wonderdraft asked for, and the
 * two answers. Both take it off the report, so the import's "6 substituted" counts down as you
 * work through them. Nothing shows on a stamp that was matched, or on a map that was never
 * imported. */
function SubstituteLine({ editor, objectId }: { editor: Editor; objectId: string }) {
  const sub = substitutionFor(editor, objectId);
  const replacing = substituteUi(editor).replacing === objectId;
  if (!sub) return null;
  return (
    <Box
      data-testid="object-substituted"
      sx={{ mb: 0.75, p: 0.75, borderRadius: 1, border: 1, borderColor: 'warning.main', display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }}
    >
      <Tooltip title={`Wonderdraft asked for ${sub.original || 'a stamp we do not have'}; the closest one we had was put here instead.`}>
        <Typography variant="caption" sx={{ flex: 1, minWidth: su(120) }}>
          ⇄ Substituted for “{shortTexture(sub.original)}” (Wonderdraft)
        </Typography>
      </Tooltip>
      <Button
        size="small"
        variant={replacing ? 'contained' : 'text'}
        data-testid="object-substituted-replace"
        onClick={() => {
          beginReplaceSubstitute(editor, replacing ? null : objectId);
          if (!replacing) useAssetBrowserStore.getState().setOpen(true);
        }}
      >
        {replacing ? 'Pick a stamp…' : 'Replace…'}
      </Button>
      <Button size="small" variant="text" data-testid="object-substituted-keep" onClick={() => void keepSubstitute(editor, objectId)}>
        Keep
      </Button>
    </Box>
  );
}

/** "res://sprites/trees/Mountains_Snow_03.png" -> "Mountains_Snow_03". */
function shortTexture(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.(png|webp|jpg|jpeg)$/i, '') || path;
}
