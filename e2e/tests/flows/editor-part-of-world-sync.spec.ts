import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { API_URL } from '../../env';
import { test, expect } from './scratch';

/** Plan 12 S5 "Part of my world" sync: a child's edits go UP on save (push-up is on by default,
 * nothing clashes -> no dialog), and the parent's edits come DOWN when the child is opened again,
 * as one undo step. Then a clash (both maps changed the same spot) opens the "Update the maps
 * above" dialog, and the DM keeps the parent's version. Scratch world; automation bridge. */

type Batch = { ok: boolean; steps: number; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
declare global {
  interface Window {
    worldwatcher?: { automation?: { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch>; document(select?: string[]): Promise<Record<string, any>> } };
  }
}

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
}

const bridge = (page: Page) => page.waitForFunction(() => !!window.worldwatcher?.automation, null, { timeout: 15_000 });
const run = (page: Page, commands: Array<{ name: string; args?: unknown }>) => page.evaluate((c) => window.worldwatcher!.automation!.command(c as never), commands);
const editorOpen = (page: Page, projectId: string) =>
  expect.poll(() => page.evaluate((id) => !!window.__wwEditor?.ready && window.__wwEditor.editor.projectId === id, projectId), { timeout: 60_000 }).toBe(true);
const project = async (id: string) => (await fetch(`${API_URL}/map-projects/${id}`)).json();
const landRefs = (doc: { raster: { tiles: Array<{ layer: string; key: number; hash: string }> } }) =>
  Object.fromEntries(doc.raster.tiles.filter((t) => t.layer === 'land').map((t) => [t.key, t.hash]));
const history = async (page: Page): Promise<string[]> => (await page.evaluate(() => window.worldwatcher!.automation!.document(['history']))).history.labels;

/** A sea spot of the open map: image px whose land sample is 0 in a 160 px box around it. */
async function seaSpot(page: Page): Promise<{ x: number; y: number }> {
  const spot = await page.evaluate(() => {
    const ed = window.__wwEditor!.editor;
    const land = ed.raster.get('land')!;
    const { width, height } = ed.doc.canvas;
    for (let j = 1; j < 12; j++)
      for (let i = 1; i < 12; i++) {
        const x = (i / 12) * width;
        const y = (j / 12) * height;
        let clear = true;
        for (let dy = -80; dy <= 80 && clear; dy += 20) for (let dx = -80; dx <= 80; dx += 20) if (land.sample(x + dx, y + dy) > 0) clear = false;
        if (clear) return { x, y };
      }
    return null;
  });
  expect(spot, 'the child area needs some sea').not.toBeNull();
  return spot!;
}

const stroke = (page: Page, at: { x: number; y: number }, value: 'land' | 'sea') =>
  run(page, [{ name: 'stroke', args: { layerId: 'land', points: [{ x: at.x - 40, y: at.y }, { x: at.x + 40, y: at.y }], size: 60, hardness: 1, ...(value === 'sea' ? { tool: 'eraser' } : {}) } }]);

