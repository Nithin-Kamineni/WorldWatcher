/** What every remappable editor binding DOES (Phase 9). The keyboard handler (EditorPage), the
 * command palette's tool / action rows and the `?` sheet's "try it" all call `runEditorAction`,
 * so a binding behaves the same whichever way it is reached (U12 keyboard-complete). */
import type { Editor } from '../../editor/core/Editor';
import { SMART_BRUSH_ID, SMART_ERASER_ID } from '../../editor/core/keymap/bindings';
import { brushForKey } from '../../editor/core/tools/terrainTools';
import { toggleGrid } from '../../editor/core/overlay/gridActions';
import { globeAvailable, globeShown, globeUi, leaveGlobeFor, toggleGlobe } from '../../editor/core/globe/globeState';
import { lightUi, setLightPreview } from '../../editor/core/battle/lightActions';
import { openLandmassWizard } from '../../store/useLandmassWizardStore';
import { toggleAssetBrowser } from '../../store/useAssetBrowserStore';
import { useEditorUiStore } from '../../store/useEditorUiStore';
import { useEditorChromeStore } from '../../store/useEditorChromeStore';
import { startEditorTour } from './editorTour';
import { runCommandBinding } from './paletteRun';
import { cycleChatLayout, toggleChat } from './chat/chatDockState';
import { availableMapViews, mapViewState, nextMapView, setMapView } from '../../editor/core/view/mapView';
import { climateFieldsKey } from '../../editor/core/worldgen/climateFieldsCache';

export interface EditorActionContext {
  editor: Editor;
  viewSize(): { width: number; height: number } | null;
  exportMap(): void;
  publish: { enabled: boolean; run(): void };
  notify(message: string, severity?: 'info' | 'warning' | 'error' | 'success'): void;
}

/** Pick a tool if this map's mode has it (a land tool on a battlemap is not reachable). */
export function pickTool(editor: Editor, id: string): boolean {
  const tool = editor.tools.get(id);
  if (!tool) return false;
  if (tool.modes && !tool.modes.includes(editor.doc.mode)) return false;
  leaveGlobeFor(editor, tool); // Plan/10 §4.6: a flat-only tool picked on the globe switches to Flat
  editor.setTool(id);
  return true;
}

/** Run a binding; false when it does nothing here (so the key is left to the browser). */
export function runEditorAction(id: string, ctx: EditorActionContext): boolean {
  const { editor } = ctx;
  if (id.startsWith('tool.')) return pickTool(editor, id.slice(5));
  // Plan/11 UI6: a key assigned to a palette command runs it the palette's way (one undo step).
  if (id.startsWith('cmd.')) return runCommandBinding(editor, id);
  const view = () => ctx.viewSize();
  switch (id) {
    case SMART_BRUSH_ID:
      return pickTool(editor, brushForKey(editor, 'b'));
    case SMART_ERASER_ID:
      return pickTool(editor, brushForKey(editor, 'e'));
    case 'edit.undo':
      void editor.undo();
      return true;
    case 'edit.redo':
    case 'edit.redoAlt':
      void editor.redo();
      return true;
    case 'project.save':
      void editor.save().then((ok) => ok && ctx.notify('Saved', 'success'));
      return true;
    case 'project.export':
      ctx.exportMap();
      return true;
    case 'project.publish':
      if (!ctx.publish.enabled) return false;
      ctx.publish.run();
      return true;
    case 'landmass.wizard':
      if (editor.doc.mode !== 'atlas') return false;
      openLandmassWizard();
      return true;
    case 'view.fit': {
      const v = view();
      if (!v) return false;
      if (globeShown(editor)) {
        globeUi(editor).camera.home(); // the globe's "fit" is its Home view
        return true;
      }
      editor.camera.fit({ x: 0, y: 0, width: editor.doc.canvas.width, height: editor.doc.canvas.height }, v.width, v.height, 32);
      return true;
    }
    case 'view.actual':
    case 'view.zoomIn':
    case 'view.zoomOut': {
      const v = view();
      if (!v) return false;
      if (globeShown(editor)) {
        const cam = globeUi(editor).camera;
        cam.zoomAt(v.width / 2, v.height / 2, id === 'view.zoomIn' ? 1.25 : id === 'view.zoomOut' ? 0.8 : 1 / cam.zoom);
        return true;
      }
      const k = id === 'view.actual' ? 1 / editor.camera.zoom : id === 'view.zoomIn' ? 1.25 : 0.8;
      editor.camera.zoomAt({ x: v.width / 2, y: v.height / 2 }, k);
      return true;
    }
    case 'view.panels': {
      const ui = useEditorUiStore.getState();
      ui.setPanelsHidden(!ui.panelsHidden);
      return true;
    }
    case 'grid.toggle':
      void toggleGrid(editor);
      return true;
    case 'view.globe':
      if (editor.doc.mode !== 'atlas') return false;
      if (!globeAvailable(editor)) {
        ctx.notify('Only 2:1 world maps have a globe - Map menu > Make globe-ready pads this one', 'info');
        return true;
      }
      toggleGlobe(editor, view());
      return true;
    case 'view.nextMapView': {
      if (editor.doc.mode !== 'atlas') return false;
      const climate = !!climateFieldsKey(editor);
      const magic = !!editor.doc.magic; // Plan 12 S8: the Magic view
      if (!climate && !magic) {
        ctx.notify('Map views need a map with a generated world (and its climate) or magic', 'info');
        return true;
      }
      const next = nextMapView(mapViewState(editor).view, availableMapViews({ climate, magic }));
      setMapView(editor, { view: next });
      return true;
    }
    case 'view.lighting':
      if (editor.doc.mode !== 'battlemap') return false;
      setLightPreview(editor, !lightUi(editor).preview);
      return true;
    case 'assets.toggle':
      toggleAssetBrowser();
      return true;
    case 'chat.toggle':
      toggleChat();
      return true;
    case 'chat.layout':
      cycleChatLayout();
      return true;
    case 'history.open':
      useEditorChromeStore.getState().openHistory();
      return true;
    case 'help.shortcuts':
      useEditorChromeStore.getState().openShortcuts();
      return true;
    case 'help.tour':
      return startEditorTour(editor.doc.mode);
    default:
      return false;
  }
}
