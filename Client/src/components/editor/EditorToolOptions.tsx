import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CollectionsIcon from '@mui/icons-material/Collections';
import { toggleAssetBrowser, useAssetBrowserStore } from '../../store/useAssetBrowserStore';
import { useEditorKeymap, withKey } from './editorKeymap';
import IconButton from '@mui/material/IconButton';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import ContentCutIcon from '@mui/icons-material/ContentCut';
import ContentPasteIcon from '@mui/icons-material/ContentPaste';
import DeselectIcon from '@mui/icons-material/Deselect';
import FlipIcon from '@mui/icons-material/Flip';
import FormatColorFillIcon from '@mui/icons-material/FormatColorFill';
import FormatColorResetIcon from '@mui/icons-material/FormatColorReset';
import { beginPastePlacement, lassoClear, lassoCopy, lassoCut, lassoErase, lassoFill, lassoMirror, selectionInfo } from '../../editor/core/tools/lassoActions';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';
import { RiverToolOptions } from './RiverToolOptions';
import { ColourPaintOptions } from './ColourPaintOptions';
import { BrushTipPicker } from './BrushTipPicker';
import { CUSTOM_TIP_TOOLS } from '../../editor/core/paint/customBrush';
import { isColourTool } from '../../editor/core/paint/colourActions';
import { TexturePaintOptions } from './TexturePaintOptions';
import { isTextureTool } from '../../editor/core/tools/textureTools';
import { ObjectPropertiesPanel } from './ObjectPropertiesPanel';
import { ScatterToolOptions } from './ScatterToolOptions';
import { PathToolOptions } from './PathToolOptions';
import { ShapeToolOptions } from './ShapeToolOptions';
import { TerritoryToolOptions } from './TerritoryToolOptions';
import { LabelToolOptions } from './LabelToolOptions';
import { BoxToolOptions } from './BoxToolOptions';
import { CartographyToolOptions } from './CartographyToolOptions';
import { MeasureToolOptions } from './MeasureToolOptions';
import { TraceOptions } from './TraceOptions';
import { PinToolOptions } from './PinToolOptions';
import { FilterMaskOptions, LightToolOptions } from './LightToolOptions';
import { WallToolOptions } from './WallToolOptions';
import { UnexploredRevealBy, UnexploredToolOptions } from './UnexploredControls';
import { isUnexploredTool, unexploredFieldHidden } from '../../editor/core/tools/unexploredTools';
import { isElevationTool } from '../../editor/core/tools/elevationTools';
import { ElevationToolOptions } from './ElevationToolOptions';
import { EditorToolStrip } from './EditorToolStrip';
import { ToolHeader } from './ToolHeader';
import { ToolField, ToolFieldsHost } from './ToolFields';

/** The inspector's Tool tab (Plan/06 §1; Plan/11 UI2 §3.4): the active category's strip, the tool's
 * name + layer chip, its selection card, then the <= 6 essential controls with everything else
 * behind one remembered "More ▸" (editor/core/tools/toolEssentials.ts, ToolFields.tsx).
 *
 * Values are per tool and remembered across reloads - the page mirrors them into useEditorUiStore.
 * Slider drags update the editor directly; options are not document content, so they're not undo
 * steps. */
