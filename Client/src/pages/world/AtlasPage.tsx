import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import Link from '@mui/material/Link';
import ListItemIcon from '@mui/material/ListItemIcon';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Skeleton from '@mui/material/Skeleton';
import ToggleButton from '@mui/material/ToggleButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import AddIcon from '@mui/icons-material/Add';
import EditIcon from '@mui/icons-material/Edit';
import MapIcon from '@mui/icons-material/Map';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import StarIcon from '@mui/icons-material/Star';
import StarBorderIcon from '@mui/icons-material/StarBorder';
import VisibilityIcon from '@mui/icons-material/Visibility';
import OpenInFullIcon from '@mui/icons-material/OpenInFull';
import LayersIcon from '@mui/icons-material/Layers';
import NavigateNextIcon from '@mui/icons-material/NavigateNext';
import ExploreOutlinedIcon from '@mui/icons-material/ExploreOutlined';
import { useRouteIds } from '../../routes/useRouteIds';
import { SectionLayout } from '../../components/shell/SectionLayout';
import { MapProjectList } from '../../components/editor/MapProjectList';
import { NewMapDialog } from '../../components/editor/NewMapDialog';
import { WonderdraftImportDialog } from '../../components/atlas/WonderdraftImportDialog';
import FileOpenIcon from '@mui/icons-material/FileOpenOutlined';
import { useWorldStore, getWorldById } from '../../store/useWorldStore';
import { useMapProjectStore } from '../../store/useMapProjectStore';
import { useAtlasViewerStore } from '../../store/useAtlasViewerStore';
import { atlasPath, editorPath, worldPath } from '../../routes/paths';
import { assetThumbUrl } from '../../api/client';
import { getAtlasBreadcrumb, getAtlasOverview, resolveAtlasLinks, setAtlasHero } from '../../api/resources/atlas';
import { createLinkResolver } from '../../editor/core/atlas/links';
import type { AtlasOverview, AtlasProjectCard, AtlasView, BreadcrumbItem } from '../../types/atlas';
import { formatRelativeTime } from '../../utils/formatRelativeTime';
import { su } from '../../theme/uiScale';
import { ATLAS_DISPLAY_FONT } from '../../components/atlas/PinPreviewCard';
import { prefetchAtlasView } from '../../components/atlas/atlasPrefetch';

/** The light viewer is its own chunk (Pixi + the play map's pyramid streamer); the editor bundle
 * is never loaded from here. */
const loadViewer = () => import('../../components/atlas/AtlasViewer');
const AtlasViewer = lazy(loadViewer);

/** The world's Atlas (ED8, Plan/03 §9): the hero map shown big in the light viewer, the other
 * top-level maps as cards, world-level battlemaps below. `/w/:w/atlas/:projectId` shows one map
 * (a detail map included) full size, with its world -> region -> city breadcrumb. */
