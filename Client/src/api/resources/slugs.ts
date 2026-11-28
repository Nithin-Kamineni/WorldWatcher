import { apiGet } from '../client';
import type { ApiSlugResolution } from '../types';

/** Each value may be a slug or a legacy UUID; see Server/app/api/routers/slugs.py. */
export interface SlugQuery {
  world?: string;
  campaign?: string;
  map?: string;
  note?: string;
  chat?: string;
  article?: string;
  project?: string;
}

export const resolveSlugs = (query: SlugQuery) => apiGet<ApiSlugResolution>('/slugs/resolve', { ...query });
