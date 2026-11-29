import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** The AI automation bridge (Phase 1b) through its browser fallback, `window.worldwatcher.automation`
 * - the same renderer code path the desktop shell's HTTP server calls over IPC. Writes go to a
 * scratch world. */

type Batch = { ok: boolean; steps: number; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
type AutomationApi = {
  schema(): Promise<any>;
  command(commands: Array<{ name: string; args?: unknown }>, opts?: { label?: string }): Promise<Batch>;
  document(select?: string[] | string): Promise<Record<string, any>>;
};
declare global {
  interface Window {
    worldwatcher?: { automation?: AutomationApi };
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
const run = (page: Page, commands: Array<{ name: string; args?: unknown }>, label?: string) =>
  page.evaluate(([c, l]) => window.worldwatcher!.automation!.command(c as never, l ? { label: l as string } : undefined), [commands, label] as const);
const query = (page: Page, select: string[]) => page.evaluate((s) => window.worldwatcher!.automation!.document(s), select);

/** A blob of points around (cx, cy) - a scripted "landmass" stroke. */
function blob(cx: number, cy: number, r: number, n = 48) {
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    const k = 1 + 0.25 * Math.sin(a * 3);
    return { x: cx + Math.cos(a) * r * k, y: cy + Math.sin(a) * r * 0.6 * k };
  });
}

test('automation: create -> layer + strokes as one undo step -> query -> save -> reload persists', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const schema = await page.evaluate(() => window.worldwatcher!.automation!.schema());
  const names = schema.commands.map((c: { name: string }) => c.name);
  expect(names).toEqual(expect.arrayContaining(['project.create', 'layer.add', 'stroke', 'history.undo', 'project.save', 'app.navigate']));

  // Validation happens before anything runs.
  await expect(run(page, [{ name: 'stroke', args: { points: [] } }])).rejects.toThrow(/nothing was run/);

  // project.create navigates and resolves only once the editor is drawing.
  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Automated Isle', width: 4096, height: 2048 } }]);
  const projectId = created.results[0].result.projectId as string;
  scratch.track('map-projects', projectId);
  await expect(page).toHaveURL(/\/editor\/e2e-automated-isle$/);
  expect((await query(page, ['project', 'editorOpen'])).project.id).toBe(projectId);

  // One batch: a forest layer, a landmass on land, a forest patch on the new layer.
  const res = await run(page, [
    { name: 'stroke', args: { layerId: 'land', points: blob(2048, 1024, 900), size: 600, hardness: 0.8 } },
    { name: 'layer.add', args: { kind: 'colourPaint', name: 'Forest', params: { colour: '#2f5d34' } } },
    { name: 'stroke', args: { points: blob(1800, 1000, 250), size: 300 } },
  ]);
  expect(res).toMatchObject({ ok: true, steps: 1 });
  const forestId = res.results[1].result.layerId as string;

  let doc = await query(page, ['layers', 'history', 'activeLayerId', 'save']);
  const tiles = (id: string) => (doc.layers as Array<{ id: string; tiles: number }>).find((l) => l.id === id)?.tiles ?? 0;
  expect(tiles('land')).toBeGreaterThan(0);
  expect(tiles(forestId)).toBeGreaterThan(0);
  expect(doc.activeLayerId).toBe(forestId);
  expect(doc.history.labels).toHaveLength(1);
  expect(doc.history.labels[0]).toMatch(/\(via automation\)$/);
  expect(doc.history.sources).toEqual(['automation']);
  // The history UI shows it like any other step.
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();

  // Undo removes the whole batch at once.
  await run(page, [{ name: 'history.undo' }]);
  doc = await query(page, ['layers', 'history']);
  expect((doc.layers as Array<{ id: string }>).some((l) => l.id === forestId)).toBe(false);
  expect(tiles('land')).toBe(0);
  await run(page, [{ name: 'history.redo' }]);
  doc = await query(page, ['layers', 'save']);
  expect(tiles(forestId)).toBeGreaterThan(0);

  const saved = await run(page, [{ name: 'project.save' }]);
  expect(saved.results[0].result).toMatchObject({ saved: true, status: 'saved' });
  const landSum = await page.evaluate(() => window.__wwEditor!.editor.raster.get('land')!.checksum());

  await page.reload();
  await bridge(page);
  await expect.poll(async () => (await query(page, ['editorOpen'])).editorOpen, { timeout: 30_000 }).toBe(true);
  doc = await query(page, ['layers', 'history', 'save']);
  expect((doc.layers as Array<{ name: string }>).map((l) => l.name)).toContain('Forest');
  expect(tiles(forestId)).toBeGreaterThan(0);
  expect(doc.history.labels).toEqual([]);
  expect(await page.evaluate(() => window.__wwEditor!.editor.raster.get('land')!.checksum())).toBe(landSum);

  // Navigation goes through routes/paths.ts and lands on the slugged URL.
  await run(page, [{ name: 'app.navigate', args: { to: 'atlas', worldId: scratch.world.id } }]);
  await expect(page).toHaveURL(/\/atlas$/);
  expect((await query(page, ['editorOpen'])).editorOpen).toBe(false);
});
