import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { categoriesFor, categoryOf } from '../../editor/core/tools/toolCategories';
import { globeShown, leaveGlobeFor, toolOnGlobe } from '../../editor/core/globe/globeState';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { useEditorKeymap, withKey } from './editorKeymap';
import { ToolIcon } from './ToolIcon';

/** AU7: the active rail category's tools, as a row at the top of the options panel - the second
 * half of the Wonderdraft-style rail. Each button is `tool-<id>` (aria-pressed when active), with
 * its name, hotkey and one line in the tooltip. Re-renders with EditorToolOptions. */
export function EditorToolStrip() {
  const editor = useEditor();
  const keys = useEditorKeymap();
  const cats = categoriesFor(editor);
  const cat = categoryOf(editor.activeToolId, cats);
  if (!cat) return null;
  const onGlobe = globeShown(editor);
  return (
    <Box sx={{ mb: 1 }} data-testid="tool-strip">
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.6 }}>
        {cat.label}
      </Typography>
      <Box role="toolbar" aria-label={`${cat.label} tools`} sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
        {cat.tools.map((id) => {
          const tool = editor.tools.get(id);
          if (!tool) return null;
          const active = editor.activeToolId === id;
          const hotkey = keys.toolKey(id);
          const flatOnly = onGlobe && !toolOnGlobe(tool);
          return (
            <Tooltip
              key={id}
              placement="bottom"
              title={
                <Box>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    {tool.label} {hotkey && <span style={{ opacity: 0.7 }}>({hotkey})</span>}
                  </Typography>
                  <Typography variant="caption">{tool.hint}</Typography>
                  {flatOnly && (
                    <Typography variant="caption" component="div" sx={{ mt: 0.5, fontStyle: 'italic', opacity: 0.85 }}>
                      Flat view only - picking it switches to the flat view
                    </Typography>
                  )}
                </Box>
              }
            >
              <IconButton
                aria-label={hotkey ? `${tool.label} (${hotkey})` : tool.label}
                aria-pressed={active}
                data-testid={`tool-${id}`}
                data-flat-only={flatOnly || undefined}
                onClick={() => {
                  leaveGlobeFor(editor, tool);
                  editor.setTool(id);
                }}
                sx={{
                  opacity: flatOnly ? 0.38 : 1,
                  width: su(40),
                  height: su(40),
                  borderRadius: 1.5,
                  border: 1,
                  borderColor: active ? 'primary.main' : 'divider',
                  color: active ? 'primary.contrastText' : 'text.secondary',
                  bgcolor: active ? 'primary.main' : 'transparent',
                  '&:hover': { bgcolor: active ? 'primary.dark' : 'action.hover' },
                }}
              >
                <ToolIcon id={id} label={tool.label} />
              </IconButton>
            </Tooltip>
          );
        })}
      </Box>
      <Typography variant="body2" sx={{ mt: 0.75, fontWeight: 600 }}>
        {withKey(editor.activeTool?.label ?? '', keys.toolKey(editor.activeToolId))}
      </Typography>
    </Box>
  );
}
