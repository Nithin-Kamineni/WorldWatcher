import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';
import { openInspectorTab } from './editorUi';

/** Map editor Phase 1 flows (Plan/07 "Phase 1" tests): create -> paint -> save -> reload, and
 * kill the tab mid-stroke -> recover. All writes go to a scratch world. */

// The editor draws 8K maps; on the default headless shell that is SwiftShader, i.e. the CPU, and
// two of these starved the other 6 workers and the shared backend into timeouts. Use the real GPU
// (Chromium's new headless mode), as the perf projects do.
test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
}

async function waitEditor(page: Page) {
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 5, null, { timeout: 30_000 });
}

const landChecksum = (page: Page) => page.evaluate(() => window.__wwEditor!.editor.raster.get('land')!.checksum());
const landTiles = (page: Page) => page.evaluate(() => window.__wwEditor!.editor.raster.get('land')!.tileCount);

async function canvasBox(page: Page) {
  const box = await page.getByTestId('editor-canvas').boundingBox();
  if (!box) throw new Error('no canvas');
  return box;
}

async function stroke(page: Page, from: [number, number], to: [number, number], steps = 20, release = true) {
  const box = await canvasBox(page);
  const x = (f: number) => box.x + box.width * f;
  const y = (f: number) => box.y + box.height * f;
  await page.mouse.move(x(from[0]), y(from[1]));
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(x(from[0] + ((to[0] - from[0]) * i) / steps), y(from[1] + ((to[1] - from[1]) * i) / steps));
  }
  if (release) await page.mouse.up();
}

