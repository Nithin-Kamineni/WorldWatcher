import type { MouseEvent } from 'react';
import Button from '@mui/material/Button';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import { useRunCampaign } from '../../hooks/useRunCampaign';

interface CampaignRunButtonProps {
  worldId: string;
  campaignId: string;
  campaignName: string;
}

/** The "Run" button on a campaign card. Stops propagation, since cards are themselves
 * clickable (they open / select the campaign). */
export function CampaignRunButton({ worldId, campaignId, campaignName }: CampaignRunButtonProps) {
  const run = useRunCampaign();
  return (
    <Button
      size="small"
      variant="contained"
      color="success"
      startIcon={<PlayArrowIcon />}
      aria-label={`Run ${campaignName}`}
      onClick={(e: MouseEvent) => {
        e.stopPropagation();
        run(worldId, campaignId);
      }}
    >
      Run
    </Button>
  );
}
