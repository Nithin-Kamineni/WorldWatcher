/** Installs the browser side of `handout.render` / `book.make` (core/automation/handoutCommands.ts)
 * on import - EditorPage imports it, like outputService. */
import { getActiveEditor } from '../../automation/activeEditor';
import { useWorldStore } from '../../store/useWorldStore';
import { AutomationError } from '../core/automation/registry';
import { setHandoutBookService, type HandoutBookService } from '../core/automation/handoutCommands';
import { DEFAULT_HANDOUT_OPTIONS } from '../core/handout/handout';
import { defaultBookSpec, makeAtlasBook } from './atlasBookIo';
import { hasUnexplored, renderHandout, saveHandout } from './handoutIo';

function active(editorId: string) {
  const a = getActiveEditor();
  if (!a || a.editor.projectId !== editorId) throw new AutomationError('The map is not open in the editor.');
  return a;
}

const service: HandoutBookService = {
  async handout(editor, req) {
    const { scene } = active(editor.projectId);
    const { size, title, legend, pins, save, ...opts } = req;
    const canvas = await renderHandout(scene, editor, {
      size: size ?? 2048,
      options: { ...DEFAULT_HANDOUT_OPTIONS, ...opts },
      title: title ?? editor.name,
      legend: legend ?? false,
      pins: pins ?? true,
    });
    const ctx = canvas.getContext('2d');
    const alphaAt = (x: number, y: number) => (ctx ? ctx.getImageData(x, y, 1, 1).data[3] : 255);
    let saved = false;
    if (save) saved = (await saveHandout(canvas, editor.name)).saved;
    return { width: canvas.width, height: canvas.height, cornerAlpha: alphaAt(1, 1), centreAlpha: alphaAt(canvas.width >> 1, canvas.height >> 1), hasUnexplored: hasUnexplored(editor), saved };
  },
  async book(editor, req) {
    const { worldId } = active(editor.projectId);
    const worldName = useWorldStore.getState().worlds.find((w) => w.id === worldId)?.name ?? '';
    const base = defaultBookSpec(worldName);
    const res = await makeAtlasBook(editor, worldId, {
      title: req.title ?? base.title,
      subtitle: req.subtitle ?? '',
      player: req.player ?? base.player,
      paper: req.paper ?? base.paper,
      index: req.index ?? true,
      legends: req.legends ?? true,
      views: req.views ?? true,
    }, () => undefined);
    return { assetId: res.asset_id, url: res.url, pages: res.pages, maps: res.maps, indexEntries: res.index_entries };
  },
};

setHandoutBookService(service);
