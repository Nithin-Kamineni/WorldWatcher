import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import LinearProgress from '@mui/material/LinearProgress';
import Snackbar from '@mui/material/Snackbar';
import Typography from '@mui/material/Typography';
import { ApiError } from '../api/client';
import { createProjectCopy, getMapProject, projectApi } from '../api/resources/mapProjects';
import { apiMapProjectToSummary } from '../api/adapters';
import { EditorCanvas, type EditorCanvasHandle } from '../components/editor/EditorCanvas';
import { EditorContext } from '../components/editor/EditorContext';
import { ConflictDialog, RecoverDialog } from '../components/editor/EditorDialogs';
import { ExportOptionsDialog, type ExportTab } from '../components/editor/ExportOptionsDialog';
import { LandmassWizardDialog } from '../components/editor/LandmassWizardDialog';
import { ObjectContextMenu } from '../components/editor/ObjectContextMenu';
import { PathContextMenu } from '../components/editor/PathContextMenu';
import { ShapeContextMenu } from '../components/editor/ShapeContextMenu';
import { LightContextMenu } from '../components/editor/LightContextMenu';
import { TerritoryContextMenu } from '../components/editor/TerritoryContextMenu';
import { OverlayContextMenu } from '../components/editor/OverlayContextMenu';
import { LabelContextMenu } from '../components/editor/LabelContextMenu';
import { WallContextMenu } from '../components/editor/WallContextMenu';
import { LabelTextEditor } from '../components/editor/LabelTextEditor';
import { TraceMiniBar } from '../components/editor/TraceMiniBar';
import { EditorAtlasHost } from '../components/editor/EditorAtlasHost';
import { EditorDetailHost } from '../components/editor/EditorDetailMaps';
import { ParentSyncHost } from '../components/editor/ParentSyncDialog';
import { WonderdraftReportDialog } from '../components/atlas/WonderdraftImportDialog';
import { setNameSource } from '../editor/core/labels/names';
import { createApiNameSource } from '../editor/names/apiNameSource';
import { EditorInspector } from '../components/editor/EditorInspector';
import { MeasureReadout } from '../components/editor/MeasureReadout';
import { EditorStatusBar } from '../components/editor/EditorStatusBar';
import { EditorToolRail } from '../components/editor/EditorToolRail';
import { EditorTopBar } from '../components/editor/EditorTopBar';
import { LeavePublishOverlay, PublishControls, PublishProgressCard } from '../components/editor/EditorPublish';
import { BattlemapSendControls } from '../components/editor/EditorBattlemapSend';
import { usePublisher } from '../components/editor/usePublisher';
import { HardwareConsentDialog } from '../components/editor/HardwareConsentDialog';
import { Editor } from '../editor/core/Editor';
import { createJournalStore, createSpillStore } from '../editor/core/io/opfs';
import { registerBuiltinTools } from '../editor/core/tools/builtinTools';
import { ApiAssetCatalog, docAssetIds } from '../editor/core/assets/catalog';
import { generatedPropAssets } from '../editor/core/assets/generatedProps';
import { editorAssetsApi } from '../api/resources/editorAssets';
import { AssetBrowser } from '../components/editor/AssetBrowser';
import { useEditorAssetUsageStore } from '../store/useEditorAssetUsageStore';
import { createWorkerRegionOps } from '../editor/workers/workerRegionOps';
import '../editor/io/outputService'; // Phase 9: installs the print / theme / stamp / brush service
import { createWorkerCodec } from '../editor/workers/workerCodec';
import type { GovernorStep } from '../engine/MemoryGovernor';
import { campaignPath, editorPath, worldPath } from '../routes/paths';
import { useRouteIds } from '../routes/useRouteIds';
import { publishActiveEditor } from '../automation/activeEditor';
import { landLayerId } from '../editor/core/procgen/applyLandmass';
import { useEditorUiStore, useEffectiveHardware } from '../store/useEditorUiStore';
import { useMapProjectStore } from '../store/useMapProjectStore';
import { keyFromEvent } from '../editor/core/keymap/keys';
import { editorKeyBlocked, editorKeyIndex, inOpenModal } from '../components/editor/editorKeymap';
import { runEditorAction, type EditorActionContext } from '../components/editor/editorActions';
import { EditorUxHost, EmptyCanvasHint } from '../components/editor/EditorUxHost';
import { useEditorReloadKey } from '../editor/io/editorReload';
import { EditorMinimap } from '../components/editor/EditorMinimap';
import { EditorCanvasChrome } from '../components/editor/EditorCanvasChrome';
import { OutputMenuButton } from '../components/editor/EditorOutputMenu';
import { AtlasBookDialog, HandoutDialog } from '../components/editor/OutputDialogs';
import { useWorldStore } from '../store/useWorldStore';
import { PlayersPreviewFrame } from '../components/editor/PlayersPreviewFrame';
import { ChatPreviewBar } from '../components/editor/ChatPreviewBar';
import { ClimateProbeHost, MapViewSwitch } from '../components/editor/MapViewChrome';
import { CanvasSizeHost } from '../components/editor/CanvasSizeDialog';
import { editorOnlyHost, runPendingRecipe, setDocOpsUrlUpdater } from '../editor/io/docOps';
import { useEditorCanvasKey, useLeaveBlocker } from '../components/editor/editorPageHooks';
import { usePartyTrailReveal } from '../components/editor/usePartyTrailReveal';
import { LazyChatDock } from '../components/editor/chat/LazyChatDock';
import { EDITOR_CHAT_WIDTH } from '../theme/layout';
import { WorldgenProgressCard } from '../components/editor/WorldgenProgressCard';
// Plan 12 S2: side effect - installs the worker pool as the world engine's runner (else it runs on
// the main thread).
import '../editor/workers/worldgenPool';
// Plan 12 S6: side effects - the people stage's worker runner, and the API faction sink generated
// kingdoms create their factions through.
import '../editor/workers/peopleRunner';
import '../editor/io/peopleFactions';
// Plan 12 S7: lairs link their compendium creature (by exact stat block name) through this sink.
import '../editor/io/peopleCreatures';
import '../editor/io/handoutService'; // Plan 12 S11: handout.render / book.make

