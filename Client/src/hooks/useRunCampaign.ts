import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useNavMemoryStore } from '../store/useNavMemoryStore';
import { campaignPath } from '../routes/paths';

/** Makes the campaign the world's active one and opens its Play page in a running session
 * (starting one if needed) - home to a running session in one click (the campaign cards' "Run" buttons). */
export function useRunCampaign() {
  const navigate = useNavigate();
  const setActiveCampaign = useNavMemoryStore((s) => s.setActiveCampaign);
  return useCallback(
    (worldId: string, campaignId: string) => {
      setActiveCampaign(worldId, campaignId);
      // ?run=1: PlayPage starts a session if none is running, so Run never stops on the
      // setup screen (checklist CK2).
      navigate(campaignPath(worldId, campaignId, '/play?run=1'));
    },
    [navigate, setActiveCampaign],
  );
}
