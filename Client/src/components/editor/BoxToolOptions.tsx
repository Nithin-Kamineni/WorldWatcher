import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { BOX_TEXTURES } from '../../editor/core/document/overlays';
import { boxTextureSource, textureTitle } from '../../editor/core/overlay/nineSlice';
import { BOX_STYLE_NAMES, commitOverlayField, overlayFieldValue as overlayValue, overlayLayerName, panelTarget } from '../../editor/core/overlay/overlayActions';
import { useEditor, useEditorVersion } from './EditorContext';
import { NinePatchPicker, OverlayColour, OverlaySlider } from './OverlayFields';
import { SelectionCard } from './SelectionCard';
import { ToolField } from './ToolFields';

/** Box / cartouche tool options (Plan/03 §8, WD box panel - screenshot 22): style (WD's 6 boxes,
 * then the frames as big cartouches), tint, margin scale, opacity. With a box selected every
 * change restyles it as ONE undo step; otherwise it sets the next box's style. Plan/11 UI2:
 * Texture (both pickers - one choice) and Tint are the essentials, margin scale and opacity sit
 * under "More", and a selected box opens a SelectionCard above them. */
export function BoxToolOptions() {
  const editor = useEditor();
  useEditorVersion();
  const sel = panelTarget(editor, 'box');
  const texture = overlayValue<string>(editor, 'box', 'texture', 'fancy_paper');
  const kindOf = (n: string) => boxTextureSource(n).kind;
  return (
    <Box sx={{ mt: 1 }} data-testid="box-options">
      {sel && sel.kind === 'box' && (
        <SelectionCard
          title="box"
          count={1}
          testId="box-selection"
          subtitle={`on ${overlayLayerName(editor, sel)} · ${Math.round(sel.rx * 2)} x ${Math.round(sel.ry * 2)} px · the options below edit it`}
        />
      )}
      <Typography variant="caption" component="div">
        Style
      </Typography>
      <ToolField id="texture">
        <NinePatchPicker names={BOX_TEXTURES} kindOf={kindOf} value={texture} title={textureTitle} onPick={(n) => void commitOverlayField(editor, 'box', { texture: n }, 'Change box style')} testId="box-style" />
        <Typography variant="caption" component="div" color="text.secondary" sx={{ mt: 0.5 }}>
          Frames (big cartouches)
        </Typography>
        <NinePatchPicker names={BOX_STYLE_NAMES.filter((n) => !(BOX_TEXTURES as readonly string[]).includes(n))} kindOf={kindOf} value={texture} title={textureTitle} onPick={(n) => void commitOverlayField(editor, 'box', { texture: n }, 'Change box style')} testId="box-frame-style" />
      </ToolField>
      <ToolField id="tint">
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mt: 1 }}>
          <Typography variant="caption">Tint</Typography>
          <OverlayColour editor={editor} kind="box" field="tint" label="Box tint" fallback="#ffffff" />
        </Stack>
      </ToolField>
      <ToolField id="marginScale">
        <OverlaySlider editor={editor} kind="box" field="marginScale" label="Margin scale" min={0.25} max={4} step={0.05} fallback={1} hint="Scales the border art (WD margin scale)" />
      </ToolField>
      <ToolField id="opacity">
        <OverlaySlider editor={editor} kind="box" field="opacity" label="Opacity" min={0.05} max={1} step={0.05} fallback={1} hint="Box opacity" />
      </ToolField>
      {!(sel && sel.kind === 'box') && (
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
          Drag a box (Shift = square, Alt = from the centre). Labels draw on top of it. Click a box to select it; Ctrl draws over one.
        </Typography>
      )}
    </Box>
  );
}