test('editor: create an atlas map, paint, save, reload - the pixels and layers come back', async ({ page, scratch }) => {
  test.setTimeout(90_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await page.getByTestId('atlas-new-map').click();
  // Plan 12 S1: New map opens on World (a generated globe); this test paints its own land on a
  // flat map, so it takes Continent > Empty sea (nothing generated).
  await page.getByTestId('new-map-kind-continent').click();
  await page.getByTestId('new-map-preset-blank').click();
  await page.getByTestId('new-map-name').fill('E2E Northern Reaches');
  await page.getByTestId('new-map-create').click();
  await expect(page).toHaveURL(/\/editor\/e2e-northern-reaches$/);
  await waitEditor(page);
  const projectId = await page.evaluate(() => window.__wwEditor!.editor.projectId);
  scratch.track('map-projects', projectId);

  await expect(page.getByTestId('editor-title')).toHaveText('E2E Northern Reaches');
  await stroke(page, [0.3, 0.4], [0.7, 0.6]);
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  expect(await landTiles(page)).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();

  // A layer edit rides along: add a colour layer and rename it. (Plan/11 UI2: the layer tree is
  // the inspector's Layers tab now, so open it first.)
  await openInspectorTab(page, 'layers');
  await page.getByRole('button', { name: 'Add layer', exact: true }).click();
  await page.getByRole('menuitem', { name: /Colour paint layer/ }).click();
  const layerName = page.getByTestId('layer-panel').getByText('Colour 1');
  await layerName.dblclick();
  await page.getByLabel('Layer name').fill('Forest tint');
  await page.getByLabel('Layer name').press('Enter');
  await expect(page.getByTestId('layer-panel').getByText('Forest tint')).toBeVisible();

  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-status', 'saved', { timeout: 15_000 });
  const sum = await landChecksum(page);

  await page.reload();
  await waitEditor(page);
  expect(await landChecksum(page)).toBe(sum);
  await openInspectorTab(page, 'layers');
  await expect(page.getByTestId('layer-panel').getByText('Forest tint')).toBeVisible();
  await expect(page.getByTestId('recover-dialog')).toBeHidden();

  // Undo after reload starts from an empty history; the saved state is the baseline.
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();

  // The project shows up on the Atlas page: the world's only atlas map is its hero (Phase 8 - the
  // other top-level maps are cards, `atlas-card-<id>`).
  await page.goto(scratch.worldUrl('/atlas'));
  await expect(page.getByTestId('atlas-hero-name').or(page.getByTestId(`atlas-card-${projectId}`)).first()).toBeVisible();
  await expect(page.getByTestId('atlas-hero-name')).toHaveText('E2E Northern Reaches');
});

test('editor: kill the tab mid-stroke, reopen, recover the unsaved work (S5)', async ({ browser, scratch }) => {
  test.setTimeout(90_000);
  const project = await scratch.create('map-projects', {
    world_id: scratch.world.id,
    mode: 'atlas',
    name: 'E2E Crash Test',
    width: 4096,
    height: 2048,
    document: { schemaVersion: 1, mode: 'atlas', canvas: { width: 4096, height: 2048 } },
  });
  // One browser context = one OPFS: the "reopened tab" sees what the killed one wrote.
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  try {
    const page = await context.newPage();
    await seedConsent(page);
    const url = scratch.worldUrl(`/editor/${project.slug ?? project.id}`);
    await page.goto(url);
    await waitEditor(page);

    // Committed but not yet autosaved (autosave waits 5 s of idle).
    await stroke(page, [0.2, 0.3], [0.5, 0.5]);
    await stroke(page, [0.5, 0.6], [0.8, 0.7]);
    await page.evaluate(() => window.__wwEditor!.editor.idle());
    const committed = await landChecksum(page);
    expect(await page.evaluate(() => window.__wwEditor!.editor.status)).toBe('dirty');

    // A third stroke, and the tab dies with the mouse still down.
    await stroke(page, [0.1, 0.8], [0.4, 0.2], 10, false);
    await page.close({ runBeforeUnload: false });

    const again = await context.newPage();
    await again.goto(url);
    await waitEditor(again);
    await expect(again.getByTestId('recover-dialog')).toBeVisible();
    // Nothing was saved: the server copy is still empty.
    expect(await landTiles(again)).toBe(0);
    await again.getByRole('button', { name: 'Recover' }).click();
    await expect.poll(() => landChecksum(again)).toBe(committed);
    await expect(again.getByText(/Recovered \d+ unsaved change/)).toBeVisible();

    // Recovered work saves like any other edit, and the journal is spent.
    await again.keyboard.press('Control+s');
    await expect(again.getByTestId('save-status')).toHaveAttribute('data-status', 'saved', { timeout: 15_000 });
    await again.reload();
    await waitEditor(again);
    await expect(again.getByTestId('recover-dialog')).toBeHidden();
    expect(await landChecksum(again)).toBe(committed);
  } finally {
    await context.close();
  }
});

test('editor: a save that loses a race shows the conflict dialog; "keep mine" makes a copy (U7)', async ({ page, scratch }) => {
  test.setTimeout(90_000);
  await seedConsent(page);
  const project = await scratch.create('map-projects', {
    world_id: scratch.world.id,
    mode: 'atlas',
    name: 'E2E Conflict',
    width: 2048,
    height: 1024,
    document: { schemaVersion: 1, mode: 'atlas', canvas: { width: 2048, height: 1024 } },
  });
  await page.goto(scratch.worldUrl(`/editor/${project.slug ?? project.id}`));
  await waitEditor(page);
  await stroke(page, [0.3, 0.5], [0.7, 0.5]);
  await page.evaluate(() => window.__wwEditor!.editor.idle());

  // "Another tab" saves first: bump the revision behind the editor's back.
  const current = await scratch.api<{ revision: number }>('GET', `/map-projects/${project.id}`);
  const res = await fetch(`${(await import('../../env')).API_URL}/map-projects/${project.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'If-Match': String(current.revision) },
    body: JSON.stringify({ name: 'E2E Conflict (renamed elsewhere)' }),
  });
  expect(res.status).toBe(200);

  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('conflict-dialog')).toBeVisible();
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-status', 'conflict');
  const painted = await landChecksum(page);
  await page.getByRole('button', { name: 'Keep mine as a copy' }).click();
  await expect(page.getByTestId('editor-title')).toHaveText('E2E Conflict (my copy)', { timeout: 30_000 });
  await waitEditor(page);
  const copyId = await page.evaluate(() => window.__wwEditor!.editor.projectId);
  scratch.track('map-projects', copyId);
  expect(copyId).not.toBe(project.id);
  expect(await landChecksum(page)).toBe(painted);
  await expect(page.getByTestId('conflict-dialog')).toBeHidden();
});
