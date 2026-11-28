import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import Slider from '@mui/material/Slider';
import Snackbar from '@mui/material/Snackbar';
import Stack from '@mui/material/Stack';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { HardwareConsentDialog } from '../components/editor/HardwareConsentDialog';
import { PixiHost } from '../engine/PixiHost';
import { STEP_LABELS } from '../engine/MemoryGovernor';
import type { RendererPreference } from '../engine/hardware';
import { SpikeScene, type SpikeStats, type SpikeTool, type SpriteMode } from '../editor/spike/SpikeScene';
import { createSpikeDocument, paintStarterLand } from '../editor/spike/spikeDocument';
import { useEditorUiStore, useEffectiveHardware } from '../store/useEditorUiStore';
import { su } from '../theme/uiScale';

/** /editor-spike - the Phase 0 engine spike (Plan/07). Not linked from anywhere and only
 * routed in dev builds or builds made with VITE_EDITOR_SPIKE=1 (the e2e perf harness does
 * that, because budgets are measured on the production build - charter S9).
 *
 * URL: ?renderer=webgpu|webgl  ?sprites=50000  ?mode=sprites|particles  ?land=0 (no starter map)
 *
 * React renders the chrome once; the scene, the camera and the HUD numbers live outside React
 * (S1). The HUD is written straight into a DOM node 4x a second. */

interface SpikeHandle {
  ready: boolean;
  renderer: string;
  scene: SpikeScene;
  host: PixiHost;
}

declare global {
  interface Window {
    __wwSpike?: SpikeHandle;
  }
}

