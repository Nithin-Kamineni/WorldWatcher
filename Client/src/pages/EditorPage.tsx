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
import { ConflictDialog, ExportDialog, RecoverDialog } from '../components/editor/EditorDialogs';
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
import { EditorAtlasHost } from '../components/editor/EditorAtlasHost';
import { DetailMapControls, EditorBreadcrumb, EditorDetailHost } from '../components/editor/EditorDetailMaps';
import { WonderdraftImportChip } from '../components/atlas/WonderdraftImportDialog';
import { setNameSource } from '../editor/core/labels/names';
import { createApiNameSource } from '../editor/names/apiNameSource';
import { openLandmassWizard } from '../store/useLandmassWizardStore';
import { EditorLayerPanel } from '../components/editor/EditorLayerPanel';
import { EditorLookPanel } from '../components/editor/EditorLookPanel';
import { EditorGridPanel } from '../components/editor/EditorGridPanel';
import { MeasureReadout } from '../components/editor/MeasureReadout';
import { toggleGrid } from '../editor/core/overlay/gridActions';
import { MEASURE_TOOL_ID } from '../editor/core/tools/measureTool';
import { EditorStatusBar } from '../components/editor/EditorStatusBar';
import { EditorToolOptions } from '../components/editor/EditorToolOptions';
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
import { editorAssetsApi } from '../api/resources/editorAssets';
import { AssetBrowser } from '../components/editor/AssetBrowser';
import { toggleAssetBrowser } from '../store/useAssetBrowserStore';
import { useEditorAssetUsageStore } from '../store/useEditorAssetUsageStore';
import { brushForKey } from '../editor/core/tools/terrainTools';
import { createWorkerRegionOps } from '../editor/workers/workerRegionOps';
import { exportMap, type ExportProgress, type ExportResult } from '../editor/io/exporter';
import { safeFileName } from '../desktop/shell';
import { createWorkerCodec } from '../editor/workers/workerCodec';
import { STEP_LABELS } from '../engine/MemoryGovernor';
import { campaignPath, editorPath, worldPath } from '../routes/paths';
import { useRouteIds } from '../routes/useRouteIds';
import { publishActiveEditor } from '../automation/activeEditor';
import { useEditorUiStore, useEffectiveHardware } from '../store/useEditorUiStore';
import { useMapProjectStore } from '../store/useMapProjectStore';
import { EDITOR_PANEL_WIDTH } from '../theme/layout';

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
        const catalog = new ApiAssetCatalog(editorAssetsApi);
        catalog.rankSignals = () => ({ usage: useEditorAssetUsageStore.getState().usage });
        ed.assets = catalog;
        void catalog.ensure(docAssetIds(ed.doc));
        const ui = useEditorUiStore.getState();
        for (const [id, values] of Object.entries(ui.toolOptions)) if (ed.tools.get(id)?.options) ed.setToolOptions(id, values);
        const last = ui.lastToolId ? ed.tools.get(ui.lastToolId) : undefined;
        if (last && (!last.modes || last.modes.includes(ed.doc.mode))) ed.setTool(last.id);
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
  }, [projectId, consented]);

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
  const setPanelsHidden = useEditorUiStore((s) => s.setPanelsHidden);
  const handleRef = useRef<EditorCanvasHandle | null>(null);
  const [ready, setReady] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const [recoverOpen, setRecoverOpen] = useState(!!editor.recoverable);
  const [conflictBusy, setConflictBusy] = useState(false);
  const [exporting, setExporting] = useState<{ progress: ExportProgress | null; result: ExportResult | null; error: string | null; abort: AbortController } | null>(null);
  const [status, setStatus] = useState(editor.status);
  const [governorLabel, setGovernorLabel] = useState<string | null>(null);

  const show = useCallback((message: string, severity: Toast['severity'] = 'info') => setToast({ message, severity, key: Date.now() }), []);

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
  useEffect(() => {
    let lastNotice = editor.notice?.id ?? 0;
    return editor.subscribe(() => {
      setStatus(editor.status);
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

  // `opts.grid`: this export only, with / without the grid (null = the map's own setting).
  const startExport = useCallback((opts?: { grid?: boolean }) => {
    const scene = handleRef.current?.scene;
    if (!scene || exporting) return;
    const abort = new AbortController();
    setExporting({ progress: null, result: null, error: null, abort });
    void (async () => {
      try {
        // Export what is saved: flush first so the export and the project agree.
        if (editor.dirty) await editor.save();
        scene.exportGrid = opts?.grid ?? null;
        const result = await exportMap(scene, editor.projectId, editor.doc.canvas, (p) => setExporting((x) => (x ? { ...x, progress: p } : x)), abort.signal);
        setExporting((x) => (x ? { ...x, result } : x));
      } catch (e) {
        const msg = e instanceof DOMException && e.name === 'AbortError' ? 'Export cancelled.' : e instanceof Error ? e.message : String(e);
        setExporting((x) => (x ? { ...x, error: msg } : x));
      } finally {
        scene.exportGrid = null;
      }
    })();
  }, [editor, exporting]);

  // Phase 8: Publish to the Atlas (GM + player renders; components/editor/EditorPublish.tsx).
  const publisher = usePublisher(editor, () => handleRef.current?.scene, show);
  const publisherRef = useRef(publisher);
  publisherRef.current = publisher;

  // Hotkeys (Plan/06 §2). Ignored while typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const ctrl = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      const view = handleRef.current?.scene.viewSize;
      // The active tool sees keys first (the lasso's Enter / Esc / Del / Ctrl+C X V), except
      // inside a dialog.
      const tool = editor.activeTool;
      if (tool?.onKey && !(t && t.closest('[role="dialog"]')) && tool.onKey(editor, { key: e.key, shift: e.shiftKey, alt: e.altKey, ctrl })) {
        e.preventDefault();
        return;
      }
      // A tool only for the other map mode (the land tools on a battlemap) is not reachable.
      const pickTool = (id: string) => {
        const modes = editor.tools.get(id)?.modes;
        if (!modes || modes.includes(editor.doc.mode)) editor.setTool(id);
      };
      if (ctrl && k === 'z') {
        e.preventDefault();
        void (e.shiftKey ? editor.redo() : editor.undo());
      } else if (ctrl && k === 'y') {
        e.preventDefault();
        void editor.redo();
      } else if (ctrl && k === 's') {
        e.preventDefault();
        void editor.save().then((ok) => ok && show('Saved', 'success'));
      } else if (ctrl && k === 'g') {
        e.preventDefault();
        openLandmassWizard();
      } else if (ctrl && k === 'e' && e.shiftKey && publisherRef.current.enabled) {
        e.preventDefault();
        publisherRef.current.publish();
      } else if (ctrl && k === 'e') {
        e.preventDefault();
        startExport();
      } else if (ctrl && k === '0' && view) {
        e.preventDefault();
        editor.camera.fit({ x: 0, y: 0, width: editor.doc.canvas.width, height: editor.doc.canvas.height }, view.width, view.height, 32);
      } else if (ctrl && k === '1' && view) {
        e.preventDefault();
        editor.camera.zoomAt({ x: view.width / 2, y: view.height / 2 }, 1 / editor.camera.zoom);
      } else if (ctrl && (k === '=' || k === '+') && view) {
        e.preventDefault();
        editor.camera.zoomAt({ x: view.width / 2, y: view.height / 2 }, 1.25);
      } else if (ctrl && k === '-' && view) {
        e.preventDefault();
        editor.camera.zoomAt({ x: view.width / 2, y: view.height / 2 }, 0.8);
      } else if (ctrl) {
        return;
      } else if (e.key === 'Tab') {
        e.preventDefault();
        setPanelsHidden(!useEditorUiStore.getState().panelsHidden);
      } else if (e.key === '#') void toggleGrid(editor);
      else if (k === 'm' && !e.shiftKey) editor.setTool(MEASURE_TOOL_ID);
      else if ((k === 'b' || k === 'e') && e.shiftKey) pickTool(k === 'b' ? 'colourBrush' : 'colourEraser');
      else if (k === 'b' || k === 'e') pickTool(brushForKey(editor, k));
      else if (k === 'r') pickTool(e.shiftKey ? 'lowerCoast' : 'raiseCoast');
      else if (k === 'l') pickTool('lasso');
      else if (k === 'g') pickTool('colourFill');
      else if (k === 'i') pickTool('eyedropper');
      // Phase 7: mode-dependent keys - W / Shift+W are the wall tools on a battlemap, freshwater
      // on an atlas; D is the door tool.
      else if (k === 'w' && editor.doc.mode === 'battlemap') pickTool(e.shiftKey ? 'wallEdit' : 'wall');
      else if (k === 'w') pickTool(e.shiftKey ? 'freshwaterEraser' : 'freshwaterBrush');
      else if (k === 'd' && !e.shiftKey) pickTool('door');
      else if (k === 'o' && editor.doc.mode === 'battlemap') pickTool(e.shiftKey ? 'filterMask' : 'light'); // Phase 7: light / filter-mask brush
      else if (k === 'k' && !e.shiftKey) pickTool('lake');
      else if (k === 'k' && e.shiftKey) pickTool('river');
      else if (k === 'v' && !e.shiftKey) editor.setTool('select');
      else if (k === 's' && !e.shiftKey) pickTool('stamp');
      else if (k === 't') pickTool(e.shiftKey ? 'areaFill' : 'scatter');
      else if (k === 'p') pickTool(e.shiftKey ? 'pathEdit' : 'path');
      else if (k === 'u' && !e.shiftKey) pickTool('shape');
      else if (k === 'y' && !e.shiftKey) pickTool('territory');
      else if (k === 'x' && !e.shiftKey) pickTool('label');
      else if (k === 'x' && e.shiftKey) pickTool('box');
      else if (k === 'c' && e.shiftKey) pickTool('cartography');
      else if (k === 'n' && !e.shiftKey) pickTool('pin');
      else if (k === 'a' && !e.shiftKey) toggleAssetBrowser();
      else if (k === 'h') editor.setTool('pan');
      else if (k === 'z') editor.setTool('zoom');
      // By physical key: with Shift held a US layout reports '{' / '}', not '[' / ']'.
      else if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
        const up = e.code === 'BracketRight';
        const tool = editor.activeTool;
        const spec = tool?.options?.size;
        if (!tool || !spec) return;
        const o = editor.toolOptions(tool.id);
        if (e.shiftKey) editor.setToolOptions(tool.id, { strength: Math.min(1, Math.max(0.05, o.strength + (up ? 0.1 : -0.1))) });
        else editor.setToolOptions(tool.id, { size: Math.min(spec.max, Math.max(spec.min, Math.round(o.size * (up ? 1.25 : 0.8)))) });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editor, setPanelsHidden, show, startExport]);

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
        onExport={startExport}
        exportDisabled={!ready ? 'Waiting for the graphics to start' : undefined}
        onBack={() => publisher.leave(() => navigate(backTo))}
        lead={<EditorBreadcrumb worldId={meta.worldId} />}
        extra={
          <>
            <WonderdraftImportChip raw={editor.doc.raw} />
            <DetailMapControls worldId={meta.worldId} onNotice={show} />
            <PublishControls publisher={publisher} disabled={!ready ? 'Waiting for the graphics to start' : undefined} />
            <BattlemapSendControls worldId={meta.worldId} campaignId={meta.campaignId} scene={() => handleRef.current?.scene} disabled={!ready ? 'Waiting for the graphics to start' : undefined} onNotice={show} />
          </>
        }
      />
      <Box sx={{ flex: 1, minHeight: 0, display: 'flex' }}>
        {!panelsHidden && <EditorToolRail />}
        <Box sx={{ position: 'relative', flex: 1, minWidth: 0 }}>
          <EditorCanvas
            renderer={hw.renderer}
            gpuBudget={hw.profile.gpuCacheBytes}
            onReady={(h) => {
              handleRef.current = h;
              setReady(true);
              // The automation bridge's handle (Phase 1b): this editor is open and drawing.
              unpublishRef.current?.();
              unpublishRef.current = publishActiveEditor({ editor, scene: h.scene, worldId: meta.worldId, campaignId: meta.campaignId });
              h.scene.governor.subscribe((c) => setGovernorLabel(c.step === 2 || c.step === 3 ? STEP_LABELS[c.step] : null));
            }}
            onGraphicsEvent={show}
          />
          <AssetBrowser />
          <MeasureReadout />
          <LabelTextEditor />
          {/* Phase 8: link resolver, pin picker / hover card / menu, territory faction picker. */}
          <EditorAtlasHost worldId={meta.worldId} />
          {/* Phase 8: detail maps - crop overlay, new-detail dialog, child outlines. */}
          <EditorDetailHost worldId={meta.worldId} campaignId={meta.campaignId} scene={() => handleRef.current?.scene} onNotice={show} />
          <PublishProgressCard publisher={publisher} />
          {ready && editorIsEmpty(editor) && (
            <Box sx={{ position: 'absolute', left: '50%', bottom: 24, transform: 'translateX(-50%)', pointerEvents: 'none', bgcolor: 'rgba(0,0,0,0.55)', color: '#fff', px: 2, py: 1, borderRadius: 2 }}>
              <Typography variant="body2">
                {editor.doc.mode === 'atlas' ? 'Paint land with the brush (B) · Space+drag or right-drag to pan · wheel to zoom' : 'Paint the floor with the brush (B) · Space+drag to pan · wheel to zoom'}
              </Typography>
            </Box>
          )}
        </Box>
        {!panelsHidden && (
          <Box component="aside" sx={{ width: EDITOR_PANEL_WIDTH, flex: '0 0 auto', display: 'flex', flexDirection: 'column', borderLeft: 1, borderColor: 'divider', bgcolor: 'background.paper' }}>
            <EditorToolOptions />
            <EditorLookPanel />
            <EditorGridPanel />
            <EditorLayerPanel />
          </Box>
        )}
      </Box>
      <EditorStatusBar governorLabel={governorLabel} />
      <LandmassWizardDialog />
      <ObjectContextMenu />
      <PathContextMenu />
      <ShapeContextMenu />
      <LightContextMenu />
      <TerritoryContextMenu />
      <OverlayContextMenu />
      <LabelContextMenu />
      <WallContextMenu />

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
      <ExportDialog
        open={!!exporting}
        progress={exporting?.progress ?? null}
        result={exporting?.result ?? null}
        error={exporting?.error ?? null}
        fileName={safeFileName(editor.name, 'png')}
        onCancel={() => exporting?.abort.abort()}
        onClose={() => setExporting(null)}
      />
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

function editorIsEmpty(editor: Editor): boolean {
  for (const store of editor.raster.values()) if (store.tileCount) return false;
  return true;
}
