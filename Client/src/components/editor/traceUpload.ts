/** "Trace image…" (Phase 6): pick a picture, upload it as an asset (the normal asset upload, so
 * the trace follows the project wherever it is opened), and add it as a TraceItem centred on the
 * view and contain-fitted to the canvas; then switch to the trace tool so its options show. */
import { uploadAsset } from '../../api/resources/assets';
import type { Editor } from '../../editor/core/Editor';
import { TRACE_ASSET_TYPE, addTrace } from '../../editor/core/overlay/traceActions';
import { TRACE_TOOL_ID } from '../../editor/core/tools/traceTool';

function pickFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif';
    input.style.display = 'none';
    input.setAttribute('data-testid', 'trace-file-input');
    let settled = false;
    const done = (f: File | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(f);
    };
    input.addEventListener('change', () => done(input.files?.[0] ?? null));
    input.addEventListener('cancel', () => done(null));
    document.body.appendChild(input);
    input.click();
  });
}

/** The world point at the centre of the canvas on screen. */
function viewCentre(editor: Editor): { x: number; y: number } {
  const el = document.querySelector('[data-testid="editor-canvas"]');
  const r = el?.getBoundingClientRect();
  if (!r || !r.width) return { x: editor.doc.canvas.width / 2, y: editor.doc.canvas.height / 2 };
  return editor.camera.screenToWorld({ x: r.width / 2, y: r.height / 2 });
}

/** Upload `file` and add it as a trace image. Resolves the new item's id, or null. */
export async function addTraceFromFile(editor: Editor, file: File): Promise<string | null> {
  let size: { width: number; height: number } | null = null;
  try {
    const bmp = await createImageBitmap(file);
    size = { width: bmp.width, height: bmp.height };
    bmp.close();
  } catch {
    editor.notify('That file is not an image this browser can read.', 'warning');
    return null;
  }
  let assetId: string;
  try {
    assetId = (await uploadAsset(file, TRACE_ASSET_TYPE)).id;
  } catch (e) {
    editor.notify(`Could not upload the trace image: ${e instanceof Error ? e.message : String(e)}`, 'error');
    return null;
  }
  const c = viewCentre(editor);
  const id = await addTrace(editor, { assetId, width: size.width, height: size.height, cx: c.x, cy: c.y });
  if (id) editor.setTool(TRACE_TOOL_ID);
  return id;
}

/** The menu item: file picker -> upload -> trace item. */
export async function pickTraceImage(editor: Editor): Promise<string | null> {
  const file = await pickFile();
  return file ? addTraceFromFile(editor, file) : null;
}
