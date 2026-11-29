import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication } from '@playwright/test';
import '../perf/perf'; // window.__wwEditor typing
import type {} from '../../../Client/src/desktop/shellApi'; // window.worldwatcherDesktop typing
import { test, expect } from '../flows/scratch';
import { SHELL_API_PORT, SHELL_ORIGIN } from './launch';

/** WorldWatcher Desktop (Phase 1b): the shell loads the app, exposes window.worldwatcherDesktop,
 * gets a real WebGPU adapter, supervises the backend, renders the editor, and saves natively. */

/** Make the next native "Save as" answer `filePath` instead of opening a dialog. */
async function stubSaveDialog(app: ElectronApplication, filePath: string) {
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as typeof dialog.showSaveDialog;
  }, filePath);
}

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'ww-desktop-save-'));

test('the shell loads the app from its own origin, with the desktop API', async ({ page }) => {
  expect(new URL(page.url()).origin).toBe(SHELL_ORIGIN);
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => document.getElementById('root')?.childElementCount ?? 0)).toBeGreaterThan(0);

  const api = await page.evaluate(() => {
    const d = window.worldwatcherDesktop;
    return d ? { version: d.version, capabilities: d.capabilities, fns: Object.keys(d).filter((k) => typeof (d as unknown as Record<string, unknown>)[k] === 'function'), automation: Object.keys(d.automation) } : null;
  });
  expect(api).not.toBeNull();
  expect(api!.version).toMatch(/^\d+\.\d+\.\d+/);
  expect(api!.capabilities).toMatchObject({ nativeSave: true, wonderdraftAssets: true });
  expect(typeof api!.capabilities.automation).toBe('boolean');
  expect(api!.fns.sort()).toEqual(['backendStatus', 'pickFolder', 'saveFile', 'saveUrl', 'wonderdraftAssets']);
  expect(api!.automation.sort()).toEqual(['emit', 'getSettings', 'onRequest', 'resetToken', 'respond', 'setEnabled']);
  // No Node in the page (contextIsolation + sandbox).
  expect(await page.evaluate(() => typeof (window as unknown as { require?: unknown }).require)).toBe('undefined');
  expect(await page.evaluate(() => typeof (window as unknown as { process?: unknown }).process)).toBe('undefined');
});

test('WebGPU has a real adapter (the discrete GPU is forced)', async ({ page }, testInfo) => {
  await page.goto('/');
  const gpu = await page.evaluate(async () => {
    type Info = { vendor?: string; architecture?: string; description?: string; device?: string; isFallbackAdapter?: boolean };
    const nav = navigator as Navigator & { gpu?: { requestAdapter(o?: object): Promise<{ info?: Info; limits: { maxTextureDimension2D: number } } | null> } };
    const adapter = await nav.gpu?.requestAdapter();
    const gl = document.createElement('canvas').getContext('webgl2');
    const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
    return {
      hasGpu: !!nav.gpu,
      info: adapter?.info ? { vendor: adapter.info.vendor, architecture: adapter.info.architecture, description: adapter.info.description, device: adapter.info.device, fallback: adapter.info.isFallbackAdapter } : null,
      maxTexture: adapter?.limits.maxTextureDimension2D ?? 0,
      webgl: gl && dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : null,
    };
  });
  testInfo.annotations.push({ type: 'gpu', description: JSON.stringify(gpu) });
  console.log(`[desktop] WebGPU adapter: ${JSON.stringify(gpu)}`);
  expect(gpu.hasGpu).toBe(true);
  expect(gpu.info).not.toBeNull();
  expect(gpu.info!.fallback ?? false).toBe(false);
  expect(gpu.maxTexture).toBeGreaterThanOrEqual(8192);
  // E2E_EXPECT_GPU=nvidia pins which card it must be on a given PC (the RTX 4070 here).
  if (process.env.E2E_EXPECT_GPU) expect(`${gpu.info!.vendor} ${gpu.info!.description} ${gpu.webgl}`.toLowerCase()).toContain(process.env.E2E_EXPECT_GPU.toLowerCase());
});

test('the backend the shell supervises answers /health', async ({ page }) => {
  const res = await fetch(`http://localhost:${SHELL_API_PORT}/health`);
  expect(res.ok).toBe(true);
  expect(await res.json()).toEqual({ status: 'ok' });
  await page.goto('/');
  const status = await page.evaluate(() => window.worldwatcherDesktop!.backendStatus());
  expect(status).toMatchObject({ port: SHELL_API_PORT, running: true });
  expect(status.logFile).toMatch(/desktop-backend\.log$/);
  expect(typeof status.adopted).toBe('boolean');
});

test('native save: saveFile writes bytes, saveUrl streams a backend URL to disk, both via the dialog', async ({ page, shellApp }) => {
  await page.goto('/');
  const dir = tmp();
  const bytesFile = path.join(dir, 'bytes.bin');
  await stubSaveDialog(shellApp!, bytesFile);
  const r1 = await page.evaluate(() => window.worldwatcherDesktop!.saveFile(new Uint8Array([1, 2, 3, 250]), { suggestedName: 'bytes.bin' }));
  expect(r1).toEqual({ saved: true, filePath: bytesFile });
  expect([...readFileSync(bytesFile)]).toEqual([1, 2, 3, 250]);

  const urlFile = path.join(dir, 'health.json');
  await stubSaveDialog(shellApp!, urlFile);
  const r2 = await page.evaluate((port) => window.worldwatcherDesktop!.saveUrl(`http://localhost:${port}/health`, { suggestedName: 'health.json' }), SHELL_API_PORT);
  expect(r2).toEqual({ saved: true, filePath: urlFile });
  expect(JSON.parse(readFileSync(urlFile, 'utf8'))).toEqual({ status: 'ok' });

  // Not a general downloader: only the local backend.
  const err = await page.evaluate(() => window.worldwatcherDesktop!.saveUrl('https://example.com/x.png', { suggestedName: 'x.png' }).then(() => 'saved', (e: Error) => e.message));
  expect(err).toContain('only downloads from the local backend');

  const wd = await page.evaluate(() => window.worldwatcherDesktop!.wonderdraftAssets());
  expect(Array.isArray(wd.packs)).toBe(true);
  if (wd.root) expect(wd.root).toMatch(/Wonderdraft[\\/]assets$/);
});

test('the editor renders its canvas in the shell, and an export saves natively', async ({ page, scratch, shellApp }) => {
  const project = await scratch.create('map-projects', {
    world_id: scratch.world.id,
    mode: 'atlas',
    name: 'E2E Desktop Export',
    width: 2048,
    height: 1024,
    document: { schemaVersion: 1, mode: 'atlas', canvas: { width: 2048, height: 1024 } },
  });
  await page.goto(scratch.worldUrl(`/editor/${project.slug ?? project.id}`));
  await expect(page.getByTestId('editor-canvas')).toBeVisible();
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 5, null, { timeout: 30_000 });

  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByTestId('export-done')).toBeVisible({ timeout: 60_000 });
  const file = path.join(tmp(), 'export.png');
  await stubSaveDialog(shellApp!, file);
  await page.getByTestId('export-save-as').click();
  await expect(page.getByTestId('export-save-result')).toContainText('Saved to');
  expect(existsSync(file)).toBe(true);
  expect([...readFileSync(file).subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});
