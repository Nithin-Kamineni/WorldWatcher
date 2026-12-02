import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Paper from '@mui/material/Paper';
import Skeleton from '@mui/material/Skeleton';
import Snackbar from '@mui/material/Snackbar';
import Typography from '@mui/material/Typography';
import AddIcon from '@mui/icons-material/Add';
import ExploreOutlinedIcon from '@mui/icons-material/ExploreOutlined';
import FileOpenIcon from '@mui/icons-material/FileOpenOutlined';
import { useRouteIds } from '../../routes/useRouteIds';
import { SectionLayout } from '../../components/shell/SectionLayout';
import { MapProjectList } from '../../components/editor/MapProjectList';
import { NewMapDialog } from '../../components/editor/NewMapDialog';
import { WonderdraftImportDialog } from '../../components/atlas/WonderdraftImportDialog';
import { AtlasEditMenu, AtlasEyeToggle, AtlasHeroHeader, AtlasPresentButton, PresentHint } from '../../components/atlas/AtlasHeroChrome';
import { AtlasMapCards } from '../../components/atlas/AtlasMapCards';
import { useWorldStore, getWorldById } from '../../store/useWorldStore';
import { useMapProjectStore } from '../../store/useMapProjectStore';
import { useAtlasViewerStore } from '../../store/useAtlasViewerStore';
import { atlasPath, editorPath } from '../../routes/paths';
import { getAtlasBreadcrumb, getAtlasOverview, resolveAtlasLinks, setAtlasHero } from '../../api/resources/atlas';
import { createLinkResolver } from '../../editor/core/atlas/links';
import type { AtlasOverview, AtlasView, BreadcrumbItem } from '../../types/atlas';
import { su } from '../../theme/uiScale';
import { TOP_BAR_HEIGHT } from '../../theme/layout';
import { DISPLAY_FONT } from '../../theme/editorTokens';
import { prefetchAtlasView } from '../../components/atlas/atlasPrefetch';

/** The light viewer is its own chunk (Pixi + the play map's pyramid streamer); the editor bundle
 * is never loaded from here. */
const loadViewer = () => import('../../components/atlas/AtlasViewer');
const AtlasViewer = lazy(loadViewer);

/** How much of the first card row peeks under the hero (W25: "there is more below"). */
const CARDS_PEEK = su(190);

