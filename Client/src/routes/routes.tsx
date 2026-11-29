import { lazy, Suspense, useLayoutEffect } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { LegacyCampaignRedirect } from '../components/shell/LegacyRedirect';
import { PageErrorBoundary } from '../components/shell/PageErrorBoundary';
import { useNavMemoryStore } from '../store/useNavMemoryStore';
import { RouteFallback } from './RouteFallback';
import { RouteIdsGate } from './RouteIdsGate';
import { useRouteIds } from './useRouteIds';
import { campaignPath, worldPath } from './paths';

/** Every page is a dynamic import, so a route only downloads what it needs.
 *
 * The client used to ship as one 2.27 MB chunk: opening Play pulled the Konva map canvas, the
 * TipTap editors and the whole compendium UI down with it, and every one of those is only
 * reachable from a route (checklist I-U3). Each page here is its own chunk, and the libraries
 * that only one page uses land in that page's chunk - so a session-time page loads a fraction
 * of what it used to.
 *
 * They export named components rather than defaults, hence the `.then` mapping; keeping the
 * named exports means nothing outside this file changes. */
const DashboardPage = lazy(() => import('../pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const WorldHomePage = lazy(() => import('../pages/world/WorldHomePage').then((m) => ({ default: m.WorldHomePage })));
const WorldManagerPage = lazy(() => import('../pages/world/WorldManagerPage').then((m) => ({ default: m.WorldManagerPage })));
const ArticleDetailPage = lazy(() => import('../pages/world/ArticleDetailPage').then((m) => ({ default: m.ArticleDetailPage })));
const AtlasPage = lazy(() => import('../pages/world/AtlasPage').then((m) => ({ default: m.AtlasPage })));
const TimelinePage = lazy(() => import('../pages/world/TimelinePage').then((m) => ({ default: m.TimelinePage })));
const CompendiumPage = lazy(() => import('../pages/world/CompendiumPage').then((m) => ({ default: m.CompendiumPage })));
const ToolsPage = lazy(() => import('../pages/world/ToolsPage').then((m) => ({ default: m.ToolsPage })));
const WorldSettingsPage = lazy(() => import('../pages/world/WorldSettingsPage').then((m) => ({ default: m.WorldSettingsPage })));
const PlayPage = lazy(() => import('../pages/campaign/PlayPage').then((m) => ({ default: m.PlayPage })));
const NotesPage = lazy(() => import('../pages/campaign/NotesPage').then((m) => ({ default: m.NotesPage })));
const NoteDetailPage = lazy(() => import('../pages/campaign/NoteDetailPage').then((m) => ({ default: m.NoteDetailPage })));
const ChatDetailPage = lazy(() => import('../pages/campaign/ChatDetailPage').then((m) => ({ default: m.ChatDetailPage })));
const EncountersPage = lazy(() => import('../pages/campaign/EncountersPage').then((m) => ({ default: m.EncountersPage })));
const TablesPage = lazy(() => import('../pages/campaign/TablesPage').then((m) => ({ default: m.TablesPage })));
const MapsPage = lazy(() => import('../pages/campaign/MapsPage').then((m) => ({ default: m.MapsPage })));
const CampaignSettingsPage = lazy(() => import('../pages/campaign/CampaignSettingsPage').then((m) => ({ default: m.CampaignSettingsPage })));
const MapPage = lazy(() => import('../pages/MapPage').then((m) => ({ default: m.MapPage })));
const PlayerViewPage = lazy(() => import('../pages/PlayerViewPage').then((m) => ({ default: m.PlayerViewPage })));
const EditorPage = lazy(() => import('../pages/EditorPage').then((m) => ({ default: m.EditorPage })));
/** Phase 0 engine spike (checklist ED0): dev builds, or a build made with VITE_EDITOR_SPIKE=1
 * (the e2e perf harness measures it on the production build). Both are compile-time constants,
 * so an ordinary `npm run build` drops the route and its chunk entirely. */
const EDITOR_SPIKE_ENABLED = import.meta.env.DEV || import.meta.env.VITE_EDITOR_SPIKE === '1';
const EditorSpikePage = EDITOR_SPIKE_ENABLED
  ? lazy(() => import('../pages/EditorSpikePage').then((m) => ({ default: m.EditorSpikePage })))
  : null;

export function AppRoutes() {
  const { pathname } = useLocation();
  // The outermost net (R3): a page that throws before its SectionLayout renders, or a lazy
  // chunk that fails to download after a redeploy, lands here instead of on a blank #root.
  // SectionLayout has its own boundary around page content, which keeps the shell alive for
  // everything else. Keyed on the pathname so leaving the broken page clears it.
  return (
    <PageErrorBoundary variant="app" resetKey={pathname}>
    <Suspense fallback={<RouteFallback />}>
      <Routes>
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        {EditorSpikePage && <Route path="/editor-spike" element={<EditorSpikePage />} />}

        {/* Every /w/... URL spells its entities as slugs (/w/eboron/c/the-last-war/maps/
            abandoned-church) - or, for links from before R8, as UUIDs. RouteIdsGate resolves
            either to ids for useRouteIds() and rewrites a UUID URL to its slug form. */}
        <Route element={<RouteIdsGate />}>
        <Route path="/w/:worldId" element={<WorldHomeRedirect />} />
        <Route path="/w/:worldId/home" element={<WorldHomePage />} />
        <Route path="/w/:worldId/manager" element={<WorldManagerPage />} />
        <Route path="/w/:worldId/manager/entry/new" element={<ArticleDetailPage />} />
        <Route path="/w/:worldId/manager/entry/:entryId" element={<ArticleDetailPage />} />
        <Route path="/w/:worldId/atlas" element={<AtlasPage />} />
        <Route path="/w/:worldId/atlas/:projectId" element={<AtlasPage />} />
        <Route path="/w/:worldId/timeline" element={<TimelinePage />} />
        <Route path="/w/:worldId/compendium" element={<CompendiumPage />} />
        <Route path="/w/:worldId/tools" element={<ToolsPage />} />
        <Route path="/w/:worldId/settings" element={<WorldSettingsPage />} />
        {/* Map editor (ED1): shell-less, world-scoped project, slugged per world. */}
        <Route path="/w/:worldId/editor/:projectId" element={<EditorPage />} />

        {/* Campaign Home was retired as a hub page (Plots/Quests/Encounters/Maps/Party moved to
            World Home's Resume card + the icon rail's campaign group) - both the bare campaign
            URL and its old /home path now redirect straight to World Home so old links/
            bookmarks don't 404. */}
        <Route path="/w/:worldId/c/:campaignId" element={<CampaignHomeRedirect />} />
        <Route path="/w/:worldId/c/:campaignId/home" element={<CampaignHomeRedirect />} />
        <Route path="/w/:worldId/c/:campaignId/play" element={<PlayPage />} />
        <Route path="/w/:worldId/c/:campaignId/notes" element={<NotesPage />} />
        <Route path="/w/:worldId/c/:campaignId/notes/new" element={<NoteDetailPage />} />
        <Route path="/w/:worldId/c/:campaignId/notes/:noteId" element={<NoteDetailPage />} />
        {/* One DM-notes thread as a document page - where "view"/"edit" on a chat now lands,
            instead of the Play page (see ChatDetailPage). */}
        <Route path="/w/:worldId/c/:campaignId/chats/:chatId" element={<ChatDetailPage />} />
        {/* Two destinations, two jobs (checklist R4): /tables is "roll me something" and
            /encounters is "the one I built". Each still forwards the other's old ?view= link
            shape, so nothing bookmarked before the split breaks. */}
        <Route path="/w/:worldId/c/:campaignId/tables" element={<TablesPage />} />
        <Route path="/w/:worldId/c/:campaignId/encounters" element={<EncountersPage />} />
        <Route path="/w/:worldId/c/:campaignId/maps" element={<MapsPage />} />
        <Route path="/w/:worldId/c/:campaignId/maps/:mapId" element={<MapPage />} />
        {/* The table's second screen (FOG5) - no shell, read-only, follows the map live. */}
        <Route path="/w/:worldId/c/:campaignId/maps/:mapId/player" element={<PlayerViewPage />} />
        <Route path="/w/:worldId/c/:campaignId/settings" element={<CampaignSettingsPage />} />

        {/* Old rail destinations, relocated - redirect so bookmarks/palette history don't 404.
            Plots and Quests now live as toggles inside Notes; Party's Characters moved into
            World Manager's People group and Bastions into its Places group. */}
        <Route path="/w/:worldId/c/:campaignId/plots" element={<NotesTabRedirect tab="plots" />} />
        <Route path="/w/:worldId/c/:campaignId/quests" element={<NotesTabRedirect tab="quests" />} />
        <Route path="/w/:worldId/c/:campaignId/party" element={<PartyRedirect />} />
        </Route>

        {/* Legacy campaign-first URLs redirect into the new World -> Campaign shell */}
        <Route path="/campaigns" element={<Navigate to="/dashboard" replace />} />
        <Route path="/campaigns/:campaignId" element={<LegacyCampaignRedirect suffix={() => '/home'} />} />
        <Route path="/campaigns/:campaignId/dm" element={<LegacyCampaignRedirect suffix={() => '/home'} />} />
        <Route
          path="/campaigns/:campaignId/dm/map/:mapId"
          element={<LegacyCampaignRedirect suffix={(mapId) => `/maps/${mapId}`} />}
        />

        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Routes>
    </Suspense>
    </PageErrorBoundary>
  );
}

function WorldHomeRedirect() {
  const { worldId } = useRouteIds();
  return <Navigate to={worldPath(worldId ?? '', '/home')} replace />;
}

/** A campaign card, the campaign switcher and old links all land here. Campaign Home is
 * gone, so this goes to World Home - but it first makes the campaign the world's active one,
 * which is the point of clicking a campaign (Play, the Run menu and the palette's campaign
 * commands key off it). A layout effect, so it lands before Navigate's own effect. */
function CampaignHomeRedirect() {
  const { worldId, campaignId } = useRouteIds();
  const setActiveCampaign = useNavMemoryStore((s) => s.setActiveCampaign);
  useLayoutEffect(() => {
    if (worldId && campaignId) setActiveCampaign(worldId, campaignId);
  }, [worldId, campaignId, setActiveCampaign]);
  return <Navigate to={worldPath(worldId ?? '', '/home')} replace />;
}

function NotesTabRedirect({ tab }: { tab: 'plots' | 'quests' }) {
  const { worldId, campaignId } = useRouteIds();
  return <Navigate to={campaignPath(worldId ?? '', campaignId ?? '', `/notes?tab=${tab}`)} replace />;
}

function PartyRedirect() {
  const { worldId } = useRouteIds();
  return <Navigate to={worldPath(worldId ?? '', '/manager?folder=places-bastions')} replace />;
}