export function EditorToolOptions() {
  const editor = useEditor();
  useEditorVersion();
  const tool = editor.activeTool;
  if (!tool) return null;
  const o = editor.toolOptions();
  const spec = tool.options;
  // Plan 12 S10 R8: the Unexplored tools hide the rows their "Reveal by" mode doesn't use.
  const shown = (field: string) => !isUnexploredTool(tool.id) || !unexploredFieldHidden(editor, field);
  return (
    <Box sx={{ p: 1.5 }} data-testid="tool-options">
      <EditorToolStrip />
      <ToolHeader />
      <ToolFieldsHost toolId={tool.id}>
        {isUnexploredTool(tool.id) && <UnexploredRevealBy />}
        {!spec || tool.id === 'territory' ? (
          <Typography variant="body2" color="text.secondary">
            {tool.hint}
          </Typography>
        ) : (
          <Stack spacing={1}>
            {spec.size && shown('size') && (
              <ToolField id="size">
                <Row label="Size" value={`${o.size}px`} hint="[ and ] resize the brush">
                  <Slider
                    size="small"
                    aria-label="Brush size"
                    min={spec.size.min}
                    max={spec.size.max}
                    step={spec.size.step}
                    value={o.size}
                    onChange={(_, v) => editor.setToolOptions(tool.id, { size: v as number })}
                  />
                </Row>
              </ToolField>
            )}
            {spec.hardness && (
              <ToolField id="hardness">
                <Row label="Hardness" value={o.hardness.toFixed(2)}>
                  <Slider size="small" aria-label="Brush hardness" min={0} max={1} step={0.05} value={o.hardness} onChange={(_, v) => editor.setToolOptions(tool.id, { hardness: v as number })} />
                </Row>
              </ToolField>
            )}
            {spec.strength && (
              <ToolField id="strength">
                <Row label={spec.strength.label ?? 'Strength'} value={o.strength.toFixed(2)}>
                  <Slider size="small" aria-label={`Brush ${(spec.strength.label ?? 'strength').toLowerCase()}`} min={0.05} max={1} step={0.05} value={o.strength} onChange={(_, v) => editor.setToolOptions(tool.id, { strength: v as number })} />
                </Row>
              </ToolField>
            )}
            {spec.extra?.filter((x) => shown(x.key)).map((x) => (
              <ToolField key={x.key} id={x.key}>
                <Tooltip title={x.hint ?? ''} placement="left">
                  <Box>
                    <Row label={x.label} value={(o[x.key] ?? x.default).toFixed(2)}>
                      <Slider
                        size="small"
                        aria-label={x.label}
                        min={x.min}
                        max={x.max}
                        step={x.step}
                        value={o[x.key] ?? x.default}
                        onChange={(_, v) => editor.setToolOptions(tool.id, { [x.key]: v as number })}
                      />
                    </Row>
                  </Box>
                </Tooltip>
              </ToolField>
            ))}
          </Stack>
        )}
        {CUSTOM_TIP_TOOLS.has(tool.id) && (
          <ToolField id="tip">
            <BrushTipPicker />
          </ToolField>
        )}
        {tool.id === 'lasso' && (
          <ToolField id="actions">
            <LassoActions />
          </ToolField>
        )}
        {isColourTool(tool.id) && <ColourPaintOptions toolId={tool.id} />}
        {tool.id === 'river' && <RiverToolOptions />}
        {isTextureTool(tool.id) && <TexturePaintOptions toolId={tool.id} />}
        {(tool.id === 'stamp' || tool.id === 'scatter' || tool.id === 'areaFill') && (
          <ToolField id="assets">
            <ChooseStampsButton />
          </ToolField>
        )}
        {tool.id === 'select' && <ObjectPropertiesPanel />}
        {(tool.id === 'scatter' || tool.id === 'areaFill') && <ScatterToolOptions toolId={tool.id} />}
        {(tool.id === 'path' || tool.id === 'pathEdit') && <PathToolOptions toolId={tool.id} />}
        {tool.id === 'shape' && <ShapeToolOptions />}
        {tool.id === 'territory' && <TerritoryToolOptions />}
        {tool.id === 'label' && <LabelToolOptions />}
        {tool.id === 'box' && <BoxToolOptions />}
        {tool.id === 'cartography' && <CartographyToolOptions />}
        {tool.id === 'measure' && <MeasureToolOptions />}
        {tool.id === 'trace' && <TraceOptions />}
        {tool.id === 'pin' && <PinToolOptions />}
        {isUnexploredTool(tool.id) && <UnexploredToolOptions />}
        {isElevationTool(tool.id) && <ElevationToolOptions />}
        {tool.id === 'light' && <LightToolOptions />}
        {tool.id === 'filterMask' && <FilterMaskOptions />}
        {(tool.id === 'wall' || tool.id === 'wallEdit' || tool.id === 'door') && <WallToolOptions toolId={tool.id} />}
      </ToolFieldsHost>
    </Box>
  );
}

/** Reopens the asset browser from the tools that place from the palette. Closing the drawer used
 * to leave only the A key to bring it back, which nothing on screen mentioned. */
