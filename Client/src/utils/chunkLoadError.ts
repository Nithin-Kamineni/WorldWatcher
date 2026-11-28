/** Recognises the error a `React.lazy` page throws when its chunk cannot be downloaded - the
 * usual cause being a redeploy while the tab was open, so the hashed file it asks for no
 * longer exists (checklist R3). Reloading fetches the new index.html and its new chunk names,
 * which is why the error boundary offers a reload rather than "try again".
 *
 * Each browser words it differently, and Vite adds its own for a failed CSS preload. */
const CHUNK_ERROR_PATTERNS: readonly RegExp[] = [
  /failed to fetch dynamically imported module/i, // Chrome / Edge
  /error loading dynamically imported module/i, // Firefox
  /importing a module script failed/i, // Safari
  /unable to preload css/i, // Vite's CSS preload helper
  /loading (css )?chunk [\w-]+ failed/i, // webpack-style wording, in case a library uses it
];

export function isChunkLoadError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  if (name === 'ChunkLoadError') return true;
  if (typeof message !== 'string') return false;
  return CHUNK_ERROR_PATTERNS.some((re) => re.test(message));
}

/** The error's own text for the fallback screen - the message, falling back to whatever the
 * thrown value stringifies to (a page can `throw 'oops'`). */
export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}