test('part of my world: child edits go up on save, parent edits come down on open, a clash asks', async ({ page, scratch }) => {
  test.setTimeout(300_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  // A parent with land, and a 2x child of part of it.
  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Kingdom', width: 4096, height: 2048 } }]);
  const parentId = created.results[0].result.projectId as string;
  scratch.track('map-projects', parentId);
  await editorOpen(page, parentId);
  expect((await run(page, [{ name: 'landmass.generate', args: { seed: 7 } }])).ok).toBe(true);
  expect((await run(page, [{ name: 'project.save' }])).ok).toBe(true);
  const rect = { x: 1800, y: 700, width: 1200, height: 700 };
  const made = await run(page, [{ name: 'detail.create', args: { rect, name: 'E2E Province', resolution: '2x', mode: 'resample' } }]);
  expect(made.ok, JSON.stringify(made.results)).toBe(true);
  const childId = made.results[0].result.projectId as string;
  scratch.track('map-projects', childId);

  // --- Up: paint an island at sea in the child and save; the parent changes there, silently.
  expect((await run(page, [{ name: 'project.open', args: { projectId: childId } }])).ok).toBe(true);
  await editorOpen(page, childId);
  const sea = await seaSpot(page);
  const parentBefore = await project(parentId);
  expect((await stroke(page, sea, 'land')).ok).toBe(true);
  // The plan before anything is written: one change into the parent, no clash.
  const plan = (await run(page, [{ name: 'parent.pushPlan' }])).results[0].result;
  expect(plan.chain.map((c: { name: string }) => c.name)).toEqual(['E2E Kingdom']);
  expect(plan.clashes).toEqual([]);
  expect(plan.levels[0].changes.some((c: { what: string }) => c.what === 'Land')).toBe(true);
  expect((await run(page, [{ name: 'project.save' }])).ok).toBe(true);
  await expect.poll(async () => (await project(parentId)).revision, { timeout: 30_000 }).toBeGreaterThan(parentBefore.revision);
  await expect(page.getByTestId('parent-sync-dialog')).toHaveCount(0);
  const parentAfter = await project(parentId);
  const before = landRefs(parentBefore.document);
  const after = landRefs(parentAfter.document);
  const changedKeys = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]);
  expect(changedKeys.length).toBeGreaterThan(0);
  // ... and only tiles under the child's area: the parent's land mask is 1:2, tiles 512 mask px.
  const S = parentAfter.document.raster.scale as number;
  const TS = parentAfter.document.raster.tileSize as number;
  const island = { x: rect.x + sea.x / 2, y: rect.y + sea.y / 2 };
  for (const k of changedKeys.map(Number)) {
    const tx = k % 65536;
    const ty = Math.floor(k / 65536);
    expect(island.x * S).toBeGreaterThanOrEqual(tx * TS - 64);
    expect(island.x * S).toBeLessThan((tx + 1) * TS + 64);
    expect(island.y * S).toBeGreaterThanOrEqual(ty * TS - 64);
    expect(island.y * S).toBeLessThan((ty + 1) * TS + 64);
  }
  // The child's base now names the parent's new revision (bookkeeping, saved with it).
  await expect.poll(async () => (await page.evaluate(() => window.__wwEditor!.editor.doc.parent?.sync?.revision)) ?? 0).toBe(parentAfter.revision);

  // --- Down: open the parent, raise land at a second sea spot inside the child's area, save.
  const sea2Child = { x: sea.x, y: sea.y + 240 };
  expect((await run(page, [{ name: 'project.save' }])).ok).toBe(true);
  expect((await run(page, [{ name: 'project.open', args: { projectId: parentId } }])).ok).toBe(true);
  await editorOpen(page, parentId);
  // The pushed island is on the parent as it opens.
  expect(await page.evaluate(([x, y]) => window.__wwEditor!.editor.raster.get('land')!.sample(x, y), [island.x, island.y] as const)).toBeGreaterThan(100);
  const p2 = { x: rect.x + sea2Child.x / 2, y: rect.y + sea2Child.y / 2 };
  expect((await run(page, [{ name: 'stroke', args: { layerId: 'land', points: [{ x: p2.x - 20, y: p2.y }, { x: p2.x + 20, y: p2.y }], size: 30, hardness: 1 } }])).ok).toBe(true);
  expect((await run(page, [{ name: 'project.save' }])).ok).toBe(true);
  expect((await run(page, [{ name: 'project.open', args: { projectId: childId } }])).ok).toBe(true);
  await editorOpen(page, childId);
  await expect.poll(() => history(page), { timeout: 30_000 }).toContain('Updated from E2E Kingdom');
  expect(await page.evaluate(([x, y]) => window.__wwEditor!.editor.raster.get('land')!.sample(x, y), [sea2Child.x, sea2Child.y] as const)).toBeGreaterThan(100);

  // --- Clash: both maps change the same spot; the save asks; keep the parent's version.
  const spot = { x: sea2Child.x, y: sea2Child.y };
  expect((await stroke(page, spot, 'sea')).ok).toBe(true);
  const pp = { x: rect.x + spot.x / 2, y: rect.y + spot.y / 2 };
  // Save the child with push-up OFF (so the erase stays here), then change the same spot on the
  // parent. Reopening the child keeps its own version (flow-down never overwrites an edit).
  expect((await run(page, [{ name: 'parent.setPushUp', args: { on: false } }, { name: 'project.save' }])).ok).toBe(true);
  expect((await run(page, [{ name: 'project.open', args: { projectId: parentId } }])).ok).toBe(true);
  await editorOpen(page, parentId);
  expect((await run(page, [{ name: 'stroke', args: { layerId: 'land', points: [{ x: pp.x - 30, y: pp.y + 5 }, { x: pp.x + 30, y: pp.y + 5 }], size: 40, hardness: 1 } }, { name: 'project.save' }])).ok).toBe(true);
  expect((await run(page, [{ name: 'project.open', args: { projectId: childId } }])).ok).toBe(true);
  await editorOpen(page, childId);
  const clashPlan = (await run(page, [{ name: 'parent.pushPlan' }])).results[0].result;
  expect(clashPlan.clashes.length).toBeGreaterThan(0);
  // The dialog: Map menu > Push to parent…
  await page.getByTestId('map-menu').click();
  await expect(page.getByTestId('parent-sync-auto')).toHaveAttribute('aria-checked', 'false');
  await page.getByTestId('parent-sync-push').click();
  const dialog = page.getByTestId('parent-sync-dialog');
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByTestId('parent-sync-clash').first()).toBeVisible();
  await page.screenshot({ path: 'results-d/part-of-world-clash.png' });
  for (const b of await dialog.getByTestId('parent-sync-keep-parent').all()) await b.click();
  await dialog.getByTestId('parent-sync-always').check();
  await dialog.getByTestId('parent-sync-apply').click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  expect((await history(page)).at(-1)).toBe("Kept E2E Kingdom's version");
  expect(await page.evaluate(() => window.__wwEditor!.editor.doc.parent?.pushUp)).toBe(true);
});