export function AtlasPage() {
  const { worldId, projectId } = useRouteIds();
  const navigate = useNavigate();
  const worlds = useWorldStore((s) => s.worlds);
  const world = getWorldById(worlds, worldId);
  const loadProjects = useMapProjectStore((s) => s.loadForWorld);
  const player = useAtlasViewerStore((s) => !!(worldId && s.playerPreview[worldId]));
  const setPlayerPreview = useAtlasViewerStore((s) => s.setPlayerPreview);

  // `?preview=players` / `?preview=gm` sets the preview toggle (shareable, and how the automation
  // demo screenshots the players' view).
  const [searchParams, setSearchParams] = useSearchParams();
  const previewParam = searchParams.get('preview');
  // Plan/10 GLB8: `?view=globe` opens a globe map on the globe (bookmarkable). The switch writes
  // it back (replace, so Back still leaves the page).
  const globe = searchParams.get('view') === 'globe';
  const onGlobeChange = useCallback(
    (on: boolean) =>
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (on) next.set('view', 'globe');
          else next.delete('view');
          return next;
        },
        { replace: true },
      ),
    [setSearchParams],
  );
  useEffect(() => {
    if (worldId && (previewParam === 'players' || previewParam === 'gm')) setPlayerPreview(worldId, previewParam === 'players');
  }, [worldId, previewParam, setPlayerPreview]);

  const [overview, setOverview] = useState<AtlasOverview | null>(null);
  const [overviewError, setOverviewError] = useState(false);
  const [newOpen, setNewOpen] = useState<null | 'atlas' | 'battlemap'>(null);
  const [wdOpen, setWdOpen] = useState(false); // Phase 8: Wonderdraft import (agent d)
  const [crumbs, setCrumbs] = useState<BreadcrumbItem[]>([]);
  const [loadedView, setLoadedView] = useState<AtlasView | null>(null);

  useEffect(() => {
    if (!worldId) return;
    void loadProjects(worldId);
    let cancelled = false;
    getAtlasOverview(worldId)
      .then((o) => !cancelled && setOverview(o))
      .catch(() => !cancelled && setOverviewError(true));
    return () => {
      cancelled = true;
    };
  }, [worldId, loadProjects]);

  useEffect(() => {
    setCrumbs([]);
    setLoadedView(null);
    if (!projectId) return;
    let cancelled = false;
    getAtlasBreadcrumb(projectId)
      .then((c) => !cancelled && setCrumbs(c))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  // ONE link resolver per page (and per player flag: a player read is redacted server-side).
  const resolver = useMemo(() => createLinkResolver((links) => resolveAtlasLinks(worldId ?? '', links, { player })), [worldId, player]);

  const shownId = projectId ?? overview?.heroId ?? null;
  // First frame: the viewer chunk and the map's data load side by side, not one after the other.
  // Called while rendering on purpose (both are idempotent preloads): a commit can wait for the
  // lazy viewer chunk, and an effect would only fire after it.
  if (shownId) {
    void loadViewer();
    prefetchAtlasView(shownId, player);
  }
  const heroCard = overview?.maps.find((m) => m.id === shownId) ?? null;
  const isTopLevel = projectId ? !!overview?.maps.some((m) => m.id === projectId) : true;

  const makeHero = useCallback(
    async (id: string | null) => {
      if (!worldId) return;
      setOverview(await setAtlasHero(worldId, id));
    },
    [worldId],
  );

  const onNavigate = useCallback((href: string) => navigate(href), [navigate]);

  if (!worldId) return null;
  const isHeroExplicit = !!shownId && overview?.explicitHeroId === shownId;
  const shownName = loadedView?.id === shownId ? loadedView.name : heroCard?.name ?? crumbs[crumbs.length - 1]?.name ?? '';

  const toolbar = shownId ? (
    <>
      <Tooltip title={player ? 'Showing what players see: GM-only pins, groups and layers hidden' : 'Preview the map as your players see it'}>
        <ToggleButton
          value="player"
          size="small"
          selected={player}
          onChange={() => setPlayerPreview(worldId, !player)}
          data-testid="atlas-player-toggle"
          sx={(t) => ({ height: su(32), px: 1.25, gap: 0.75, fontSize: su(12.5), textTransform: 'none', borderRadius: `${su(8)}px`, bgcolor: alpha(t.palette.background.paper, 0.92), backdropFilter: 'blur(6px)', '&.Mui-selected': { bgcolor: t.palette.primary.main, color: t.palette.primary.contrastText, '&:hover': { bgcolor: t.palette.primary.dark } } })}
        >
          <VisibilityIcon sx={{ fontSize: su(16) }} />
          {player ? 'Player view' : 'Preview as players'}
        </ToggleButton>
      </Tooltip>
      {isTopLevel && !player && (
        <Tooltip title={isHeroExplicit ? "This is the world's hero map" : "Set as the world's hero map (shown first on the Atlas page)"}>
          <span>
            <IconButton
              size="small"
              onClick={() => void makeHero(shownId)}
              disabled={isHeroExplicit}
              aria-label="Set as the world's hero map"
              data-testid="atlas-set-hero"
              sx={(t) => ({ width: su(32), height: su(32), borderRadius: `${su(8)}px`, bgcolor: alpha(t.palette.background.paper, 0.92), border: 1, borderColor: 'divider', '&:hover': { bgcolor: t.palette.background.paper }, '&.Mui-disabled': { bgcolor: alpha(t.palette.background.paper, 0.92), color: 'warning.main' } })}
            >
              {isHeroExplicit ? <StarIcon sx={{ fontSize: su(18) }} /> : <StarBorderIcon sx={{ fontSize: su(18) }} />}
            </IconButton>
          </span>
        </Tooltip>
      )}
      {!projectId && (
        <Tooltip title="Open full size">
          <IconButton
            size="small"
            component={RouterLink}
            to={atlasPath(worldId, shownId, globe ? '?view=globe' : '')}
            aria-label="Open full size"
            data-testid="atlas-open-full"
            sx={(t) => ({ width: su(32), height: su(32), borderRadius: `${su(8)}px`, bgcolor: alpha(t.palette.background.paper, 0.92), border: 1, borderColor: 'divider', '&:hover': { bgcolor: t.palette.background.paper } })}
          >
            <OpenInFullIcon sx={{ fontSize: su(16) }} />
          </IconButton>
        </Tooltip>
      )}
      <Button
        size="small"
        variant="contained"
        startIcon={<EditIcon sx={{ fontSize: `${su(16)}px !important` }} />}
        component={RouterLink}
        to={editorPath(worldId, shownId)}
        data-testid="atlas-edit"
        sx={{ height: su(32), borderRadius: `${su(8)}px`, textTransform: 'none', fontSize: su(12.5), boxShadow: 2 }}
      >
        Edit
      </Button>
    </>
  ) : null;

  const viewer = shownId ? (
    <Suspense fallback={<ViewerFallback />}>
      <AtlasViewer
        // One viewer per MAP: the player preview toggle refetches in place (Plan/10 GLB-S3), so
        // the flat / globe camera survives it.
        key={shownId}
        worldId={worldId}
        projectId={shownId}
        player={player}
        resolver={resolver}
        onNavigate={onNavigate}
        toolbar={toolbar}
        editHref={editorPath(worldId, shownId)}
        onLoaded={setLoadedView}
        framed
        globe={globe}
        onGlobeChange={onGlobeChange}
      />
    </Suspense>
  ) : null;

  // ------------------------------------------------------------------ one map, full size
  if (projectId) {
    return (
      <SectionLayout worldId={worldId}>
        <Box sx={{ display: 'flex', flexDirection: 'column', height: `calc(100vh - ${su(140)}px)`, minHeight: su(420) }}>
          <AtlasCrumbs worldId={worldId} worldName={world?.name ?? '…'} crumbs={crumbs} currentName={shownName} />
          <Box sx={{ flex: 1, minHeight: 0 }}>{viewer}</Box>
        </Box>
      </SectionLayout>
    );
  }

  // ------------------------------------------------------------------ the Atlas page
  const others = (overview?.maps ?? []).filter((m) => m.id !== shownId);
  return (
    <SectionLayout worldId={worldId}>
      <AtlasCrumbs worldId={worldId} worldName={world?.name ?? '…'} crumbs={[]} currentName={null} />

      <Box sx={{ display: 'flex', alignItems: 'flex-end', gap: 2, mb: 1.5, flexWrap: 'wrap' }}>
        <Box sx={{ flex: 1, minWidth: su(240) }}>
          <Typography sx={{ fontSize: su(11), letterSpacing: '0.14em', textTransform: 'uppercase', color: 'text.secondary', fontWeight: 700 }}>
            {heroCard ? (overview?.explicitHeroId === heroCard.id ? 'Hero map' : 'Most recently edited') : 'Atlas'}
          </Typography>
          <Typography component="h1" sx={{ fontFamily: ATLAS_DISPLAY_FONT, fontSize: su(32), fontWeight: 700, lineHeight: 1.15 }} data-testid="atlas-hero-name">
            {heroCard ? heroCard.name : `The Atlas of ${world?.name ?? '…'}`}
          </Typography>
        </Box>
        <Button variant="text" startIcon={<FileOpenIcon />} onClick={() => setWdOpen(true)} data-testid="atlas-import-wd" sx={{ textTransform: 'none' }}>
          Import Wonderdraft map
        </Button>
        <Button variant="outlined" startIcon={<AddIcon />} onClick={() => setNewOpen('atlas')} data-testid="atlas-new-map" sx={{ textTransform: 'none' }}>
          New map
        </Button>
      </Box>

      {!overview && !overviewError && <Skeleton variant="rounded" sx={{ height: `min(68vh, ${su(820)}px)`, borderRadius: `${su(14)}px` }} />}
      {overviewError && <Typography color="error">The Atlas could not be loaded.</Typography>}
      {overview && !shownId && <EmptyAtlas onNew={() => setNewOpen('atlas')} />}
      {overview && shownId && (
        <Box sx={{ height: `min(68vh, ${su(820)}px)`, minHeight: su(360) }} data-testid="atlas-hero">
          {viewer}
        </Box>
      )}

      {overview && overview.maps.length > 0 && (
        <Box sx={{ mt: 4 }}>
          <SectionHeading title="Maps of this world" subtitle="Top-level maps. Detail maps open from their outline on the parent map." />
          {others.length === 0 ? (
            <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>
              The hero map is the only top-level map so far.
            </Typography>
          ) : (
            <Box sx={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${su(260)}px, 1fr))`, gap: 2 }} data-testid="atlas-cards">
              {others.map((m) => (
                <AtlasCard key={m.id} map={m} worldId={worldId} isHero={overview.explicitHeroId === m.id} onMakeHero={() => void makeHero(m.id)} />
              ))}
            </Box>
          )}
        </Box>
      )}

      <Box sx={{ mt: 4, mb: 2 }}>
        <SectionHeading
          title="World battlemaps"
          subtitle="Battlemaps that belong to the world rather than to one campaign."
          action={
            <Button size="small" startIcon={<AddIcon />} onClick={() => setNewOpen('battlemap')} data-testid="atlas-new-battlemap" sx={{ textTransform: 'none' }}>
              New battlemap
            </Button>
          }
        />
        <MapProjectList worldId={worldId} mode="battlemap" worldLevelOnly emptyText="None yet. “New battlemap” makes one outside any campaign." />
      </Box>

      <WonderdraftImportDialog open={wdOpen} onClose={() => setWdOpen(false)} worldId={worldId} onOpenProject={(id) => navigate(editorPath(worldId, id))} />
      <NewMapDialog key={newOpen ?? 'closed'} open={!!newOpen} onClose={() => setNewOpen(null)} worldId={worldId} defaultMode={newOpen ?? 'atlas'} />
    </SectionLayout>
  );
}

function ViewerFallback() {
  return (
    <Box sx={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: `${su(14)}px`, bgcolor: 'action.hover' }}>
      <CircularProgress size={su(28)} />
    </Box>
  );
}

function AtlasCrumbs({ worldId, worldName, crumbs, currentName }: { worldId: string; worldName: string; crumbs: BreadcrumbItem[]; currentName: string | null }) {
  // world -> Atlas -> region -> city: every map above the current one links to itself in the viewer.
  const items: Array<{ label: string; to?: string; testId?: string }> = [{ label: worldName, to: worldPath(worldId, '/home') }, { label: 'Atlas', to: currentName !== null ? atlasPath(worldId) : undefined }];
  const chain = crumbs.length ? crumbs : currentName ? [{ id: '', name: currentName, slug: null }] : [];
  chain.forEach((c, i) => items.push({ label: c.name, to: i < chain.length - 1 && c.id ? atlasPath(worldId, c.id) : undefined, testId: `atlas-crumb-${i}` }));
  return (
    <Box component="nav" aria-label="breadcrumb" data-testid="atlas-breadcrumb" sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.25, mb: 1.5, minHeight: su(24) }}>
      {items.map((it, i) => (
        <Box key={`${i}:${it.label}`} sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
          {i > 0 && <NavigateNextIcon sx={{ fontSize: su(16), color: 'text.disabled' }} />}
          {it.to ? (
            <Link component={RouterLink} to={it.to} underline="hover" color="text.secondary" data-testid={it.testId} sx={{ fontSize: su(13.5) }}>
              {it.label}
            </Link>
          ) : (
            <Typography data-testid={it.testId} sx={{ fontSize: su(13.5), fontWeight: 700, fontFamily: i >= 2 ? ATLAS_DISPLAY_FONT : undefined }}>
              {it.label}
            </Typography>
          )}
        </Box>
      ))}
    </Box>
  );
}

function SectionHeading({ title, subtitle, action }: { title: string; subtitle?: string; action?: React.ReactNode }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'flex-end', gap: 2, mb: 1.5, borderBottom: 1, borderColor: 'divider', pb: 0.75 }}>
      <Box sx={{ flex: 1 }}>
        <Typography component="h2" sx={{ fontFamily: ATLAS_DISPLAY_FONT, fontSize: su(20), fontWeight: 700 }}>
          {title}
        </Typography>
        {subtitle && (
          <Typography variant="body2" color="text.secondary" sx={{ fontSize: su(12.5) }}>
            {subtitle}
          </Typography>
        )}
      </Box>
      {action}
    </Box>
  );
}

function AtlasCard({ map, worldId, isHero, onMakeHero }: { map: AtlasProjectCard; worldId: string; isHero: boolean; onMakeHero: () => void }) {
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const img = map.renderedAssetId ?? map.thumbnailAssetId;
  return (
    <Paper
      variant="outlined"
      data-testid={`atlas-card-${map.id}`}
      sx={(t) => ({
        position: 'relative',
        overflow: 'hidden',
        borderRadius: `${su(12)}px`,
        transition: 'transform 160ms ease, box-shadow 160ms ease, border-color 160ms ease',
        '&:hover': { transform: 'translateY(-2px)', boxShadow: `0 ${su(10)}px ${su(24)}px ${alpha('#000', t.palette.mode === 'dark' ? 0.5 : 0.15)}`, borderColor: alpha(t.palette.primary.main, 0.5) },
        '&:hover .atlas-card-img': { transform: 'scale(1.04)' },
      })}
    >
      <ButtonBase component={RouterLink} to={atlasPath(worldId, map.id)} sx={{ display: 'block', width: '100%', textAlign: 'left' }} aria-label={`Open ${map.name}`}>
        <Box sx={(t) => ({ position: 'relative', aspectRatio: '16 / 10', overflow: 'hidden', bgcolor: t.palette.mode === 'dark' ? '#221c14' : '#e6dcc6' })}>
          {img ? (
            <Box className="atlas-card-img" component="img" src={assetThumbUrl(img, 480)} alt="" loading="lazy" sx={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', transition: 'transform 400ms ease' }} />
          ) : (
            <Box sx={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 0.5, color: 'text.secondary' }}>
              <MapIcon sx={{ fontSize: su(40), opacity: 0.45 }} />
              <Typography sx={{ fontSize: su(11.5) }}>Not published yet</Typography>
            </Box>
          )}
          <Box sx={{ position: 'absolute', inset: 0, background: 'linear-gradient(180deg, rgba(0,0,0,0) 50%, rgba(0,0,0,0.55) 100%)', pointerEvents: 'none' }} />
          <Box sx={{ position: 'absolute', left: su(12), right: su(44), bottom: su(10), color: '#fff' }}>
            <Typography sx={{ fontFamily: ATLAS_DISPLAY_FONT, fontSize: su(18), fontWeight: 700, textShadow: '0 1px 3px rgba(0,0,0,0.6)' }} noWrap>
              {map.name}
            </Typography>
          </Box>
          {isHero && <Chip size="small" icon={<StarIcon />} label="Hero" color="warning" sx={{ position: 'absolute', top: su(8), left: su(8), height: su(22), fontSize: su(11) }} />}
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1.5, py: 1 }}>
          <Typography sx={{ fontSize: su(12), color: 'text.secondary', flex: 1 }} noWrap>
            Edited {formatRelativeTime(Date.parse(map.updatedAt))} · {map.width}×{map.height}
          </Typography>
          {map.childCount > 0 && (
            <Tooltip title={`${map.childCount} detail map${map.childCount === 1 ? '' : 's'}`}>
              <Chip size="small" variant="outlined" icon={<LayersIcon />} label={map.childCount} data-testid="atlas-card-children" sx={{ height: su(22), fontSize: su(11) }} />
            </Tooltip>
          )}
        </Box>
      </ButtonBase>
      <IconButton
        size="small"
        aria-label={`More for ${map.name}`}
        onClick={(e) => setMenu(e.currentTarget)}
        data-testid={`atlas-card-menu-${map.id}`}
        sx={(t) => ({ position: 'absolute', top: su(8), right: su(8), width: su(30), height: su(30), bgcolor: alpha(t.palette.background.paper, 0.9), '&:hover': { bgcolor: t.palette.background.paper } })}
      >
        <MoreVertIcon sx={{ fontSize: su(18) }} />
      </IconButton>
      <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)}>
        <MenuItem
          onClick={() => {
            setMenu(null);
            onMakeHero();
          }}
          disabled={isHero}
          data-testid="atlas-card-make-hero"
        >
          <ListItemIcon>
            <StarBorderIcon fontSize="small" />
          </ListItemIcon>
          Set as world's hero map
        </MenuItem>
        <MenuItem component={RouterLink} to={atlasPath(worldId, map.id)} onClick={() => setMenu(null)}>
          <ListItemIcon>
            <OpenInFullIcon fontSize="small" />
          </ListItemIcon>
          Open in the Atlas
        </MenuItem>
        <MenuItem component={RouterLink} to={editorPath(worldId, map.id)} onClick={() => setMenu(null)}>
          <ListItemIcon>
            <EditIcon fontSize="small" />
          </ListItemIcon>
          Edit
        </MenuItem>
      </Menu>
    </Paper>
  );
}

function EmptyAtlas({ onNew }: { onNew: () => void }) {
  return (
    <Paper
      variant="outlined"
      data-testid="atlas-empty"
      sx={(t) => ({
        borderRadius: `${su(14)}px`,
        p: { xs: 3, md: 6 },
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        textAlign: 'center',
        gap: 1.5,
        borderStyle: 'dashed',
        backgroundImage: t.palette.mode === 'dark' ? 'radial-gradient(ellipse at center, #2a2219 0%, transparent 70%)' : 'radial-gradient(ellipse at center, #f6efe0 0%, transparent 70%)',
      })}
    >
      <ExploreOutlinedIcon sx={{ fontSize: su(64), color: 'text.secondary', opacity: 0.6 }} />
      <Typography sx={{ fontFamily: ATLAS_DISPLAY_FONT, fontSize: su(24), fontWeight: 700 }}>This world has no map yet</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ maxWidth: su(520) }}>
        Draw the world, a region or a city in the map editor. Once you publish it, it shows here with pins linked to your articles, NPCs, factions and quests, and detail maps you can click into.
      </Typography>
      <Button variant="contained" startIcon={<AddIcon />} onClick={onNew} sx={{ mt: 1, textTransform: 'none' }} data-testid="atlas-empty-new">
        Start a world map
      </Button>
    </Paper>
  );
}
