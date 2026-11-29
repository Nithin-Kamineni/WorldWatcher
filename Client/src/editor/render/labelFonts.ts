/** Label font loader (Phase 6): fetches a family's MTSDF atlas (JSON + PNG) from the local backend
 * (`GET /editor-fonts/{fontId}.json|.png`, Server/app/api/routers/editor_fonts.py), registers its
 * metrics (core/labels/fonts.ts `registerFontMetrics`) and keeps the decoded atlas bitmap.
 *
 * On demand only: the LabelRenderer asks for the families its labels use (`labelFontBitmap`), and
 * the fallback font ('default', for glyphs a font lacks) comes along with the first one. Metrics
 * are registered only once BOTH files have arrived, so a family never lays out with real metrics
 * while it has nothing to draw with.
 *
 * The bitmaps are the CPU copy and live for the page (as with stamp art): after a lost context
 * the renderer makes new GPU textures from them without fetching again. A family whose atlas
 * isn't built (or a backend that is down) resolves to nothing: labels keep the approximate
 * metrics and don't draw; a later ask retries after a short back-off. */
import { apiUrl } from '../../api/client';
import { FALLBACK_FONT_ID, canonicalFamily, fontId, registerFallbackMetrics, registerFontMetrics } from '../core/labels/fonts';
import { metricsFromAtlasJson, type MsdfAtlasJson } from '../core/labels/msdfAtlas';

interface Entry {
  bitmap: ImageBitmap | null;
  pending: Promise<void> | null;
  failedAt: number;
}

const RETRY_MS = 5000;
const entries = new Map<string, Entry>();
let version = 0;

export function labelFontUrl(id: string, ext: 'json' | 'png'): string {
  return apiUrl(`/editor-fonts/${encodeURIComponent(id)}.${ext}`);
}

/** Bumped whenever an atlas arrives. */
export function labelFontsVersion(): number {
  return version;
}

async function load(id: string, family: string | null): Promise<ImageBitmap | null> {
  try {
    const [jr, pr] = await Promise.all([fetch(labelFontUrl(id, 'json')), fetch(labelFontUrl(id, 'png'))]);
    if (!jr.ok || !pr.ok) return null;
    const json = (await jr.json()) as MsdfAtlasJson;
    // Raw channels: RGB is the MSDF, A the true distance - never premultiply or colour-manage.
    const bitmap = await createImageBitmap(await pr.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const metrics = metricsFromAtlasJson(json, family ?? FALLBACK_FONT_ID);
    // Store the bitmap BEFORE registering: listeners (the renderer) look it up synchronously.
    entries.get(id)!.bitmap = bitmap;
    version++;
    if (family) registerFontMetrics(metrics);
    else registerFallbackMetrics(metrics);
    return bitmap;
  } catch {
    return null;
  }
}

function want(id: string, family: string | null): ImageBitmap | null {
  let e = entries.get(id);
  if (!e) {
    e = { bitmap: null, pending: null, failedAt: -Infinity };
    entries.set(id, e);
  }
  if (e.bitmap) return e.bitmap;
  if (!e.pending && performance.now() - e.failedAt > RETRY_MS) {
    const entry = e;
    entry.pending = load(id, family).then((b) => {
      entry.pending = null;
      if (!b) entry.failedAt = performance.now();
    });
  }
  return null;
}

/** The atlas bitmap of `family` (any spelling; unknown names = the default family), or null while
 * it loads - a load (and the fallback font's) is started. */
export function labelFontBitmap(family: string): ImageBitmap | null {
  want(FALLBACK_FONT_ID, null);
  const fam = canonicalFamily(family);
  return want(fontId(fam), fam);
}

/** The fallback font's atlas bitmap, or null while it loads. */
export function fallbackFontBitmap(): ImageBitmap | null {
  return want(FALLBACK_FONT_ID, null);
}

/** Start loading `family` (e.g. when the label tool picks it), without waiting. */
export function preloadLabelFont(family: string): void {
  labelFontBitmap(family);
}

/** Every requested atlas has arrived or failed - for pixel tests (`LabelRenderer.settled()`). */
export async function labelFontsSettled(): Promise<void> {
  for (;;) {
    const pending = [...entries.values()].map((e) => e.pending).filter((p): p is Promise<void> => !!p);
    if (!pending.length) return;
    await Promise.all(pending);
  }
}

/** The families whose atlases are on this page (diagnostics / automation). */
export function loadedLabelFonts(): string[] {
  return [...entries].filter(([, e]) => e.bitmap).map(([id]) => id);
}

/** GET /editor-fonts: the font ids built on this machine ([] when the backend has none). */
export async function listServerLabelFonts(): Promise<string[]> {
  try {
    const res = await fetch(apiUrl('/editor-fonts'));
    if (!res.ok) return [];
    const body = (await res.json()) as { fonts?: string[] };
    return Array.isArray(body.fonts) ? body.fonts : [];
  } catch {
    return [];
  }
}
