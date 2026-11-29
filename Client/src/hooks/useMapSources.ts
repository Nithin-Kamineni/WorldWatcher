/** Phase 7 entry points (decision 10): which of these maps came from a map-editor project
 * (`map_projects.linked_map_id` / `library_map_id`), for "Edit in editor" on the Maps page and an
 * encounter's map. One request per distinct id set; ids are compared as a sorted key so a
 * re-render with a fresh array does not refetch. */
import { useEffect, useMemo, useState } from 'react';
import { getMapSources, type ApiMapSource } from '../api/resources/battlemapSend';
import { editorPath } from '../routes/paths';

const EMPTY: ReadonlyMap<string, ApiMapSource> = new Map();

export function useMapSources(mapIds: readonly (string | null | undefined)[]): ReadonlyMap<string, ApiMapSource> {
  const key = useMemo(() => [...new Set(mapIds.filter((id): id is string => !!id))].sort().join(','), [mapIds]);
  const [state, setState] = useState<{ key: string; map: ReadonlyMap<string, ApiMapSource> }>({ key: '', map: EMPTY });
  useEffect(() => {
    if (!key) return;
    let live = true;
    getMapSources(key.split(','))
      .then((rows) => live && setState({ key, map: new Map(rows.map((r) => [r.map_id, r])) }))
      .catch(() => live && setState({ key, map: EMPTY }));
    return () => {
      live = false;
    };
  }, [key]);
  return key && state.key === key ? state.map : EMPTY;
}

/** The editor URL of a map's source project, or null. */
export function mapEditorHref(sources: ReadonlyMap<string, ApiMapSource>, mapId: string | null | undefined): string | null {
  const s = mapId ? sources.get(mapId) : undefined;
  return s ? editorPath(s.world_id, s.project_id) : null;
}
