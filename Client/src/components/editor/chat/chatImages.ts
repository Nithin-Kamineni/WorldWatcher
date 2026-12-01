/** Pictures sent to the map chat (Plan/11 §5.10b): attachments are shrunk to at most 1024 px on
 * the long edge before they leave the PC, and "Let Claude look" sends one 512 px view. The size
 * maths is pure (unit-tested); the canvas work is a small DOM helper below it. */
import type { WireImage } from './mapChatProtocol';

/** The long edge an attached picture is shrunk to. */
export const ATTACH_MAX_EDGE = 1024;
/** "Let Claude look": the size of the one map view it sends. */
export const LOOK_EDGE = 512;

/** The size a `width` x `height` picture is drawn at so its long edge is at most `maxEdge` -
 * never enlarged, never below 1 px, aspect kept (rounded). Pure. */
export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number; scaled: boolean } {
  const w = Math.max(1, Math.round(width) || 1);
  const h = Math.max(1, Math.round(height) || 1);
  const long = Math.max(w, h);
  if (long <= maxEdge) return { width: w, height: h, scaled: false };
  const k = maxEdge / long;
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)), scaled: true };
}

/** Which encoding a shrunk picture is sent in: JPEG for photos (smaller), PNG for anything that
 * may carry transparency or hard edges (sketches). Pure. */
export function wireTypeFor(sourceType: string): 'image/png' | 'image/jpeg' {
  return sourceType === 'image/jpeg' ? 'image/jpeg' : 'image/png';
}

/** base64 out of a data: URL (the wire wants no prefix). Pure. */
export function stripDataUrl(dataUrl: string): string {
  const i = dataUrl.indexOf(',');
  return i >= 0 ? dataUrl.slice(i + 1) : dataUrl;
}

/** DOM: decode a picture, draw it at <= `maxEdge` and encode it for the wire. A picture already
 * small enough in a wire type is still re-encoded, which also strips its metadata. */
export async function shrinkForWire(blob: Blob, maxEdge = ATTACH_MAX_EDGE): Promise<Pick<WireImage, 'mediaType' | 'data'> & { width: number; height: number }> {
  const bitmap = await createImageBitmap(blob);
  try {
    const size = fitWithin(bitmap.width, bitmap.height, maxEdge);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not shrink the picture (no 2D canvas)');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    const mediaType = wireTypeFor(blob.type);
    const data = stripDataUrl(canvas.toDataURL(mediaType, mediaType === 'image/jpeg' ? 0.86 : undefined));
    return { mediaType, data, width: size.width, height: size.height };
  } finally {
    bitmap.close();
  }
}

/** DOM: base64 (no prefix) -> a Blob, for a thumbnail of a picture that came back as data. */
export function base64ToBlob(data: string, type: string): Blob {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}
