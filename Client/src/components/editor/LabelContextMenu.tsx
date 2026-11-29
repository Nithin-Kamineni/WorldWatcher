import { useEffect, useState } from 'react';
import Divider from '@mui/material/Divider';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import {
  LABEL_TOOL_ID,
  applyPresetToLabel,
  beginLabelEdit,
  copyLabelStyle,
  deleteLabels,
  duplicateLabel,
  hitLabel,
  labelBlocker,
  labelUi,
  nameKindFor,
  orderLabel,
  pasteLabelStyle,
  patchLabel,
  selectLabel,
  selectedLabel,
  setLabelPicking,
  straightenLabel,
  worldPx,
} from '../../editor/core/labels/labelActions';
import { generateName } from '../../editor/core/labels/names';
import { nameSource, nextNameSeed } from '../../editor/core/labels/names';
import { mapLabelPresets } from '../../editor/core/theme/labelPresets';
import { useEditor } from './EditorContext';

/** Screen px a right-button press may travel and still be a click (right-drag pans). */
const CLICK_PX = 4;

/** Right-click on a label (U10), with the label tool active: edit text, generate name, apply a
 * preset, curve / straighten / fit to path, order, duplicate, copy / paste style, delete. Every
 * action is labelActions.ts - the same code as the keys, the panel and the automation commands.
 * Listens on the editor canvas like ShapeContextMenu. */
export function LabelContextMenu() {
  const editor = useEditor();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [presetsOpen, setPresetsOpen] = useState<HTMLElement | null>(null);

  useEffect(() => {
    let down: { x: number; y: number } | null = null;
    const isCanvas = (t: EventTarget | null) => t instanceof HTMLCanvasElement && t.dataset.testid === 'editor-canvas';
    const onDown = (e: PointerEvent) => {
      if (e.button === 2 && isCanvas(e.target)) down = { x: e.clientX, y: e.clientY };
    };
    const onContext = (e: MouseEvent) => {
      if (!isCanvas(e.target) || editor.activeToolId !== LABEL_TOOL_ID || labelUi(editor).edit) return;
      const start = down;
      down = null;
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > CLICK_PX) return;
      const r = (e.target as HTMLCanvasElement).getBoundingClientRect();
      const world = editor.camera.screenToWorld({ x: e.clientX - r.left, y: e.clientY - r.top });
      const hit = hitLabel(editor, world.x, world.y, worldPx(editor, 6));
      if (!hit) return;
      selectLabel(editor, hit.id);
      setMenu({ x: e.clientX, y: e.clientY });
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('contextmenu', onContext, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('contextmenu', onContext, true);
    };
  }, [editor]);

  const close = () => {
    setMenu(null);
    setPresetsOpen(null);
  };
  const l = menu ? selectedLabel(editor) : undefined;
  const blocked = l ? labelBlocker(editor, l) : null;
  const ui = labelUi(editor);
  const item = (label: string, keys: string, fn: () => unknown, testId: string, disabled = false) => (
    <MenuItem
      key={testId}
      dense
      disabled={!!blocked || disabled}
      onClick={() => {
        close();
        void fn();
      }}
      data-testid={`labelmenu-${testId}`}
    >
      <ListItemText>{label}</ListItemText>
      {keys && (
        <Typography variant="caption" color="text.secondary" sx={{ ml: 2 }}>
          {keys}
        </Typography>
      )}
    </MenuItem>
  );

  const generate = async () => {
    if (!l) return;
    const r = await generateName(editor, nameKindFor(editor, l), ui.nameSeed);
    ui.nameSeed = nextNameSeed(ui.nameSeed);
    if (!r) {
      editor.notify('No name tables for this kind yet.', 'info');
      return;
    }
    nameSource(editor)?.recordUse?.(r.tableId);
    await patchLabel(editor, l.id, { text: r.text }, 'Generate label name');
  };

  const curveBy = (c: number) => (l ? patchLabel(editor, l.id, { spline: null, curve: c }, 'Curve label') : false);

  return (
    <>
      <Menu
        open={!!menu && !!l}
        onClose={close}
        anchorReference="anchorPosition"
        anchorPosition={menu ? { top: menu.y, left: menu.x } : undefined}
        slotProps={{ list: { dense: true, 'aria-label': 'Label actions' } as Record<string, unknown> }}
        data-testid="label-context-menu"
      >
        {l && [
          <MenuItem key="title" disabled dense>
            <Typography variant="caption">{blocked ?? `"${l.text.split('\n')[0].slice(0, 32)}"`}</Typography>
          </MenuItem>,
          item('Edit text', 'Enter', () => beginLabelEdit(editor, l.id), 'edit'),
          item('Generate name', '', generate, 'generate', !nameSource(editor)),
          <MenuItem key="presets" dense disabled={!!blocked} onClick={(e) => setPresetsOpen(e.currentTarget)} data-testid="labelmenu-presets">
            <ListItemText>Apply preset</ListItemText>
            <Typography variant="caption" color="text.secondary" sx={{ ml: 2 }}>
              ▸
            </Typography>
          </MenuItem>,
          <Divider key="d1" />,
          item('Curve up (∩)', '', () => curveBy(0.25), 'curve-up'),
          item('Curve down (∪)', '', () => curveBy(-0.25), 'curve-down'),
          item('Fit to path…', '', () => setLabelPicking(editor, true), 'fit'),
          item('Straighten', '', () => straightenLabel(editor, l.id), 'straighten', !l.spline && !l.curve),
          <Divider key="d2" />,
          item('Bring to front', 'Shift+]', () => orderLabel(editor, l.id, 'front'), 'front'),
          item('Bring forward', ']', () => orderLabel(editor, l.id, 'forward'), 'forward'),
          item('Send backward', '[', () => orderLabel(editor, l.id, 'backward'), 'backward'),
          item('Send to back', 'Shift+[', () => orderLabel(editor, l.id, 'back'), 'back'),
          <Divider key="d3" />,
          item('Duplicate', 'Ctrl+D', () => duplicateLabel(editor, l.id), 'duplicate'),
          item('Copy style', '', () => copyLabelStyle(editor, l.id), 'copy-style'),
          item('Paste style', '', () => pasteLabelStyle(editor, l.id), 'paste-style', !ui.styleClipboard),
          item('Delete', 'Del', () => deleteLabels(editor, [l.id]), 'delete'),
        ]}
      </Menu>
      <Menu open={!!presetsOpen && !!l} anchorEl={presetsOpen} onClose={close} anchorOrigin={{ vertical: 'top', horizontal: 'right' }} slotProps={{ list: { dense: true, 'aria-label': 'Label presets' } as Record<string, unknown> }}>
        {l &&
          mapLabelPresets(editor.doc).map((p) => (
            <MenuItem
              key={p.id}
              dense
              selected={p.id === l.preset}
              onClick={() => {
                close();
                void applyPresetToLabel(editor, l.id, p.id);
              }}
              data-testid={`labelmenu-preset-${p.id}`}
            >
              {p.name}
            </MenuItem>
          ))}
      </Menu>
    </>
  );
}
