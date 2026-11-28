import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import BrushIcon from '@mui/icons-material/Brush';
import FormatColorResetIcon from '@mui/icons-material/FormatColorReset';
import PanToolIcon from '@mui/icons-material/PanTool';
import ZoomInIcon from '@mui/icons-material/ZoomIn';
import { TOOL_ORDER } from '../../editor/core/tools/builtinTools';
import { EDITOR_RAIL_WIDTH } from '../../theme/layout';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';

const ICONS: Record<string, ReactElement> = {
  pan: <PanToolIcon fontSize="small" />,
  zoom: <ZoomInIcon fontSize="small" />,
  brush: <BrushIcon fontSize="small" />,
  eraser: <FormatColorResetIcon fontSize="small" />,
};

/** Left tool rail (Plan/06 §1). Tooltips carry name, hotkey and one line (U6). Later phases
 * add groups with flyouts; Phase 1 has four tools, so they sit flat. */
export function EditorToolRail() {
  const editor = useEditor();
  useEditorVersion();
  const groups: Array<Array<(typeof TOOL_ORDER)[number]>> = [
    ['pan', 'zoom'],
    ['brush', 'eraser'],
  ];
  return (
    <Box
      component="nav"
      aria-label="Tools"
      sx={{ width: EDITOR_RAIL_WIDTH, flex: '0 0 auto', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0.5, py: 1, borderRight: 1, borderColor: 'divider', bgcolor: 'background.paper' }}
    >
      {groups.map((ids, gi) => (
        <Box key={gi} sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0.5, width: '100%' }}>
          {gi > 0 && <Divider flexItem sx={{ my: 0.5 }} />}
          {ids.map((id) => {
            const tool = editor.tools.get(id);
            if (!tool) return null;
            const active = editor.activeToolId === id;
            return (
              <Tooltip
                key={id}
                placement="right"
                title={
                  <Box>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {tool.label} <span style={{ opacity: 0.7 }}>({tool.hotkey})</span>
                    </Typography>
                    <Typography variant="caption">{tool.hint}</Typography>
                  </Box>
                }
              >
                <IconButton
                  aria-label={`${tool.label} (${tool.hotkey})`}
                  aria-pressed={active}
                  data-testid={`tool-${id}`}
                  onClick={() => editor.setTool(id)}
                  sx={{
                    width: su(40),
                    height: su(40),
                    borderRadius: 1.5,
                    color: active ? 'primary.contrastText' : 'text.secondary',
                    bgcolor: active ? 'primary.main' : 'transparent',
                    '&:hover': { bgcolor: active ? 'primary.dark' : 'action.hover' },
                  }}
                >
                  {ICONS[id]}
                </IconButton>
              </Tooltip>
            );
          })}
        </Box>
      ))}
    </Box>
  );
}
