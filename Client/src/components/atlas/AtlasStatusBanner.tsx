/** The Atlas viewer's status line (Phase 8, top centre): "Previewing as players" while the DM
 * previews the player view, and "Edited since last publish" when the shown render is older than
 * the map (services/map_publish.py). Pins and territories are live, so this only ever means the
 * PICTURE is behind - the editor publishes on the way out.
 *
 * Plan/10 GLB-S3: in the player preview, "3 pins and 1 territory are under unexplored land and
 * hidden" (mock-up 5) - text built from the server's GM summary, never counted on the client. */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import EditNoteIcon from '@mui/icons-material/EditNote';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import VisibilityIcon from '@mui/icons-material/Visibility';
import { useAtlasViewerStore } from '../../store/useAtlasViewerStore';
import type { AtlasView } from '../../types/atlas';
import { su } from '../../theme/uiScale';

export function AtlasStatusBanner({ view, player, worldId, hiddenText = null }: { view: AtlasView | null; player: boolean; worldId: string; hiddenText?: string | null }) {
  const setPlayerPreview = useAtlasViewerStore((s) => s.setPlayerPreview);
  const stale = !!view && view.publishedRevision !== null && view.editedSincePublish;
  if (!player && !stale) return null;
  return (
    <Box sx={{ position: 'absolute', top: su(12), left: '50%', transform: 'translateX(-50%)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0.75, zIndex: 4, pointerEvents: 'none' }}>
      {player && (
        <Box
          data-testid="atlas-player-banner"
          sx={(t) => ({
            pointerEvents: 'auto',
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            pl: 1.5,
            pr: 0.5,
            height: su(34),
            borderRadius: `${su(17)}px`,
            color: t.palette.primary.contrastText,
            bgcolor: alpha(t.palette.primary.main, 0.94),
            boxShadow: `0 ${su(4)}px ${su(14)}px ${alpha('#000', 0.28)}`,
            backdropFilter: 'blur(6px)',
            animation: 'atlasBannerIn 160ms ease-out',
            '@keyframes atlasBannerIn': { from: { opacity: 0, transform: 'translateY(-4px)' }, to: { opacity: 1, transform: 'none' } },
          })}
        >
          <VisibilityIcon sx={{ fontSize: su(17) }} />
          <Typography sx={{ fontSize: su(12.5), fontWeight: 700, letterSpacing: '0.02em', whiteSpace: 'nowrap' }}>Previewing as players</Typography>
          <Typography sx={{ fontSize: su(11.5), opacity: 0.85, whiteSpace: 'nowrap', display: { xs: 'none', sm: 'block' } }}>GM-only pins, groups and layers are hidden</Typography>
          <Button
            size="small"
            onClick={() => setPlayerPreview(worldId, false)}
            data-testid="atlas-player-banner-exit"
            sx={(t) => ({ ml: 0.5, height: su(26), minWidth: 0, px: 1.25, borderRadius: `${su(13)}px`, fontSize: su(11.5), textTransform: 'none', color: 'inherit', bgcolor: alpha(t.palette.common.white, 0.16), '&:hover': { bgcolor: alpha(t.palette.common.white, 0.26) } })}
          >
            Back to GM
          </Button>
        </Box>
      )}
      {player && hiddenText && (
        <Box
          data-testid="atlas-hidden-banner"
          sx={(t) => ({
            display: 'flex',
            alignItems: 'center',
            gap: 0.75,
            px: 1.25,
            minHeight: su(28),
            maxWidth: `min(${su(560)}px, calc(100vw - ${su(48)}px))`,
            borderRadius: `${su(8)}px`,
            border: `1px solid ${alpha('#6fa8dc', 0.5)}`,
            color: t.palette.mode === 'dark' ? '#dbe8f5' : '#1f4466',
            bgcolor: t.palette.mode === 'dark' ? alpha('#16202b', 0.9) : alpha('#eef5fc', 0.94),
            backdropFilter: 'blur(6px)',
            boxShadow: 1,
            animation: 'atlasBannerIn 160ms ease-out',
          })}
        >
          <VisibilityOffIcon sx={{ fontSize: su(15), opacity: 0.85, flexShrink: 0 }} />
          <Typography sx={{ fontSize: su(12), fontWeight: 600, lineHeight: 1.35, py: 0.4 }}>{hiddenText}</Typography>
        </Box>
      )}
      {stale && (
        <Tooltip title={player ? 'Players see the last published map. It updates when the editor publishes (on Publish, and when you leave the editor).' : 'The picture is the last published render; pins and territories are live. Publish in the editor (it also publishes when you leave it).'}>
          <Box
            data-testid="atlas-edited-chip"
            sx={(t) => ({
              pointerEvents: 'auto',
              display: 'flex',
              alignItems: 'center',
              gap: 0.75,
              px: 1.25,
              height: su(26),
              borderRadius: `${su(13)}px`,
              border: 1,
              borderColor: alpha(t.palette.warning.main, 0.6),
              color: t.palette.mode === 'dark' ? t.palette.warning.light : t.palette.warning.dark,
              bgcolor: alpha(t.palette.background.paper, 0.92),
              backdropFilter: 'blur(6px)',
              boxShadow: 1,
            })}
          >
            <EditNoteIcon sx={{ fontSize: su(15) }} />
            <Typography sx={{ fontSize: su(11.5), fontWeight: 600, whiteSpace: 'nowrap' }}>Edited since last publish</Typography>
          </Box>
        </Tooltip>
      )}
    </Box>
  );
}
