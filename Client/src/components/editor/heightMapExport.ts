/** Map menu › Export height map (16-bit PNG) - checklist F12.
 *
 * The heights at the elevation layer's own mask resolution (1:4 of the canvas, the land's tile
 * grid), one 16-bit grey sample per mask px: elevation byte × 257 (so 255 -> 65535 exactly) where
 * the land mask is >= 128, else 0. The sea is 0 whatever the elevation layer holds under it,
 * because heights draw on land only (AU, "Elevation"). Encoded by `editor/io/png16.ts`; the
 * deflate is the browser's async CompressionStream, so the page keeps drawing while it runs. */
import type { Editor } from '../../editor/core/Editor';
import { findElevationLayer } from '../../editor/core/document/elevation';
import { landLayerId } from '../../editor/core/procgen/applyLandmass';
import { normalizeWorldgen } from '../../editor/core/worldgen/record';
import { browserDeflate, encodeGray16Png } from '../../editor/io/png16';
import { safeFileName, saveBytesAs } from '../../desktop/shell';

/** Why the export can't run on this map, or null when it can. */
export function heightExportBlocker(editor: Editor): string | null {
  if (editor.doc.mode !== 'atlas') return 'Battlemaps have no heights';
  if (!findElevationLayer(editor.doc)) return 'No heights yet - generate a world, import a height map or paint relief first';
  if (!landLayerId(editor)) return 'This map has no land layer';
  return null;
}

/** Build the PNG bytes (exported for the automation-free path and a future command). */
export async function encodeHeightMap(editor: Editor): Promise<{ png: Uint8Array; width: number; height: number; peakM: number | null }> {
  const landId = landLayerId(editor);
  const elevLayer = findElevationLayer(editor.doc);
  if (!landId || !elevLayer) throw new Error(heightExportBlocker(editor) ?? 'Nothing to export');
  await editor.idle();
  const elev = editor.rasterFor(elevLayer.id);
  const land = editor.rasterFor(landId);
  const W = elev.maskWidth;
  const H = elev.maskHeight;
  const heights = elev.readRegion(0, 0, W, H);
  // Elevation shares the land's scale today; sample nearest if that ever changes.
  const same = land.maskWidth === W && land.maskHeight === H;
  const LW = land.maskWidth;
  const LH = land.maskHeight;
  const landMask = land.readRegion(0, 0, LW, LH);
  const out = new Uint16Array(W * H);
  for (let y = 0; y < H; y++) {
    const ly = same ? y : Math.min(LH - 1, Math.floor(((y + 0.5) * LH) / H));
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const li = same ? i : ly * LW + Math.min(LW - 1, Math.floor(((x + 0.5) * LW) / W));
      out[i] = landMask[li] >= 128 ? heights[i] * 257 : 0;
    }
  }
  const rec = normalizeWorldgen(editor.doc.worldgen);
  const peakM = rec ? Math.round(rec.elevationPeakM) : null;
  const text: Record<string, string> = { Software: 'WorldWatcher', Title: editor.name };
  text.Description =
    peakM != null
      ? `Height map of ${editor.name}. 0 = sea level; 65535 = ${peakM} m; linear. ${W} x ${H} px for a ${editor.doc.canvas.width} x ${editor.doc.canvas.height} px map.`
      : `Height map of ${editor.name}. 0 = sea level; 65535 = the highest elevation step; linear. ${W} x ${H} px for a ${editor.doc.canvas.width} x ${editor.doc.canvas.height} px map.`;
  const png = await encodeGray16Png(W, H, out, browserDeflate, text);
  return { png, width: W, height: H, peakM };
}

/** Encode and save; resolves the message to show (or null when the DM cancelled the picker). */
export async function exportHeightMap(editor: Editor): Promise<string | null> {
  const { png, width, height } = await encodeHeightMap(editor);
  const outcome = await saveBytesAs(png, {
    suggestedName: safeFileName(`${editor.name} height 16-bit`, 'png'),
    filters: [{ name: 'PNG image', extensions: ['png'] }],
  });
  if (!outcome.saved) return null;
  return `Height map saved - ${width.toLocaleString('en-US')} × ${height.toLocaleString('en-US')} px, 16-bit`;
}
