import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../flows/scratch';
import { PERF_OUT, dragPath, measureVsync, startFrames, stopFrames, writePerf } from './perf';

/** The GPU distance field (Plan/04 §3.5 `jfa`, ED2): the real jump flood on the real GPU,
 * read back and compared with the exact CPU EDT and with the TS reference, on WebGPU and WebGL2,
 * plus its timings - full 8K recompute and stroke -> field latency. The third case forces the
 * CPU worker fallback (what runs when the GPU path is missing or fails its self-test), which is
 * also the frame-time baseline without any GPU field work. */

const project = () => test.info().project.name;

async function seedConsent(page: Page, forceWebGL2: boolean, cpuField: boolean) {
  await page.addInitScript(
    ([force, cpu]) => {
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed', forceWebGL2: force }, version: 1 }));
      if (cpu) localStorage.setItem('worldwatcher-field', 'cpu');
    },
    [forceWebGL2, cpuField] as const,
  );
}

const CASES = [
  { want: 'webgpu', cpu: false },
  { want: 'webgl', cpu: false },
  { want: 'webgpu', cpu: true },
] as const;

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? Math.round(s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] * 100) / 100 : 0;
};

for (const { want, cpu } of CASES) {
  const tag = cpu ? `${want}-cpu` : want;
  const title = cpu ? `distance field on ${want} (CPU fallback): matches the CPU EDT` : `distance field on ${want}: GPU JFA matches the CPU EDT, and keeps up with a stroke`;
  test(title, async ({ page, scratch }) => {
    test.setTimeout(180_000);
    page.on('pageerror', (e) => console.log(`[pageerror] ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') console.log(`[console.${m.type()}] ${m.text()}`);
    });
    await seedConsent(page, want === 'webgl', cpu);
    const created = await scratch.create('map-projects', {
      world_id: scratch.world.id,
      mode: 'atlas',
      name: 'E2E Field 8K',
      width: 8192,
      height: 8192,
      document: { schemaVersion: 1, mode: 'atlas', canvas: { width: 8192, height: 8192 } },
    });
    await page.goto(scratch.worldUrl(`/editor/${created.slug ?? created.id}`));
    await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
    expect(await page.evaluate(() => window.__wwEditor!.host.rendererName as string)).toBe(want);
    // The GPU path must be what runs, and it must have passed its startup self-test.
    let selfTest = null;
    if (!cpu) {
      await page.waitForFunction(() => window.__wwEditor!.scene.fieldSelfTest !== null, null, { timeout: 15_000 });
      selfTest = await page.evaluate(() => window.__wwEditor!.scene.fieldSelfTest);
      expect(selfTest.ok, `self-test ${JSON.stringify(selfTest)}`).toBe(true);
    }
    expect(await page.evaluate(() => window.__wwEditor!.scene.fieldMode)).toBe(cpu ? 'cpu' : want === 'webgpu' ? 'webgpu' : 'webgl2');

    const vsync = await measureVsync(page);
    const box = (await page.getByTestId('editor-canvas').boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;

    // A known mask: a soft continent, a hard thin spit and a lone dot, at fit zoom. The tool is
    // named explicitly: this measures the field, not the brush, and the plain round `brush` dab is
    // the shape the ±1 world px budgets below were set against. (It used to rely on `brush` being
    // whatever a fresh atlas map opened with; Plan/11 UI2's D19 opens on the land brush, whose
    // roughness noise makes a different - and much noisier - coastline.)
    await page.evaluate(() => {
      window.__wwEditor!.editor.setTool('brush');
      window.__wwEditor!.editor.setToolOptions('brush', { size: 1400, hardness: 0.4 });
    });
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      await dragPath(page, [[cx, cy], [cx + Math.cos(a) * box.height * 0.3, cy + Math.sin(a) * box.height * 0.3]], { stepsPerSegment: 12, stepMs: 8 });
    }
    await page.evaluate(() => window.__wwEditor!.editor.setToolOptions('brush', { size: 40, hardness: 1 }));
    await dragPath(page, [[cx + box.height * 0.3, cy - box.height * 0.35], [cx + box.height * 0.45, cy - box.height * 0.1]], { stepsPerSegment: 20, stepMs: 8 });
    await dragPath(page, [[cx - box.height * 0.42, cy + box.height * 0.4], [cx - box.height * 0.42 + 1, cy + box.height * 0.4]], { stepsPerSegment: 1 });
    await page.evaluate(() => window.__wwEditor!.editor.idle());

    // ---- correctness: the real GPU result vs the CPU EDT and the TS JFA reference - as the
    // stroke's incremental runs left it, then after a full recompute
    const inc = await page.evaluate(() => window.__wwEditor!.scene.fieldCompare(false));
    const cmp = await page.evaluate(() => window.__wwEditor!.scene.fieldCompare(true));
    await page.keyboard.press('Control+0');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(PERF_OUT, `field-fit-${project()}-${tag}.png`) });

    // ---- GPU time per recompute: the whole 8K map, and one stroke tile's region
    const bench = await page.evaluate(() => window.__wwEditor!.scene.fieldBenchmark(30));

    // ---- stroke -> field latency at 100%, 256 px brush, crossing the coast
    await page.evaluate(() => {
      const { editor, scene } = window.__wwEditor!;
      editor.setToolOptions('brush', { size: 256, hardness: 0.5 });
      const v = scene.viewSize;
      // Centre on the continent's east coast (~3000 world px out), so the stroke crosses it.
      editor.camera.set(v.width / 2 - 4096 - 3000, v.height / 2 - 4096, 1);
      scene.recorder.reset();
      scene.fieldLatency.length = 0;
    });
    await page.waitForTimeout(300);
    const runs0 = await page.evaluate(() => window.__wwEditor!.scene.fieldRuns);
    const version0 = await page.evaluate(() => window.__wwEditor!.editor.raster.get('land').version as number);
    await startFrames(page);
    await dragPath(page, [[cx - 400, cy - 200], [cx + 400, cy - 100], [cx - 400, cy + 50], [cx + 400, cy + 200]], { stepsPerSegment: 60 });
    // pointer-up -> the field reflects the last dab
    const upToField = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const { editor, scene } = window.__wwEditor!;
          const v = editor.raster.get('land').version;
          const t0 = performance.now();
          const poll = () => (scene.fieldVersion >= v ? resolve(performance.now() - t0) : requestAnimationFrame(poll));
          poll();
        }),
    );
    const frames = await stopFrames(page, vsync);
    const work = await page.evaluate(() => window.__wwEditor!.scene.recorder.summary());
    const lat = await page.evaluate(() => [...window.__wwEditor!.scene.fieldLatency] as number[]);
    const runs = (await page.evaluate(() => window.__wwEditor!.scene.fieldRuns)) - runs0;
    const landEdits = (await page.evaluate(() => window.__wwEditor!.editor.raster.get('land').version as number)) - version0;
    await page.screenshot({ path: path.join(PERF_OUT, `field-stroke-${project()}-${tag}.png`) });
    const lastMs = await page.evaluate(() => window.__wwEditor!.scene.fieldMs);

    // ---- context loss (S4): the field lives only on the GPU, so the rebuilt scene must re-derive
    // it from the CPU coverage - same answer as before the loss.
    await page.evaluate(() => window.__wwEditor!.host.forceContextLoss());
    await page.waitForFunction(() => window.__wwEditor!.scene.governor.stats.rebuilds >= 1, null, { timeout: 15_000 });
    await page.waitForFunction(() => window.__wwEditor!.scene.framesRendered > 5 && window.__wwEditor!.scene.fieldRuns > 0, null, { timeout: 15_000 });
    const afterLoss = await page.evaluate(() => window.__wwEditor!.scene.fieldCompare(false));

    const result = {
      renderer: want,
      fieldMode: await page.evaluate(() => window.__wwEditor!.scene.fieldMode),
      size: await page.evaluate(() => [window.__wwEditor!.scene.fieldWidth, window.__wwEditor!.scene.fieldHeight]),
      selfTest,
      compare: cmp,
      compareIncremental: inc,
      compareAfterContextLoss: afterLoss,
      bench,
      lastSubmitToDoneMs: lastMs,
      stroke: { fieldRuns: runs, landEdits, latencyP50: pct(lat, 50), latencyP95: pct(lat, 95), latencyMax: pct(lat, 100), pointerUpToFieldMs: upToField, frames, work },
    };
    writePerf(`field-${project()}-${tag}`, result);
    console.log(JSON.stringify(result, null, 1));

    expect(cmp).not.toBeNull();
    expect(afterLoss!.backend, 'field backend after a context loss').toBe(cmp!.backend);
    if (cpu) {
      // The fallback IS the EDT, so it matches exactly; it is just slow (~0.5 s, throttled).
      expect(cmp!.vsEdt.max, 'CPU fallback vs CPU EDT').toBeLessThanOrEqual(0.01);
      expect(afterLoss!.vsEdt.max, 'CPU fallback after a context loss').toBeLessThanOrEqual(0.01);
      expect(runs, 'field recomputes during the stroke').toBeGreaterThan(2);
      expect(upToField, 'pointer-up -> field ms').toBeLessThanOrEqual(3000);
      expect(work.workP95, 'brush CPU work p95').toBeLessThanOrEqual(16);
      return;
    }
    // Same algorithm, same coverage: half-float rounding and f32 ties only.
    expect(cmp!.vsJfa!.max, 'GPU vs TS JFA reference, world px').toBeLessThanOrEqual(0.5);
    // Incremental runs flood from a different intermediate state, so a rare texel can pick a
    // different (equally valid) seed: within a quarter texel, and almost never.
    expect(inc!.vsJfa!.max, 'incremental GPU vs full TS JFA, world px').toBeLessThanOrEqual(1);
    expect(inc!.vsJfa!.mean, 'incremental GPU vs full TS JFA mean, world px').toBeLessThanOrEqual(0.01);
    // Different definitions of the coast (binary texel centres - 0.5 vs the sub-texel 0.5
    // crossing of the soft mask): under half a texel (2 world px) on average, about a texel at
    // p99, never two (measured on the RTX: mean 1.4, p99 3.8, max 5.0).
    expect(cmp!.vsEdt.mean, 'GPU vs CPU EDT mean, world px').toBeLessThanOrEqual(2);
    expect(cmp!.vsEdt.p99, 'GPU vs CPU EDT p99, world px').toBeLessThanOrEqual(4.5);
    expect(cmp!.vsEdt.max, 'GPU vs CPU EDT max, world px').toBeLessThanOrEqual(8);
    expect(cmp!.texels).toBeGreaterThan(10_000);
    expect(afterLoss!.vsJfa!.max, 'field after a context loss vs TS JFA, world px').toBeLessThanOrEqual(0.5);
    // The field follows the stroke: recomputed many times during it, never more than a few
    // frames behind, and the brush still inside its budget (Plan/04 §4.3).
    expect(runs, 'field recomputes during the stroke').toBeGreaterThan(20);
    expect(pct(lat, 95), 'stroke -> field p95 ms').toBeLessThanOrEqual(Math.max(50, vsync * 3));
    expect(upToField, 'pointer-up -> field ms').toBeLessThanOrEqual(100);
    expect(work.workP95, 'brush CPU work p95').toBeLessThanOrEqual(16);
  });
}
