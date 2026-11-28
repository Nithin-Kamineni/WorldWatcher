import Box from '@mui/material/Box';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { useEditor, useEditorVersion } from './EditorContext';

/** Right panel, top: the active tool's options (Plan/06 §1). Values are per tool and remembered
 * across reloads - the page mirrors them into useEditorUiStore. Slider drags update the editor
 * directly; options are not document content, so they're not undo steps. */
export function EditorToolOptions() {
  const editor = useEditor();
  useEditorVersion();
  const tool = editor.activeTool;
  if (!tool) return null;
  const o = editor.toolOptions();
  const spec = tool.options;
  const layer = editor.activeLayer;
  return (
    <Box sx={{ p: 1.5, borderBottom: 1, borderColor: 'divider' }} data-testid="tool-options">
      <Typography variant="overline" color="text.secondary">
        {tool.label}
      </Typography>
      {!spec ? (
        <Typography variant="body2" color="text.secondary">
          {tool.hint}
        </Typography>
      ) : (
        <Stack spacing={1}>
          {spec.size && (
            <Row label="Size" value={`${o.size}px`}>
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
          )}
          {spec.hardness && (
            <Row label="Hardness" value={o.hardness.toFixed(2)}>
              <Slider size="small" aria-label="Brush hardness" min={0} max={1} step={0.05} value={o.hardness} onChange={(_, v) => editor.setToolOptions(tool.id, { hardness: v as number })} />
            </Row>
          )}
          {spec.strength && (
            <Row label="Strength" value={o.strength.toFixed(2)}>
              <Slider size="small" aria-label="Brush strength" min={0.05} max={1} step={0.05} value={o.strength} onChange={(_, v) => editor.setToolOptions(tool.id, { strength: v as number })} />
            </Row>
          )}
          <Typography variant="caption" color="text.secondary">
            {layer ? `On layer: ${layer.name}` : 'Pick a layer below'} · [ ] size
          </Typography>
        </Stack>
      )}
    </Box>
  );
}

function Row({ label, value, children }: { label: string; value: string; children: React.ReactNode }) {
  return (
    <Box>
      <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
        <Typography variant="caption">{label}</Typography>
        <Typography variant="caption" color="text.secondary">
          {value}
        </Typography>
      </Stack>
      {children}
    </Box>
  );
}
