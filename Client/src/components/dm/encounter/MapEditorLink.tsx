/** Phase 7 (decision 10): an encounter's map (`encounters.map_id` / the combat block's map) links
 * through to the map-editor project it was sent from, when it was. Renders nothing otherwise. */
import { useMemo } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Button from '@mui/material/Button';
import BrushIcon from '@mui/icons-material/Brush';
import { mapEditorHref, useMapSources } from '../../../hooks/useMapSources';

export function MapEditorLink({ mapId }: { mapId: string | null | undefined }) {
  const ids = useMemo(() => [mapId], [mapId]);
  const sources = useMapSources(ids);
  const href = mapEditorHref(sources, mapId);
  if (!href) return null;
  return (
    <Button size="small" component={RouterLink} to={href} startIcon={<BrushIcon fontSize="small" />} sx={{ alignSelf: 'flex-start', mt: -1 }} data-testid="encounter-map-edit-in-editor">
      Edit this map in the map editor
    </Button>
  );
}
