import { useRef } from 'react';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import type { Editor } from '../../editor/core/Editor';
import { DEFAULT_SHADOW, layerShadow, layerYSort, type ObjectShadow } from '../../editor/core/document/objects';
import type { Layer } from '../../editor/core/document/types';
import { useEditor } from './EditorContext';
import { ShadowSliders } from './ObjectPropertiesPanel';

/** Where a layer sits in the document, for a live (non-undo) params write. */
function paramsPath(editor: Editor, id: string): Array<string | number> | null {
  const gi = editor.doc.groups.findIndex((g) => g.layers.some((l) => l.id === id));
  if (gi < 0) return null;
  return ['groups', gi, 'layers', editor.doc.groups[gi].layers.findIndex((l) => l.id === id), 'params'];
}

/** A stamps layer's settings (Phase 4): Y-sorting (lower stamps overlap upper ones - the
 * Wonderdraft default) and the layer's default drop shadow, which every object without its own
 * shadow override uses. Each change is ONE undo step: shadow sliders preview live with plain
 * journaled writes, then put the old params back and record the final value with `setLayer`. */
export function StampLayerControls({ layer }: { layer: Layer }) {
  const editor = useEditor();
  const ySort = layerYSort(layer.params);
  const shadow = layerShadow(layer.params);
  const original = useRef<Record<string, unknown> | null>(null);

  const setParams = (params: Record<string, unknown>, label: string) => void editor.setLayer(layer.id, { params }, label);
  const live = (label: string, f: (v: number) => ObjectShadow) => ({
    onChange: (_: Event, v: number | number[]) => {
      const path = paramsPath(editor, layer.id);
      if (!path) return;
      original.current ??= layer.params;
      editor.writeDoc([{ path, value: { ...original.current, shadow: f(v as number) } }]);
    },
    onChangeCommitted: () => {
      const before = original.current;
      original.current = null;
      const path = paramsPath(editor, layer.id);
      if (!before || !path) return;
      const final = findParams(editor, layer.id);
      editor.writeDoc([{ path, value: before }]);
      setParams(final ?? before, `${label} of "${layer.name}"`);
    },
  });

  return (
    <Stack sx={{ pl: 1, pr: 1, pb: 0.5 }} onClick={(e) => e.stopPropagation()} data-testid={`stamp-layer-controls-${layer.id}`}>
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <Tooltip title="Lower stamps draw over upper ones (Wonderdraft's default). Bring forward / back still wins.">
          <FormControlLabel
            sx={{ m: 0 }}
            control={<Checkbox size="small" checked={ySort} onChange={(e) => setParams({ ...layer.params, ySort: e.target.checked }, `Y-sort of "${layer.name}"`)} slotProps={{ input: { 'aria-label': `Y-sort ${layer.name}` } }} />}
            label={<Typography variant="caption">Y-sort</Typography>}
          />
        </Tooltip>
        <Tooltip title="The drop shadow of every stamp on this layer that has no shadow of its own">
          <FormControlLabel
            sx={{ m: 0 }}
            control={
              <Checkbox
                size="small"
                checked={!!shadow}
                onChange={(e) => setParams({ ...layer.params, shadow: e.target.checked ? { ...DEFAULT_SHADOW } : null }, `Shadow of "${layer.name}"`)}
                slotProps={{ input: { 'aria-label': `Drop shadow on ${layer.name}`, 'data-testid': `layer-shadow-${layer.id}` } as Record<string, unknown> }}
              />
            }
            label={<Typography variant="caption">Drop shadow</Typography>}
          />
        </Tooltip>
      </Stack>
      {shadow && <ShadowSliders shadow={shadow} live={live} />}
    </Stack>
  );
}

function findParams(editor: Editor, id: string): Record<string, unknown> | null {
  for (const g of editor.doc.groups) for (const l of g.layers) if (l.id === id) return l.params;
  return null;
}
