import { useEffect, useRef, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';
import Box from '@mui/material/Box';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import { EDITOR_INSPECTOR_WIDTH } from '../../theme/layout';
import { su, UI_SCALE } from '../../theme/uiScale';
import { useEditorChromeStore } from '../../store/useEditorChromeStore';
import { CHAT_PANEL_WIDTH_MAX, CHAT_PANEL_WIDTH_MIN, useEditorUiStore, type InspectorTab } from '../../store/useEditorUiStore';
import { useEditor } from './EditorContext';
import { EditorToolOptions } from './EditorToolOptions';
import { EditorLayerPanel } from './EditorLayerPanel';
import { StylePanel } from './StylePanel';
import { TOUR_TARGETS } from './tourTargets';
import { LazyChatDock } from './chat/LazyChatDock';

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
  // Plan/11 UI8 (D15 b, the default layout): while the map chat is open "in the panel" it is a
  // fourth tab, and the panel widens to its remembered width (su(360)-su(560)). Its selection is
  // separate from the remembered tab, so closing the chat falls back to whatever was open before.
  const chatHere = useEditorUiStore((s) => s.chatOpen && s.chatLayout === 'panel');
  const chatSelected = useEditorUiStore((s) => s.chatTabSelected);
  const chatWidth = useEditorUiStore((s) => s.chatPanelWidth);
  const setChatSelected = useEditorUiStore((s) => s.setChatTabSelected);
  const showChat = chatHere && chatSelected;
  const asideRef = useRef<HTMLElement>(null);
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
    setChatSelected(false);
  }, [toolId, mode, setTab, setChatSelected]);

  // Drag the panel's left edge to size it while it holds the chat. The width is written to the
  // element while dragging and to the store (persisted) once, on release.
  const startResize = (e: ReactPointerEvent) => {
    const el = asideRef.current;
    if (!el) return;
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = chatWidth;
    let w = w0;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      w = Math.min(CHAT_PANEL_WIDTH_MAX, Math.max(CHAT_PANEL_WIDTH_MIN, w0 + (x0 - ev.clientX) / UI_SCALE));
      el.style.width = `${su(w)}px`;
    };
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
      useEditorUiStore.getState().setChatPanelWidth(w);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  };

  return (
    <Box
      component="aside"
      ref={asideRef}
      data-testid="editor-inspector"
      data-chat={chatHere ? 'open' : undefined}
      sx={{ position: 'relative', width: chatHere ? su(chatWidth) : EDITOR_INSPECTOR_WIDTH, flex: '0 0 auto', display: 'flex', flexDirection: 'column', minHeight: 0, borderLeft: 1, borderColor: 'editor.chromeBorder', bgcolor: 'editor.chrome' }}
    >
      {showChat && (
        <Box
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the panel"
          data-testid="chat-resize"
          onPointerDown={startResize}
          sx={{ position: 'absolute', left: -su(3), top: 0, bottom: 0, width: su(6), cursor: 'col-resize', zIndex: 2, '&:hover': { bgcolor: 'primary.main', opacity: 0.35 } }}
        />
      )}
      <Tabs
        value={showChat ? 'chat' : tab}
        onChange={(_, v: InspectorTab | 'chat') => {
          if (v === 'chat') {
            setChatSelected(true);
            return;
          }
          setChatSelected(false);
          setTab(mode, v);
        }}
        variant="fullWidth"
        // `minWidth: 0` matters: MUI's default Tab min-width is 90 px, which beats `fullWidth` -
        // three of them need 270 px and the panel is su(320) = 192 px at the DM's scale, so Style
        // sat off the right edge where it could not be clicked.
        sx={{ minHeight: su(36), borderBottom: 1, borderColor: 'editor.chromeBorder', '& .MuiTab-root': { minHeight: su(36), minWidth: 0, px: 1, textTransform: 'none', fontSize: 'caption.fontSize' } }}
      >
        {TABS.map((t) => (
          <Tab key={t.id} value={t.id} label={t.label} data-testid={`inspector-tab-${t.id}`} data-tour={t.tour} />
        ))}
        {chatHere && <Tab value="chat" label="Chat" data-testid="inspector-tab-chat" />}
      </Tabs>
      <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'auto' }}>
        {showChat ? (
          <LazyChatDock layout="panel" />
        ) : (
          <>
            {tab === 'tool' && <EditorToolOptions />}
            {tab === 'layers' && <EditorLayerPanel />}
            {tab === 'style' && <StylePanel />}
          </>
        )}
      </Box>
    </Box>
  );
}
