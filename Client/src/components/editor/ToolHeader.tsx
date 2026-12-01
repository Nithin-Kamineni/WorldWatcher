import { useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Divider from '@mui/material/Divider';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import LayersIcon from '@mui/icons-material/Layers';
import type { Editor } from '../../editor/core/Editor';
import type { Layer, LayerKind } from '../../editor/core/document/types';
import { layersOnActiveFloor } from '../../editor/core/battle/floors';
import { newLayerMaterials } from '../../editor/core/paint/materials';
import { rgbaColourParams } from '../../editor/core/paint/colourLayer';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { useEditorKeymap, withKey } from './editorKeymap';

/** The kinds the chip can make on the spot, with the name and params the Add-layer menu uses.
 * A kind that is not here (land, freshwater, elevation, unexplored, pins, lights, filter) is
 * either one-per-map or has its own flow, so the chip only ever picks an existing one. */
const CREATABLE: Partial<Record<LayerKind, { label: string; name?: string; params?: (editor: Editor) => Record<string, unknown> }>> = {
  labels: { label: 'New labels layer', name: 'Labels' },
  overlays: { label: 'New overlays layer', name: 'Overlays' },
  stamps: { label: 'New symbols layer', name: 'Symbols' },
  paths: { label: 'New paths layer', name: 'Paths' },
  regions: { label: 'New regions layer', name: 'Regions' },
  colourPaint: { label: 'New colour paint layer', params: () => rgbaColourParams('land', '#6b8f47') },
  texturePaint: { label: 'New texture paint layer', params: (e) => ({ colour: '#8a7f6e', materials: newLayerMaterials(e.doc.mode) }) },
};

/** Plan/11 UI2 §3.4 (2): the Tool tab's header line - the tool's name and key on the left, and
 * the LAYER CHIP on the right, which names the layer this tool will write to and opens a picker
 * of the layers it can write to plus "New … layer".
 *
 * This replaces the generic "On layer: X" caption under the sliders (ED5a 8: the path tool used
 * to say nothing useful about which paths layer it drew on). */
export function ToolHeader() {
  const editor = useEditor();
  const keys = useEditorKeymap();
  const tool = editor.activeTool;
  if (!tool) return null;
  return (
    <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5, minHeight: su(32) }} data-testid="tool-header">
      <Typography variant="body2" sx={{ fontWeight: 600, flex: 1, minWidth: 0 }} noWrap>
        {withKey(tool.label, keys.toolKey(tool.id))}
      </Typography>
      <LayerChip />
    </Stack>
  );
}

/** `▣ Ground colour ▾`. Hidden for a tool that writes to no layer (pan, zoom, measure). */
export function LayerChip() {
  const editor = useEditor();
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const tool = editor.activeTool;
  const kinds = tool?.layerKinds;
  if (!tool || !kinds || !kinds.length) return null;
  const choices = pickableLayers(editor, kinds);
  const active = editor.activeLayer;
  const current = active && kinds.includes(active.kind) ? active : choices[0] ?? null;
  const creatable = kinds.map((k) => [k, CREATABLE[k]] as const).filter((e): e is [LayerKind, NonNullable<(typeof CREATABLE)[LayerKind]>] => !!e[1]);
  // Nothing to name and nothing to offer: no chip rather than a dead control (the tool makes the
  // layer it needs on first use - AU's rule).
  if (!current && !creatable.length) return null;
  const label = current ? current.name : `${creatable[0][1].label.replace(/^New /, '')} (will create)`;
  return (
    <>
      <Tooltip title={current ? `This tool writes to "${current.name}". Click to pick another layer.` : 'This tool will make the layer it needs the first time you use it.'}>
        <ButtonBase
          data-testid="tool-layer-chip"
          data-layer={current?.id ?? ''}
          aria-label={`Layer: ${label}`}
          onClick={(e) => setMenu(e.currentTarget)}
          sx={{
            maxWidth: su(150),
            px: 0.75,
            py: 0.25,
            gap: 0.25,
            borderRadius: 1,
            border: 1,
            borderColor: 'divider',
            color: current ? 'text.primary' : 'text.secondary',
            '&:hover': { bgcolor: 'action.hover' },
          }}
        >
          <LayersIcon sx={{ fontSize: su(14), opacity: 0.7 }} />
          <Typography variant="caption" noWrap sx={{ minWidth: 0 }}>
            {label}
          </Typography>
          <ArrowDropDownIcon sx={{ fontSize: su(16), opacity: 0.7 }} />
        </ButtonBase>
      </Tooltip>
      <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)} data-testid="tool-layer-menu">
        {choices.map((l) => (
          <MenuItem
            key={l.id}
            selected={l.id === current?.id}
            data-testid={`tool-layer-${l.id}`}
            onClick={() => {
              setMenu(null);
              editor.setActiveLayer(l.id);
            }}
          >
            {l.name}
          </MenuItem>
        ))}
        {!choices.length && (
          <MenuItem disabled>
            <Typography variant="caption">No layer this tool can write to yet</Typography>
          </MenuItem>
        )}
        {creatable.length > 0 && <Divider />}
        {creatable.map(([kind, spec]) => (
          <MenuItem
            key={kind}
            data-testid={`tool-layer-new-${kind}`}
            onClick={() => {
              setMenu(null);
              void editor.addLayer(kind, spec.name, spec.params?.(editor) ?? {}).then((id) => editor.setActiveLayer(id));
            }}
          >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              <LayersIcon sx={{ fontSize: su(14), opacity: 0.6 }} />
              {spec.label}
            </Box>
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

/** The layers of those kinds on the shown floor, topmost first (the order the Layers tab lists). */
function pickableLayers(editor: Editor, kinds: readonly LayerKind[]): Layer[] {
  const out: Layer[] = [];
  for (const g of [...editor.doc.groups].reverse()) for (const l of [...layersOnActiveFloor(editor, g.layers)].reverse()) if (kinds.includes(l.kind)) out.push(l);
  return out;
}
