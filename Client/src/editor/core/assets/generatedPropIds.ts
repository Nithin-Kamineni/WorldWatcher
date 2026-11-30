/** Procedural prop asset ids (`gen:<def>:<seed>`, generatedProps.ts) - in their own module so the
 * renderer can recognise one without importing the generators. Pure. */

export const GEN_PREFIX = 'gen:';

export function propAssetId(defId: string, seed: number): string {
  return `${GEN_PREFIX}${defId}:${seed | 0}`;
}

/** `gen:<def>:<seed>` -> its parts; null for anything else (a real catalogue id). */
export function parsePropAssetId(id: string): { defId: string; seed: number } | null {
  if (!id.startsWith(GEN_PREFIX)) return null;
  const rest = id.slice(GEN_PREFIX.length);
  const i = rest.lastIndexOf(':');
  if (i <= 0) return null;
  const seed = Number(rest.slice(i + 1));
  return Number.isInteger(seed) ? { defId: rest.slice(0, i), seed } : null;
}