type Toast = { message: string; severity: 'info' | 'warning' | 'error' | 'success'; key: number };

/** /w/:world/editor/:project - the map editor (Plan/06 §1). React renders the chrome; the canvas,
 * camera, input and everything per-frame run in the editor core and scene (charter S1). */
export function EditorPage() {
  const { worldId, projectId } = useRouteIds();
  const hw = useEffectiveHardware();
  const consented = hw.consent !== null;
  const [editor, setEditor] = useState<Editor | null>(null);
  const [meta, setMeta] = useState<{ campaignId: string | null; mode: 'atlas' | 'battlemap'; worldId: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  // Phase 9: a snapshot restore reopens the map (editor/io/editorReload.ts).
  const reloadKey = useEditorReloadKey(projectId);

  useEffect(() => {
    if (!projectId || !consented) return;
    let cancelled = false;
    let opened: Editor | null = null;
    const codec = createWorkerCodec();
    const regionOps = createWorkerRegionOps();
    const spill = createSpillStore();
    setLoadError(null);
    (async () => {
      try {
        const p = await getMapProject(projectId);
        if (cancelled) return;
        useMapProjectStore.getState().upsert(apiMapProjectToSummary(p));
        setMeta({ campaignId: p.campaign_id, mode: p.mode, worldId: p.world_id });
        const ed = await Editor.open(
          { id: p.id, name: p.name, revision: p.revision, document: p.document },
          {
            api: projectApi,
            codec,
            journalStore: createJournalStore(),
            spill,
            regionOps,
            ramCapBytes: hw.profile.undoRamBytes,
            diskCapBytes: hw.profile.undoDiskBytes,
            schedule: (fn) => requestAnimationFrame(fn),
          },
          (done, total) => !cancelled && setProgress({ done, total }),
        );
        if (cancelled) {
          ed.dispose();
          return;
        }
        registerBuiltinTools(ed);
        // Phase 6 label name generator: random tables tagged names:<kind>, ranked by usefulness.
        setNameSource(ed, createApiNameSource({ campaignId: p.campaign_id, worldId: p.world_id }));
        // Phase 4 stamp catalogue: the real one, ranked with this user's pick history, and
        // every stamp the map already places fetched up front (one batched request).
        // Plan/09 ART5: the procedural props join the catalogue client-side (no DB rows).
        const catalog = new ApiAssetCatalog(editorAssetsApi, 'stamp', generatedPropAssets());
        catalog.rankSignals = () => ({ usage: useEditorAssetUsageStore.getState().usage });
        ed.assets = catalog;
        void catalog.ensure(docAssetIds(ed.doc));
        // Plan/09 §5.6: the catalogue is paged, so favourites + recently used load up front (idle).
        const preload = () => void catalog.preload(useEditorAssetUsageStore.getState().recent);
        if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(preload, { timeout: 3000 });
        else window.setTimeout(preload, 500);
        const ui = useEditorUiStore.getState();
        for (const [id, values] of Object.entries(ui.toolOptions)) if (ed.tools.get(id)?.options) ed.setToolOptions(id, values);
        const last = ui.lastToolId ? ed.tools.get(ui.lastToolId) : undefined;
        if (last && (!last.modes || last.modes.includes(ed.doc.mode))) ed.setTool(last.id);
        // Plan/11 UI2 (D19): a NEW atlas map opens on Land with the land brush, which is what the
        // first-run card tells you to do. A map that already has land keeps the last tool used.
        if (ed.doc.mode === 'atlas' && !hasLand(ed)) ed.setTool('landBrush');
        opened = ed;
        setEditor(ed);
      } catch (e) {
        if (!cancelled) setLoadError(e instanceof ApiError && e.status === 404 ? 'This map does not exist (it may have been deleted).' : String(e instanceof Error ? e.message : e));
      }
    })();
    return () => {
      cancelled = true;
      if (opened) {
        const dirty = opened.dirty;
        if (dirty) void opened.save();
        opened.dispose();
      }
      codec.dispose?.();
      regionOps.dispose?.();
      // The journal (not the undo spill) is what protects unsaved work across sessions.
      void spill.destroy?.();
      setEditor(null);
    };
    // The profile's caps are read once per open; changing them mid-session needs a reopen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, consented, reloadKey]);

  if (!consented) return <HardwareConsentDialog open />;
  if (loadError)
    return (
      <Box sx={{ p: 4 }}>
        <Alert severity="error">{loadError}</Alert>
        <Button sx={{ mt: 2 }} href={worldPath(worldId, '/atlas')}>
          Back to the Atlas
        </Button>
      </Box>
    );
  if (!editor || !meta)
    return (
      <Box sx={{ p: 4, maxWidth: 480 }} data-testid="editor-loading">
        <Typography variant="body2" sx={{ mb: 1 }}>
          Opening the map{progress && progress.total ? ` - ${progress.done} / ${progress.total} tiles` : '…'}
        </Typography>
        <LinearProgress variant={progress && progress.total ? 'determinate' : 'indeterminate'} value={progress && progress.total ? (progress.done / progress.total) * 100 : 0} />
      </Box>
    );
  return (
    <EditorContext.Provider value={editor}>
      <EditorWorkspace editor={editor} meta={meta} />
    </EditorContext.Provider>
  );
}

function EditorWorkspace({ editor, meta }: { editor: Editor; meta: { campaignId: string | null; mode: 'atlas' | 'battlemap'; worldId: string } }) {
  const navigate = useNavigate();
  const hw = useEffectiveHardware();
  const panelsHidden = useEditorUiStore((s) => s.panelsHidden);
  // Plan/11 UI8 (D15): the map chat as its own column or full screen. The panel layout lives in
  // the inspector. Tab (panels hidden) hides it in every layout.
  const chatSlot = useEditorUiStore((s) => (s.chatOpen && !s.panelsHidden && s.chatLayout !== 'panel' ? s.chatLayout : null));
  const chatFull = chatSlot === 'full';
  const handleRef = useRef<EditorCanvasHandle | null>(null);
  const [ready, setReady] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const [recoverOpen, setRecoverOpen] = useState(!!editor.recoverable);
  const [conflictBusy, setConflictBusy] = useState(false);
  // Phase 9: one export dialog - options, progress and result (components/editor/ExportOptionsDialog.tsx).
  const [exporting, setExporting] = useState<{ autoStart: boolean; tab: ExportTab } | null>(null);
  // Plan 12 S11: the handout (F7) and atlas book (F21) dialogs, from the output ▾ menu.
  const [outputDialog, setOutputDialog] = useState<'handout' | 'book' | null>(null);
  const worldName = useWorldStore((s) => s.worlds.find((w) => w.id === meta.worldId)?.name ?? '');
  const [status, setStatus] = useState(editor.status);
  const [governor, setGovernor] = useState<{ step: GovernorStep; reason: string } | null>(null);
  // Plan/11 UI1: the Wonderdraft import report is a Map menu item, not a top-bar chip.
  const imported = !!editor.doc.raw?.wonderdraft;
  const [wdOpen, setWdOpen] = useState(false);
  // Stable, so the memoised Map menu does not re-render with the page.
  const openImportReport = useCallback(() => setWdOpen(true), []);

  const show = useCallback((message: string, severity: Toast['severity'] = 'info') => setToast({ message, severity, key: Date.now() }), []);
  // Plan 12 S10 R8: reveal what the party walked on this atlas map since it was last open.
  usePartyTrailReveal(editor, meta.worldId, meta.mode);

  const unpublishRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      unpublishRef.current?.();
      unpublishRef.current = null;
    },
    [editor],
  );

  // Editor -> UI: notices, save status, remembered tool options (U5). Runs per editor
  // notification (batched to one per frame), never per pointer move.
  // The first-run card follows the land: a world generated from automation or the chat must take it
  // away without anything else re-rendering the page (it used to sit under the map views switch).
  const [empty, setEmpty] = useState<boolean | null>(null);
  useEffect(() => {
    let lastNotice = editor.notice?.id ?? 0;
    return editor.subscribe(() => {
      setStatus(editor.status);
      setEmpty(editorIsEmpty(editor));
      if (editor.notice && editor.notice.id !== lastNotice) {
        lastNotice = editor.notice.id;
        show(editor.notice.message, editor.notice.severity);
      }
      const ui = useEditorUiStore.getState();
      for (const [id, values] of Object.entries(editor.options)) {
        const prev = ui.toolOptions[id];
        if (!prev || Object.keys(values).some((key) => prev[key] !== values[key])) ui.setToolOptions(id, values);
      }
      if (ui.lastToolId !== editor.activeToolId) ui.setLastToolId(editor.activeToolId);
    });
  }, [editor, show]);

  // Never lose work (U7): warn on unload while anything is unsaved, and flush on hide.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!editor.dirty && editor.status !== 'saving') return;
      e.preventDefault();
      e.returnValue = '';
    };
    const onHide = () => {
      if (document.visibilityState === 'hidden' && editor.dirty && editor.status !== 'conflict') void editor.save();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [editor]);

  // No options: the quick full-size export, started at once (Export button, Ctrl+E). `options`:
  // the export options dialog (`tab: 'print'` = print tiles).
  const startExport = useCallback((opts?: { options?: boolean; tab?: ExportTab }) => {
    if (!handleRef.current?.scene || exporting) return;
    setExporting({ autoStart: !opts?.options, tab: opts?.tab ?? 'image' });
  }, [exporting]);

  // Phase 8: Publish to the Atlas (GM + player renders; components/editor/EditorPublish.tsx).
  const publisher = usePublisher(editor, () => handleRef.current?.scene, show);
  const publisherRef = useRef(publisher);
  publisherRef.current = publisher;

  // Phase 9 (docops): a resized canvas gets a fresh scene; leaving by any route publishes first
  // (ED8a 1); a rename moves the URL to the new slug; a template's recipe runs once on open.
  const canvasKey = useEditorCanvasKey(editor);
  const sceneOf = useCallback(() => handleRef.current?.scene, []);
  // Plan/11 Session 10: with publish-on-leave off (Publish ▾) nothing needs holding on the way out.
  const publishOnLeave = useEditorUiStore((s) => s.publishOnLeave);
  const bypassLeave = useLeaveBlocker(publisher.enabled && publishOnLeave, (go) => publisherRef.current.leave(go));
  useEffect(() => {
    setDocOpsUrlUpdater((id) => bypassLeave(() => navigate(editorPath(meta.worldId, id), { replace: true })));
    return () => setDocOpsUrlUpdater(null);
  }, [bypassLeave, navigate, meta.worldId]);
  const recipeRan = useRef(false);
  const runRecipeOnce = useCallback(() => {
    if (recipeRan.current) return;
    recipeRan.current = true;
    void runPendingRecipe(editor, editorOnlyHost(editor, () => handleRef.current?.scene.viewSize ?? null))
      .then((message) => message && show(message, 'success'))
      .catch((e: unknown) => show(e instanceof Error ? e.message : String(e), 'error'));
  }, [editor, show]);

  // Hotkeys (Plan/06 §2). Every remappable key goes through the keymap (Phase 9: one resolver -
  // editor/core/keymap, editorKeymap.ts), so a remap in the `?` sheet works here at once.
  const actionCtx = useCallback(
    (): EditorActionContext => ({
      editor,
      viewSize: () => handleRef.current?.scene.viewSize ?? null,
      exportMap: () => startExport(),
      publish: { enabled: publisherRef.current.enabled, run: () => publisherRef.current.publish() },
      notify: show,
    }),
    [editor, show, startExport],
  );
  // One route for "do what this key does": the keyboard, the View menu's items and the view
  // cluster's buttons all run the same binding, so they can never drift apart (T8).
  const runBinding = useCallback((binding: string) => void runEditorAction(binding, actionCtx()), [actionCtx]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (editorKeyBlocked(t, e.key)) return;
      const ctrl = e.ctrlKey || e.metaKey;
      // The active tool sees keys first (the lasso's Enter / Esc / Del / Ctrl+C X V), except
      // inside an open modal dialog or menu (ED2a: a non-modal panel's focus no longer eats Esc).
      // The keymap below still runs there, as before (Ctrl+Z after picking a theme in a popover).
      const tool = editor.activeTool;
      if (tool?.onKey && !inOpenModal(t) && tool.onKey(editor, { key: e.key, shift: e.shiftKey, alt: e.altKey, ctrl })) {
        e.preventDefault();
        return;
      }
      const key = keyFromEvent(e);
      const index = editorKeyIndex(editor);
      // Numpad / shifted "+" zooms in like "=".
      const id = key ? (index.get(key) ?? (key.endsWith('+') ? index.get(`${key.slice(0, -1)}=`) : undefined)) : undefined;
      if (id && runEditorAction(id, actionCtx())) {
        e.preventDefault();
        return;
      }
      if (ctrl) return;
      // By physical key: with Shift held a US layout reports '{' / '}', not '[' / ']'.
      if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
        const up = e.code === 'BracketRight';
        const spec = tool?.options?.size;
        if (!tool || !spec) return;
        const o = editor.toolOptions(tool.id);
        if (e.shiftKey) editor.setToolOptions(tool.id, { strength: Math.min(1, Math.max(0.05, o.strength + (up ? 0.1 : -0.1))) });
        else editor.setToolOptions(tool.id, { size: Math.min(spec.max, Math.max(spec.min, Math.round(o.size * (up ? 1.25 : 0.8)))) });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editor, actionCtx]);

  const backTo = meta.mode === 'battlemap' && meta.campaignId ? campaignPath(meta.worldId, meta.campaignId, '/maps') : worldPath(meta.worldId, '/atlas');
  const backLabel = meta.mode === 'battlemap' && meta.campaignId ? 'Back to Maps' : 'Back to the Atlas';

  const keepCopy = async () => {
    setConflictBusy(true);
    try {
      const { document, tiles } = await editor.snapshotForCopy();
      const copy = await createProjectCopy(
        { world_id: meta.worldId, campaign_id: meta.campaignId, mode: meta.mode, name: `${editor.name} (my copy)`, width: document.canvas.width, height: document.canvas.height },
        document,
        tiles,
      );
      await editor.discardRecovery();
      useMapProjectStore.getState().upsert(apiMapProjectToSummary(copy));
      navigate(editorPath(meta.worldId, copy.id));
    } catch (e) {
      show(`Could not make the copy: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setConflictBusy(false);
    }
  };

  return (
    <Box sx={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', bgcolor: 'background.default' }} data-testid="editor-page">
      <EditorTopBar
        backTo={backTo}
        backLabel={backLabel}
        worldId={meta.worldId}
        onBack={() => publisher.leave(() => bypassLeave(() => navigate(backTo)))}
        onNotice={show}
        onImportReport={imported ? openImportReport : undefined}
        run={runBinding}
        output={
          <>
            <PublishControls
              publisher={publisher}
              disabled={!ready ? 'Waiting for the graphics to start' : undefined}
              menu={<OutputMenuButton worldId={meta.worldId} onExport={startExport} disabled={!ready} onAtlas onOutput={setOutputDialog} atlas={meta.mode === 'atlas'} />}
            />
            <BattlemapSendControls worldId={meta.worldId} campaignId={meta.campaignId} scene={() => handleRef.current?.scene} disabled={!ready ? 'Waiting for the graphics to start' : undefined} onNotice={show} onExport={startExport} />
          </>
        }
      />
      <Box sx={{ flex: 1, minHeight: 0, display: 'flex' }}>
        {!panelsHidden && !chatFull && <EditorToolRail />}
        {/* Full screen: the chat fills the left, the live map keeps >= 40% on the right; the rail
            and the inspector step aside (Esc returns to the previous layout). */}
        {chatFull && (
          <Box sx={{ flex: '1 1 0', maxWidth: '60%', minWidth: 0, display: 'flex', borderRight: 1, borderColor: 'editor.chromeBorder' }}>
            <LazyChatDock layout="full" />
          </Box>
        )}
        <Box sx={{ position: 'relative', flex: 1, minWidth: chatFull ? '40%' : 0 }} data-tour="editor-canvas">
          <EditorCanvas
            key={canvasKey}
            renderer={hw.renderer}
            gpuBudget={hw.profile.gpuCacheBytes}
            onReady={(h) => {
              handleRef.current = h;
              setReady(true);
              // The automation bridge's handle (Phase 1b): this editor is open and drawing.
              unpublishRef.current?.();
              unpublishRef.current = publishActiveEditor({ editor, scene: h.scene, worldId: meta.worldId, campaignId: meta.campaignId });
              h.scene.governor.subscribe((c) => setGovernor(c.step === 2 || c.step === 3 ? { step: c.step, reason: c.reason } : null));
              runRecipeOnce(); // Phase 9: New map > From template (built-in recipe)
            }}
            onGraphicsEvent={show}
          />
          <AssetBrowser />
          <MeasureReadout />
          {/* Plan 12 S4: the map views switch (top centre) and the "what's here" probe. */}
          <MapViewSwitch />
          <ClimateProbeHost worldId={meta.worldId} campaignId={meta.campaignId} />
          <LabelTextEditor />
          {/* Plan/11 UI4 (W13): the floating bar under a selected trace image. */}
          <TraceMiniBar />
          {/* Phase 8: link resolver, pin picker / hover card / menu, territory faction picker. */}
          <EditorAtlasHost worldId={meta.worldId} />
          {/* Phase 8: detail maps - crop overlay, new-detail dialog, child outlines. */}
          <EditorDetailHost worldId={meta.worldId} campaignId={meta.campaignId} scene={() => handleRef.current?.scene} onNotice={show} />
          {/* Plan 12 S5: parent edits flow down on open, child edits go up after each save. */}
          <ParentSyncHost />
          {/* Plan/11 UI1: one column bottom-right - progress cards, minimap, globe options, view
              cluster - so none of them can land on another (T7). */}
          <EditorCanvasChrome run={runBinding} toasts={
              <>
                {/* Plan 12 S2: "Shaping the world" - the map stays open while the engine works. */}
                <WorldgenProgressCard editor={editor} />
                <PublishProgressCard publisher={publisher} />
              </>
            } minimap={ready ? <EditorMinimap scene={sceneOf} /> : null} />
          <PlayersPreviewFrame />
          {/* Plan/11 UI9: a map chat plan applying / previewing - amber frame + Keep / Discard. */}
          <ChatPreviewBar />
          <CanvasSizeHost onNotice={show} />
          {ready && (empty ?? editorIsEmpty(editor)) && (
            // Top, not bottom: notices (Snackbar) appear bottom-centre and used to cover it. Only the
            // card takes the pointer, so the rest of the canvas still paints.
            <Box
              data-testid="editor-first-run-card"
              sx={{
                position: 'absolute',
                left: '50%',
                top: 16,
                transform: 'translateX(-50%)',
                px: 2,
                py: 1.25,
                borderRadius: 2,
                maxWidth: 'calc(100% - 32px)',
                bgcolor: 'editor.glass',
                backdropFilter: (t) => t.palette.editor.glassBlur,
                border: 1,
                borderColor: 'editor.glassBorder',
                boxShadow: (t) => t.palette.editor.glassShadow,
              }}
            >
              <EmptyCanvasHint />
            </Box>
          )}
        </Box>
        {chatSlot === 'column' && (
          <Box sx={{ width: EDITOR_CHAT_WIDTH, flex: '0 0 auto', display: 'flex', minHeight: 0, borderLeft: 1, borderColor: 'editor.chromeBorder' }}>
            <LazyChatDock layout="column" />
          </Box>
        )}
        {/* Plan/11 UI2: one inspector with Tool · Layers · Style tabs, instead of four stacked panels. */}
        {!panelsHidden && !chatFull && <EditorInspector />}
      </Box>
      <EditorStatusBar governor={governor} onRestoreQuality={() => handleRef.current?.scene.governor.restore(performance.now())} />
      <LandmassWizardDialog />
      <ObjectContextMenu />
      <PathContextMenu />
      <ShapeContextMenu />
      <LightContextMenu />
      <TerritoryContextMenu />
      <OverlayContextMenu />
      <LabelContextMenu />
      <WallContextMenu />
      <EditorUxHost actions={actionCtx} worldId={meta.worldId} campaignId={meta.campaignId} ready={ready} />

      <RecoverDialog
        open={recoverOpen}
        changes={editor.recoverable?.records.length ?? 0}
        savedElsewhere={!!editor.recoverable && editor.recoverable.base.revision !== editor.revision}
        onRecover={() => {
          setRecoverOpen(false);
          void editor.recover().then((n) => show(`Recovered ${n} unsaved change${n === 1 ? '' : 's'}`, 'success'));
        }}
        onDiscard={() => {
          setRecoverOpen(false);
          void editor.discardRecovery();
        }}
      />
      <ConflictDialog open={status === 'conflict'} busy={conflictBusy} onReload={() => void editor.discardRecovery().then(() => window.location.reload())} onKeepCopy={() => void keepCopy()} />
      <ExportOptionsDialog
        open={!!exporting}
        editor={editor}
        scene={() => handleRef.current?.scene}
        autoStart={exporting?.autoStart ?? false}
        initialTab={exporting?.tab ?? 'image'}
        onClose={() => setExporting(null)}
      />
      {outputDialog === 'handout' && <HandoutDialog open editor={editor} scene={sceneOf} onClose={() => setOutputDialog(null)} />}
      {outputDialog === 'book' && <AtlasBookDialog open editor={editor} worldId={meta.worldId} worldName={worldName} onClose={() => setOutputDialog(null)} />}
      {wdOpen && <WonderdraftReportDialog raw={editor.doc.raw} onClose={() => setWdOpen(false)} />}
      <LeavePublishOverlay publisher={publisher} onSkip={publisher.cancel} />
      <Snackbar key={toast?.key} open={!!toast} autoHideDuration={3500} onClose={() => setToast(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        {toast ? (
          <Alert severity={toast.severity} variant="filled" onClose={() => setToast(null)}>
            {toast.message}
          </Alert>
        ) : undefined}
      </Snackbar>
    </Box>
  );
}

/** Has this atlas map any land painted yet? (D19 opens a map without it on the land brush.) */
function hasLand(editor: Editor): boolean {
  const land = landLayerId(editor);
  return !!land && editor.rasterFor(land).tileCount > 0;
}

/** Atlas: no land yet (paint elsewhere - freshwater over the sea - draws nothing and must not hide
 * the "add land" prompt). Battlemap: nothing painted at all. */
function editorIsEmpty(editor: Editor): boolean {
  // Plan 12 S13: a generated diagram, point-crawl or battle map is all vectors - not empty.
  const d = editor.doc;
  if (d.shapes.length || d.pins.length || d.walls.length || (d.mode === 'battlemap' && d.paths.length)) return false;
  if (editor.doc.mode === 'atlas') {
    const land = landLayerId(editor);
    return !!land && !editor.rasterFor(land).tileCount;
  }
  for (const store of editor.raster.values()) if (store.tileCount) return false;
  return true;
}
