/** Thin fetch wrapper for the WorldWatcher FastAPI backend. Every
 * resource module in src/api/ builds on these four functions instead of
 * calling fetch() directly, so error handling and base-URL config stay
 * in exactly one place. */

/** Falls back to the page's own origin (via the client container's nginx
 * reverse proxy) so the built image works from any host - LAN IP, phone,
 * etc - without baking in a fixed URL at build time. Local `npm run dev`
 * keeps using the explicit URL from .env instead, since there's no proxy
 * in front of the Vite dev server. */
// `globalThis`, not `window`: the export upload worker imports this module too.
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? `${globalThis.location.origin}/api`).replace(/\/+$/, '');

export class ApiError extends Error {
  status: number;
  detail: unknown;

  constructor(status: number, message: string, detail?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

/** An array value repeats the key (`?tags=a&tags=b`), which is how FastAPI reads a list query param. */
export type QueryParams = Record<string, string | number | boolean | undefined | null | readonly string[]>;

/** The absolute URL of an API path, for things fetched outside these helpers (image bytes). */
export const apiUrl = (path: string, params?: QueryParams): string => buildUrl(path, params);

function buildUrl(path: string, params?: QueryParams): string {
  const url = new URL(API_BASE_URL + path);
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || value === '') continue;
      if (Array.isArray(value)) {
        for (const item of value) url.searchParams.append(key, item);
        continue;
      }
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

async function request<T>(
  method: string,
  path: string,
  options: { params?: QueryParams; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const { params, body, signal } = options;
  const res = await fetch(buildUrl(path, params), {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  const data: unknown = text ? JSON.parse(text) : undefined;

  if (!res.ok) {
    const record = data as { detail?: unknown; error?: unknown } | undefined;
    const rawMessage = record?.detail ?? record?.error ?? res.statusText;
    const message = typeof rawMessage === 'string' ? rawMessage : JSON.stringify(rawMessage);
    throw new ApiError(res.status, message, data);
  }

  return data as T;
}

export const apiGet = <T>(path: string, params?: QueryParams, signal?: AbortSignal) =>
  request<T>('GET', path, { params, signal });

export const apiPost = <T>(path: string, body?: unknown, params?: QueryParams) =>
  request<T>('POST', path, { body, params });

export const apiPatch = <T>(path: string, body: unknown) => request<T>('PATCH', path, { body });

export const apiPut = <T>(path: string, body: unknown) => request<T>('PUT', path, { body });

/** `T` for the few DELETEs that answer with a body (e.g. /editor-assets/{id}). */
export const apiDelete = <T = void>(path: string) => request<T>('DELETE', path);

/** Multipart upload (used only for POST /assets/upload). */
export async function apiUpload<T>(path: string, file: File, fields: QueryParams = {}): Promise<T> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(buildUrl(path, fields), { method: 'POST', body: form });
  const text = await res.text();
  const data: unknown = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    const record = data as { detail?: unknown } | undefined;
    const rawMessage = record?.detail ?? res.statusText;
    throw new ApiError(res.status, typeof rawMessage === 'string' ? rawMessage : JSON.stringify(rawMessage), data);
  }
  return data as T;
}

/** A request that needs what `request` doesn't do: custom headers (`If-Match`), a binary body,
 * or a binary response. Non-2xx throws ApiError exactly like the JSON helpers; the caller reads
 * the Response body itself. Used by the map editor (resources/mapProjects.ts, exportJobs.ts). */
export async function apiRaw(
  method: string,
  path: string,
  options: { params?: QueryParams; headers?: Record<string, string>; json?: unknown; body?: BodyInit; signal?: AbortSignal } = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...options.headers };
  let body = options.body;
  if (options.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.json);
  }
  const res = await fetch(buildUrl(path, options.params), { method, headers, body, signal: options.signal });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = text;
    }
    const record = data as { detail?: unknown } | undefined;
    const raw = record?.detail ?? res.statusText;
    throw new ApiError(res.status, typeof raw === 'string' ? raw : JSON.stringify(raw), data);
  }
  return res;
}

export interface PageMeta {
  total: number;
  limit: number;
  offset: number;
  count: number;
}

export interface Page<T> {
  items: T[];
  meta: PageMeta;
}

export function assetFileUrl(assetId: string | null | undefined): string {
  if (!assetId) return '';
  return `${API_BASE_URL}/assets/${assetId}/file`;
}

/** A server-cached JPEG thumbnail (long edge 240 / 480 / 960) - for browse grids, where the
 * multi-megabyte originals would cost hundreds of MB per page. */
export function assetThumbUrl(assetId: string | null | undefined, size: 240 | 480 | 960 = 480): string {
  if (!assetId) return '';
  return `${API_BASE_URL}/assets/${assetId}/thumb?size=${size}`;
}

/** One 512² WebP tile of an asset's pyramid (Phase P). Immutable, long-cached by the server. */
export function assetPyramidTileUrl(assetId: string, level: number, x: number, y: number): string {
  return `${API_BASE_URL}/assets/${assetId}/pyramid/${level}/${x}_${y}`;
}

/** The asset id inside one of our own file URLs (`.../assets/<uuid>/file`), else null - how the
 * play map finds a floor's pyramid from the background URL MapCanvas is given. */
export function assetIdFromFileUrl(url: string): string | null {
  const m = /\/assets\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/file(?:[?#]|$)/i.exec(url);
  return m ? m[1].toLowerCase() : null;
}