/** The world's Atlas (ED8, Plan/03 §9; calm layout Plan/11 UI7, W25-W27): the hero map full-bleed
 * in the light viewer with its header and toolbar overlaid on it, the world's top-level maps as
 * cards below (the "New map" tile last), world-level battlemaps under those.
 * `/w/:w/atlas/:projectId` shows one map (a detail map included) filling the page, with its
 * world -> region -> city breadcrumb in the header's eyebrow. Present (D14) puts the viewer into
 * browser fullscreen with only the zoom and the map key. */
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
  // Plan 12 S9: `?at=x,y` - a search hit on this map, from another map's search.
  const atParam = searchParams.get('at');
  const initialAt = useMemo(() => {
    const m = atParam ? /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(atParam) : null;
    return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
  }, [atParam]);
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
  const [toast, setToast] = useState<string | null>(null);

  const reloadOverview = useCallback(() => {
    if (!worldId) return;
    getAtlasOverview(worldId)
      .then(setOverview)
      .catch(() => setOverviewError(true));
  }, [worldId]);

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

  // ---- Present (D14): the hero element goes browser-fullscreen; Esc (the browser's) leaves.
  const heroRef = useRef<HTMLDivElement | null>(null);
  const [presenting, setPresenting] = useState(false);
  useEffect(() => {
    const onChange = () => setPresenting(!!heroRef.current && document.fullscreenElement === heroRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  const present = useCallback(() => {
    const el = heroRef.current;
    if (!el?.requestFullscreen) return;
    el.requestFullscreen()
      .then(() => el.querySelector<HTMLElement>('[data-testid="atlas-viewer"]')?.focus())
      .catch(() => setToast('Fullscreen is not available here - try F11'));
  }, []);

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
  const worldName = world?.name ?? '…';
  const isHeroExplicit = !!shownId && overview?.explicitHeroId === shownId;
  const shownView = loadedView?.id === shownId ? loadedView : null;
  const shownName = shownView?.name ?? heroCard?.name ?? crumbs[crumbs.length - 1]?.name ?? '';
  // "Publish now" only when the picture is behind the map, or there is no picture at all. A render
  // with no publish record (an export from before publish state existed) is not called stale -
  // the same rule as the viewer's "Edited since last publish" chip.
  const hasRender = !!shownView && !!(shownView.renderedAssetId || shownView.playerAssetId || heroCard?.renderedAssetId);
  const neverPublished = !!shownView && !hasRender;
  const stale = neverPublished || (!!shownView && shownView.publishedRevision !== null && shownView.editedSincePublish);

  const header = shownId ? (
    <AtlasHeroHeader
      worldName={worldName}
      atlasHref={projectId ? atlasPath(worldId) : null}
      ancestors={projectId ? crumbs.slice(0, -1) : []}
      ancestorHref={(id) => atlasPath(worldId, id)}
      name={shownName}
      note={!projectId && heroCard ? (isHeroExplicit ? 'Hero map' : 'Most recently edited') : null}
    />
  ) : null;

  const toolbar = shownId ? (
    <>
      <AtlasEyeToggle player={player} onChange={(on) => setPlayerPreview(worldId, on)} />
      <AtlasPresentButton onPresent={present} />
      <AtlasEditMenu
        editorHref={editorPath(worldId, shownId)}
        fullSizeHref={projectId ? null : atlasPath(worldId, shownId, globe ? '?view=globe' : '')}
        hero={isTopLevel ? { isHero: isHeroExplicit } : null}
        onMakeHero={() => void makeHero(shownId)}
        publish={stale ? { href: editorPath(worldId, shownId), neverPublished } : null}
      />
    </>
  ) : null;

  const hero = shownId ? (
    <Box
      ref={heroRef}
      data-testid="atlas-hero"
      data-presenting={presenting ? 'true' : undefined}
      sx={(t) => ({
        position: 'relative',
        flexShrink: 0,
        bgcolor: t.palette.atlas.desk,
        borderBottom: `1px solid ${t.palette.editor.chromeBorder}`,
        ...(projectId ? { flex: 1, minHeight: su(420) } : { height: `calc(100vh - ${TOP_BAR_HEIGHT}px - ${CARDS_PEEK}px)`, minHeight: su(380) }),
        '&:fullscreen': { height: '100vh', borderBottom: 0 },
      })}
    >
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
          header={header}
          toolbar={toolbar}
          presenting={presenting}
          editHref={editorPath(worldId, shownId)}
          onLoaded={setLoadedView}
          framed={false}
          globe={globe}
          onGlobeChange={onGlobeChange}
          initialAt={initialAt}
        />
      </Suspense>
      {presenting && <PresentHint />}
    </Box>
  ) : null;

  const snackbar = <Snackbar open={!!toast} autoHideDuration={3500} onClose={() => setToast(null)} message={toast ?? ''} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }} data-testid="atlas-toast" />;

  // ------------------------------------------------------------------ one map, full size
  if (projectId) {
    return (
      <SectionLayout worldId={worldId} disableContentPadding>
        {hero}
        {snackbar}
      </SectionLayout>
    );
  }

  // ------------------------------------------------------------------ the Atlas page
  const maps = overview?.maps ?? [];
  return (
    <SectionLayout worldId={worldId} disableContentPadding>
      <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto' }} data-testid="atlas-page">
        {!overview && !overviewError && <Skeleton variant="rectangular" sx={{ height: `calc(100vh - ${TOP_BAR_HEIGHT}px - ${CARDS_PEEK}px)`, minHeight: su(380) }} />}
        {hero}

        <Box sx={{ px: 3, pt: shownId ? 2.5 : 4, pb: 2, maxWidth: su(2800), mx: 'auto' }}>
          {overviewError && <Typography color="error">The Atlas could not be loaded.</Typography>}
          {overview && !shownId && (
            <>
              <Typography sx={{ fontSize: su(11), letterSpacing: '0.14em', textTransform: 'uppercase', color: 'text.secondary', fontWeight: 700 }}>Atlas of {worldName}</Typography>
              <Typography component="h1" sx={{ fontFamily: DISPLAY_FONT, fontSize: su(32), fontWeight: 700, lineHeight: 1.15, mb: 2 }} data-testid="atlas-hero-name">
                The Atlas of {worldName}
              </Typography>
              <EmptyAtlas onNew={() => setNewOpen('atlas')} onImport={() => setWdOpen(true)} />
            </>
          )}

          {overview && maps.length > 0 && (
            <Box sx={{ mb: 4 }}>
              <SectionHeading
                title="Maps of this world"
                subtitle="Top-level maps. Detail maps open from their outline on the parent map."
                action={
                  <Button size="small" startIcon={<FileOpenIcon />} onClick={() => setWdOpen(true)} data-testid="atlas-import-wd" sx={{ textTransform: 'none' }}>
                    Import Wonderdraft map
                  </Button>
                }
              />
              <AtlasMapCards
                worldId={worldId}
                maps={maps}
                explicitHeroId={overview.explicitHeroId}
                shownId={shownId}
                onMakeHero={(id) => void makeHero(id)}
                onNew={() => setNewOpen('atlas')}
                onChanged={reloadOverview}
                notify={setToast}
              />
            </Box>
          )}

          <Box sx={{ mb: 2 }}>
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
        </Box>
      </Box>

      <WonderdraftImportDialog open={wdOpen} onClose={() => setWdOpen(false)} worldId={worldId} onOpenProject={(id) => navigate(editorPath(worldId, id))} />
      <NewMapDialog key={newOpen ?? 'closed'} open={!!newOpen} onClose={() => setNewOpen(null)} worldId={worldId} defaultMode={newOpen ?? 'atlas'} />
      {snackbar}
    </SectionLayout>
  );
}

