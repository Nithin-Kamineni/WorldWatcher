import { useEffect, useRef, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import { EDITOR_INSPECTOR_WIDTH } from '../../theme/layout';
import { su } from '../../theme/uiScale';
import { useEditorChromeStore } from '../../store/useEditorChromeStore';
import { useEditorUiStore, type InspectorTab } from '../../store/useEditorUiStore';
import { useEditor } from './EditorContext';
import { EditorToolOptions } from './EditorToolOptions';
import { EditorLayerPanel } from './EditorLayerPanel';
import { StylePanel } from './StylePanel';
import { TOUR_TARGETS } from './tourTargets';

const TABS: ReadonlyArray<{ id: InspectorTab; label: string; tour?: string }> = [
  { id: 'tool', label: 'Tool', tour: TOUR_TARGETS.toolTab },
  { id: 'layers', label: 'Layers', tour: TOUR_TARGETS.layersTab },
  { id: 'style', label: 'Style', tour: TOUR_TARGETS.styleTab },
];

/** Plan/11 UI2 §3.4: the right panel is three tabs instead of four stacked, always-open panels.
 * Tool holds the active tool's strip, header, selection and options; Layers the layer tree; Style
 * the old Look and Grid panels. Each scrolls on its own and the choice is remembered per map mode
 * (useEditorUiStore, persist v3 - a v2 record opens on Tool).
 *
 * This is what makes T2 true: at rest only one tab's controls are on screen, so the layer rows'
 * eyes and arrows no longer count against every other panel. */
export function EditorInspector() {
  const editor = useEditor();
  const mode = editor.doc.mode;
  const tab = useEditorUiStore((s) => s.inspectorTabByMode[mode] ?? 'tool');
  const setTab = useEditorUiStore((s) => s.setInspectorTab);
  // UI1: right-clicking `#` in the view cluster asks for the grid settings; they live in Style now.
  const gridRequest = useEditorChromeStore((s) => s.gridPanelRequest);
  const seenRequest = useRef(gridRequest);
  const setStyleSection = useEditorUiStore((s) => s.setStyleSection);
  useEffect(() => {
    if (gridRequest === seenRequest.current) return;
    seenRequest.current = gridRequest;
    setTab(mode, 'style');
    setStyleSection('grid');
  }, [gridRequest, mode, setTab, setStyleSection]);

  // Picking a tool - rail, strip, hotkey, palette or automation - brings the Tool tab forward.
  // Without this, choosing a brush while the Style tab is open changes nothing on screen, and the
  // DM has to work out that their options are behind a tab (Wonderdraft does the same).
  const toolId = useSyncExternalStore(
    (cb) => editor.subscribe(cb),
    () => editor.activeToolId,
  );
  const seenTool = useRef(toolId);
  useEffect(() => {
    if (seenTool.current === toolId) return;
    seenTool.current = toolId;
    setTab(mode, 'tool');
  }, [toolId, mode, setTab]);

  return (
    <Box
      component="aside"
      data-testid="editor-inspector"
      sx={{ width: EDITOR_INSPECTOR_WIDTH, flex: '0 0 auto', display: 'flex', flexDirection: 'column', minHeight: 0, borderLeft: 1, borderColor: 'editor.chromeBorder', bgcolor: 'editor.chrome' }}
    >
      <Tabs
        value={tab}
        onChange={(_, v: InspectorTab) => setTab(mode, v)}
        variant="fullWidth"
        // `minWidth: 0` matters: MUI's default Tab min-width is 90 px, which beats `fullWidth` -
        // three of them need 270 px and the panel is su(320) = 192 px at the DM's scale, so Style
        // sat off the right edge where it could not be clicked.
        sx={{ minHeight: su(36), borderBottom: 1, borderColor: 'editor.chromeBorder', '& .MuiTab-root': { minHeight: su(36), minWidth: 0, px: 1, textTransform: 'none', fontSize: 'caption.fontSize' } }}
      >
        {TABS.map((t) => (
          <Tab key={t.id} value={t.id} label={t.label} data-testid={`inspector-tab-${t.id}`} data-tour={t.tour} />
        ))}
      </Tabs>
      <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'auto' }}>
        {tab === 'tool' && <EditorToolOptions />}
        {tab === 'layers' && <EditorLayerPanel />}
        {tab === 'style' && <StylePanel />}
      </Box>
    </Box>
  );
}
