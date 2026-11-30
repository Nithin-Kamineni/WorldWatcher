/** Which stamp-art pages to drop (ED4a 3). Pure - no Pixi - so the policy is unit-tested
 * (`artLru.test.ts`); ObjectRenderer (GPU sources) and objectTextures.ts (decoded CPU bitmaps)
 * both run it.
 *
 * A page is IN USE while an object on a shown layer (or the ghost) draws with it: those are never
 * dropped, so nothing on screen ever pops. Everything else is a candidate, least recently used
 * first:
 *   - over the budget, drop candidates until back under it;
 *   - Memory Governor step >= 1 (cache pressure) also drops candidates idle for IDLE_MS;
 *   - step >= 3 (heap pressure / allocation failure) drops every candidate.
 * A dropped page comes back on demand: the GPU copy re-uploads from the CPU bitmap (if that is
 * still cached) or is fetched again (the browser's HTTP cache usually has it). */

export interface ArtPage {
  key: string;
  bytes: number;
  /** ms timestamp it was last in use (or loaded). */
  lastUsed: number;
  inUse: boolean;
}

/** Governor step >= 1: an unused page idle this long goes. */
export const ART_IDLE_MS = 5000;

export function chooseArtEvictions(pages: readonly ArtPage[], budget: number, step: number, now: number): string[] {
  let total = 0;
  for (const p of pages) total += p.bytes;
  const candidates = pages.filter((p) => !p.inUse).sort((a, b) => a.lastUsed - b.lastUsed || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const out: string[] = [];
  for (const p of candidates) {
    const drop = step >= 3 || total > budget || (step >= 1 && now - p.lastUsed >= ART_IDLE_MS);
    if (!drop) continue;
    out.push(p.key);
    total -= p.bytes;
  }
  return out;
}