function ChooseStampsButton() {
  const editor = useEditor();
  const open = useAssetBrowserStore((s) => s.open);
  const keys = useEditorKeymap();
  const picked = editor.palette.assets.length;
  return (
    <Button
      size="small"
      variant={open ? 'outlined' : 'contained'}
      startIcon={<CollectionsIcon fontSize="small" />}
      onClick={toggleAssetBrowser}
      data-testid="choose-stamps"
      fullWidth
      sx={{ mt: 1, textTransform: 'none' }}
    >
      {withKey(open ? 'Hide asset browser' : picked ? `Change stamps (${picked} picked)` : 'Choose stamps…', keys.keyFor('assets.toggle'))}
    </Button>
  );
}

/** The lasso's actions on the current selection (Plan/03 §4). Each pixel action is one undo
 * step; a disabled button says why (U6). */
function LassoActions() {
  const editor = useEditor();
  const sel = editor.selection;
  const info = selectionInfo(editor);
  const layer = editor.activeLayer;
  const noSel = !sel.active ? 'Draw a selection first (drag, or click points)' : null;
  const noClip = !sel.clipboard ? 'Copy or cut a selection first' : null;
  const actions: Array<{ id: string; label: string; keys: string; icon: ReactElement; why: string | null; run: () => void }> = [
    { id: 'fill', label: 'Fill', keys: 'Shift+Backspace', icon: <FormatColorFillIcon fontSize="small" />, why: noSel, run: () => void lassoFill(editor) },
    { id: 'erase', label: 'Erase', keys: 'Del', icon: <FormatColorResetIcon fontSize="small" />, why: noSel, run: () => void lassoErase(editor) },
    { id: 'cut', label: 'Cut', keys: 'Ctrl+X', icon: <ContentCutIcon fontSize="small" />, why: noSel, run: () => void lassoCut(editor) },
    { id: 'copy', label: 'Copy', keys: 'Ctrl+C', icon: <ContentCopyIcon fontSize="small" />, why: noSel, run: () => void lassoCopy(editor) },
    { id: 'paste', label: 'Paste (then click to place)', keys: 'Ctrl+V', icon: <ContentPasteIcon fontSize="small" />, why: noClip, run: () => void beginPastePlacement(editor) },
    { id: 'mirror-h', label: 'Mirror left-right', keys: '', icon: <FlipIcon fontSize="small" />, why: noSel, run: () => void lassoMirror(editor, 'h') },
    { id: 'mirror-v', label: 'Mirror top-bottom', keys: '', icon: <FlipIcon fontSize="small" sx={{ transform: 'rotate(90deg)' }} />, why: noSel, run: () => void lassoMirror(editor, 'v') },
    { id: 'clear', label: 'Deselect', keys: 'Esc', icon: <DeselectIcon fontSize="small" />, why: noSel, run: () => lassoClear(editor) },
  ];
  return (
    <Box sx={{ mt: 1 }} data-testid="lasso-actions">
      <Typography variant="caption" color="text.secondary" component="div">
        {sel.active ? `Selected ${Math.round(info.bounds!.width)} x ${Math.round(info.bounds!.height)} px` : 'Nothing selected'}
        {sel.ghost ? ' · click to place the paste, Esc cancels' : ''}
      </Typography>
      <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.5, mt: 0.5 }}>
        {actions.map((a) => (
          <Tooltip key={a.id} title={a.why ?? `${a.label}${a.keys ? ` (${a.keys})` : ''}`}>
            <span>
              <IconButton size="small" aria-label={a.label} data-testid={`lasso-${a.id}`} disabled={!!a.why} onClick={a.run} sx={{ width: su(32), height: su(32) }}>
                {a.icon}
              </IconButton>
            </span>
          </Tooltip>
        ))}
      </Stack>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
        {layer ? `Acts on: ${layer.name}` : 'Acts on: Land'} · Shift adds · Alt subtracts
      </Typography>
    </Box>
  );
}

function Row({ label, value, hint, children }: { label: string; value: string; hint?: string; children: React.ReactNode }) {
  return (
    <Box>
      <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
        <Typography variant="caption" title={hint}>
          {label}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {value}
        </Typography>
      </Stack>
      {children}
    </Box>
  );
}