function ViewerFallback() {
  return (
    <Box sx={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <CircularProgress size={su(28)} />
    </Box>
  );
}

function SectionHeading({ title, subtitle, action }: { title: string; subtitle?: string; action?: React.ReactNode }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'flex-end', gap: 2, mb: 1.5, borderBottom: 1, borderColor: 'divider', pb: 0.75 }}>
      <Box sx={{ flex: 1 }}>
        <Typography component="h2" sx={{ fontFamily: DISPLAY_FONT, fontSize: su(20), fontWeight: 700 }}>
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

function EmptyAtlas({ onNew, onImport }: { onNew: () => void; onImport: () => void }) {
  return (
    <Paper
      variant="outlined"
      data-testid="atlas-empty"
      sx={(t) => ({
        borderRadius: `${su(14)}px`,
        p: { xs: 3, md: 6 },
        mb: 4,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        textAlign: 'center',
        gap: 1.5,
        borderStyle: 'dashed',
        backgroundImage: `radial-gradient(ellipse at center, ${t.palette.atlas.parchment} 0%, transparent 70%)`,
      })}
    >
      <ExploreOutlinedIcon sx={{ fontSize: su(64), color: 'text.secondary', opacity: 0.6 }} />
      <Typography sx={{ fontFamily: DISPLAY_FONT, fontSize: su(24), fontWeight: 700 }}>This world has no map yet</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ maxWidth: su(520) }}>
        Draw the world, a region or a city in the map editor. Once you publish it, it shows here with pins linked to your articles, NPCs, factions and quests, and detail maps you can click into.
      </Typography>
      <Box sx={{ display: 'flex', gap: 1, mt: 1, flexWrap: 'wrap', justifyContent: 'center' }}>
        <Button variant="contained" startIcon={<AddIcon />} onClick={onNew} sx={{ textTransform: 'none' }} data-testid="atlas-new-map">
          Start a world map
        </Button>
        <Button variant="text" startIcon={<FileOpenIcon />} onClick={onImport} sx={{ textTransform: 'none' }} data-testid="atlas-import-wd">
          Import Wonderdraft map
        </Button>
      </Box>
    </Paper>
  );
}