export function EditorSpikePage() {
  const [params] = useSearchParams();
  const effective = useEffectiveHardware();
  const facts = useEditorUiStore((s) => s.facts);
  const hostRef = useRef<HTMLDivElement>(null);
  const hudRef = useRef<HTMLPreElement>(null);
  const sceneRef = useRef<SpikeScene | null>(null);
  const pixiRef = useRef<PixiHost | null>(null);
  const [tool, setTool] = useState<SpikeTool>('land');
  const [brush, setBrush] = useState(256);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const rendererParam = params.get('renderer');
  const renderer: RendererPreference = rendererParam === 'webgl' || rendererParam === 'webgpu' ? rendererParam : effective.renderer;
  const spriteCount = Math.max(0, Math.min(200000, Number(params.get('sprites') ?? 50000) || 0));
  const spriteMode: SpriteMode = params.get('mode') === 'particles' ? 'particles' : 'sprites';
  const starter = params.get('land') !== '0';
  const consented = effective.consent !== null;
  const gpuBudget = effective.profile.gpuCacheBytes;

  useEffect(() => {
    const el = hostRef.current;
    if (!el || !consented) return;
    const doc = createSpikeDocument(spriteCount);
    if (starter) paintStarterLand(doc);
    const scene = new SpikeScene(doc, spriteMode, gpuBudget);
    sceneRef.current = scene;
    const host = new PixiHost(el, {
      preference: renderer,
      build: (app, { rebuild }) => {
        scene.build(app);
        if (!rebuild) {
          doc.camera.fit({ x: 0, y: 0, width: doc.worldSize, height: doc.worldSize }, app.screen.width, app.screen.height);
          scene.primeField();
        }
      },
      teardown: (app) => scene.teardown(app),
      onLost: (reason) => scene.governor.contextLost(reason),
      onRebuilt: () => {
        scene.governor.rebuilt();
        if (window.__wwSpike) window.__wwSpike.renderer = host.rendererName;
      },
    });
    pixiRef.current = host;
    const offGov = scene.governor.subscribe((c) => {
      scene.onGovernorChange(c);
      if (c.step === 4) setToast('Graphics context lost - rebuilding…');
      else if (c.previous === 4) setToast('Graphics restarted, nothing was lost');
      else if (c.step === 3) setToast('Reduced quality to stay smooth');
    });
    const offStats = scene.onStats((s) => {
      if (hudRef.current) hudRef.current.textContent = formatHud(s, facts?.gpuName ?? null);
    });
    let cancelled = false;
    host
      .start()
      .then(() => {
        if (cancelled) return;
        window.__wwSpike = { ready: true, renderer: host.rendererName, scene, host };
      })
      .catch((e: unknown) => setError(String(e)));
    return () => {
      cancelled = true;
      offGov();
      offStats();
      host.destroy();
      scene.dispose();
      sceneRef.current = null;
      pixiRef.current = null;
      if (window.__wwSpike?.scene === scene) delete window.__wwSpike;
    };
    // facts only feed the HUD label; the scene must not rebuild when they arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [consented, renderer, spriteCount, spriteMode, starter, gpuBudget]);

  useEffect(() => {
    if (sceneRef.current) sceneRef.current.settings.tool = tool;
  }, [tool]);
  useEffect(() => {
    if (sceneRef.current) sceneRef.current.settings.brushSize = brush;
  }, [brush]);

  return (
    <div style={{ position: 'fixed', inset: 0, background: '#111' }}>
      <div ref={hostRef} style={{ position: 'absolute', inset: 0 }} data-testid="spike-canvas-host" />
      <HardwareConsentDialog open={!consented} />
      <Paper elevation={4} sx={{ position: 'absolute', top: su(12), left: su(12), p: 1.5, width: su(300), opacity: 0.95 }}>
        <Stack spacing={1.25}>
          <Typography variant="subtitle2">Engine spike · 8192² · {spriteCount.toLocaleString()} sprites</Typography>
          <ToggleButtonGroup exclusive size="small" value={tool} onChange={(_, v: SpikeTool | null) => v && setTool(v)} aria-label="Tool">
            <ToggleButton value="land">Land</ToggleButton>
            <ToggleButton value="erase">Erase</ToggleButton>
            <ToggleButton value="paint">Paint</ToggleButton>
            <ToggleButton value="pan">Pan</ToggleButton>
          </ToggleButtonGroup>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <Typography variant="caption" sx={{ minWidth: '4.5em' }}>
              Brush {brush}px
            </Typography>
            <Slider size="small" min={16} max={1024} step={16} value={brush} onChange={(_, v) => setBrush(v as number)} aria-label="Brush size" />
          </Stack>
          <Stack direction="row" spacing={1}>
            <Button size="small" variant="outlined" onClick={() => pixiRef.current?.forceContextLoss()} data-testid="spike-force-loss">
              Force context loss
            </Button>
            <Button
              size="small"
              onClick={() => {
                const s = sceneRef.current;
                if (!s) return;
                const v = s.viewSize;
                s.doc.camera.fit({ x: 0, y: 0, width: s.doc.worldSize, height: s.doc.worldSize }, v.width, v.height);
              }}
            >
              Fit
            </Button>
          </Stack>
          <Typography variant="caption" color="text.secondary">
            Wheel zooms (3–800%). Right/middle drag or Space+drag pans.
          </Typography>
          <pre ref={hudRef} data-testid="spike-hud" style={{ margin: 0, fontSize: su(11), lineHeight: 1.35, whiteSpace: 'pre-wrap' }}>
            starting…
          </pre>
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </Paper>
      <Snackbar open={!!toast} autoHideDuration={3000} onClose={() => setToast(null)} message={toast ?? ''} />
    </div>
  );
}

function formatHud(s: SpikeStats, gpuName: string | null): string {
  const mb = (b: number) => `${(b / 1048576).toFixed(0)} MB`;
  return [
    `${s.renderer.toUpperCase()}${gpuName ? ` · ${gpuName}` : ''}`,
    `${s.fps.toFixed(0)} fps · p95 ${s.intervalP95.toFixed(1)} ms`,
    `work p50 ${s.workP50.toFixed(2)} / p95 ${s.workP95.toFixed(2)} ms`,
    `zoom ${(s.zoom * 100).toFixed(0)}%`,
    `tiles land ${s.landTiles} · paint ${s.paintTiles}`,
    `GPU ~${mb(s.gpuBytes)} · heap ${s.heapUsed ? mb(s.heapUsed) : 'n/a'}`,
    `field ${s.fieldMs.toFixed(0)} ms (worker) · dab→frame max ${s.dabLatencyMaxMs.toFixed(1)} ms`,
    `governor ${s.step} ${STEP_LABELS[s.step as 0]}${s.rebuilds ? ` · rebuilds ${s.rebuilds}` : ''}`,
  ].join('\n');
}
