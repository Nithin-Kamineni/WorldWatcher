import { useState, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import AutoAwesomeMosaicIcon from '@mui/icons-material/AutoAwesomeMosaic';
import { addLibraryMapToCampaign } from '../../../api/resources/mapLibrary';
import { useCampaignStore } from '../../../store/useCampaignStore';
import { mapPath } from '../../../routes/paths';
import { useRouteIds } from '../../../routes/useRouteIds';
import { MapLibraryDialog } from '../MapLibraryDialog';

interface SuggestMapButtonProps {
  campaignId: string;
  encounterId: string;
  encounterName: string;
  /** Defaults to the route's :worldId - every campaign page has one. */
  worldId?: string;
}

/** "Suggest a map" (ML3): opens the battle-map library on the maps ranked for this encounter,
 * with the library's usual Add-to-campaign. Sits beside Run on map, which is what you do next. */
export function SuggestMapButton({ campaignId, encounterId, encounterName, worldId: worldIdProp }: SuggestMapButtonProps) {
  const params = useRouteIds();
  const worldId = worldIdProp ?? params.worldId ?? '';
  const navigate = useNavigate();
  const adoptServerMap = useCampaignStore((s) => s.adoptServerMap);
  const [open, setOpen] = useState(false);

  return (
    <>
      <Tooltip title="Suggest a library map for this encounter">
        <IconButton
          size="small"
          aria-label={`Suggest a map for ${encounterName}`}
          onClick={(event: MouseEvent) => {
            event.stopPropagation();
            setOpen(true);
          }}
        >
          <AutoAwesomeMosaicIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      {open && (
        // Rendered only while open: a table of encounters must not mount a dialog per row.
        <span onClick={(event) => event.stopPropagation()}>
          <MapLibraryDialog
            open
            suggestFor={{ encounterId, encounterName }}
            onClose={() => setOpen(false)}
            onAdd={async (libraryMapId) => {
              const copy = await addLibraryMapToCampaign(libraryMapId, campaignId);
              await adoptServerMap(campaignId, copy);
              return copy;
            }}
            onOpenAdded={(mapId) => {
              setOpen(false);
              navigate(mapPath(worldId, campaignId, mapId));
            }}
          />
        </span>
      )}
    </>
  );
}
