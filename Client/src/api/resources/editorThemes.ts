/** Saved editor themes (Phase 9 theme manager; `routers/editor_themes.py`). Global, like the
 * stamp library. `data` is a `.wwtheme.json` body - build and validate it with
 * `editor/core/theme/themeFile.ts`, never by hand. */
import { apiDelete, apiGet, apiPost, apiPut } from '../client';

export interface ApiEditorTheme {
  id: string;
  name: string;
  data: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export const listEditorThemes = () => apiGet<ApiEditorTheme[]>('/editor-themes');
export const createEditorTheme = (name: string, data: Record<string, unknown>) =>
  apiPost<ApiEditorTheme>('/editor-themes', { name, data });
export const updateEditorTheme = (id: string, name: string, data: Record<string, unknown>) =>
  apiPut<ApiEditorTheme>(`/editor-themes/${id}`, { name, data });
export const deleteEditorTheme = (id: string) => apiDelete(`/editor-themes/${id}`);
