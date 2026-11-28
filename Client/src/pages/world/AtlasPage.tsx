import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import { useRouteIds } from '../../routes/useRouteIds';
import { SectionLayout } from '../../components/shell/SectionLayout';
import { Breadcrumbs } from '../../components/layout/Breadcrumbs';
import { MapProjectList } from '../../components/editor/MapProjectList';
import { NewMapDialog } from '../../components/editor/NewMapDialog';
import { useWorldStore, getWorldById } from '../../store/useWorldStore';
import { worldPath } from '../../routes/paths';

/** The world's maps, made in the map editor (ED1). Phase 8 turns this into the Atlas proper:
 * a hero map with pins linked to NPCs, factions and quests, and nested detail maps. */
export function AtlasPage() {
  const { worldId } = useRouteIds();
  const worlds = useWorldStore((s) => s.worlds);
  const world = getWorldById(worlds, worldId);
  const [newOpen, setNewOpen] = useState(false);

  return (
    <SectionLayout worldId={worldId!}>
      <Breadcrumbs items={[{ label: world?.name ?? '…', to: worldPath(worldId, '/home') }, { label: 'Atlas' }]} />
      <Stack direction="row" sx={{ alignItems: 'center', mb: 2, gap: 1 }}>
        <Box sx={{ flex: 1 }}>
          <Typography variant="body2" color="text.secondary">
            World, region and city maps. Pins linked to your NPCs, factions and quests arrive with the Atlas view (Phase 8).
          </Typography>
        </Box>
        <Button variant="contained" startIcon={<AddIcon />} onClick={() => setNewOpen(true)} data-testid="atlas-new-map">
          New map
        </Button>
      </Stack>
      {worldId && <MapProjectList worldId={worldId} emptyText="No maps yet. “New map” starts an 8K atlas map in the editor." />}
      {worldId && <NewMapDialog open={newOpen} onClose={() => setNewOpen(false)} worldId={worldId} defaultMode="atlas" />}
    </SectionLayout>
  );
}
