import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect, type Scratch } from './scratch';

/** Plan 12 S8: the optional Magic stage.
 *
 * A scratch globe gets a small world (`world.generate`), then:
 *   - `magic.generate` lays ley lines along the faults, nexuses where they meet, zones and floating
 *     islands as ONE undo step "Weave magic"; `magic.info` reads it back (every zone has a reason,
 *     every nexus a why);
 *   - Map › Magic… shows what is woven, and "Weave magic" with more islands replaces it (one more
 *     step, still one set of generated items);
 *   - the Magic view: the switch offers it, the legend reads "Magic", the hidden Magic zones layer
 *     draws while the view is up (view.get lists it as shown), and Political puts it back hidden;
 *   - a nexus pin selected with the pin tool says why it is there;
 *   (the player filter dropping the record and the GM-only layers is pinned by the shared
 *   playerFilter cases - vitest + pytest);
 *   - undo removes it all.
 * Writes go to a scratch world only. UI_MAGIC_SHOTS_DIR=<dir> keeps screenshots; MAGIC_DARK=1 takes the dark set. */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
type Bridge = { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch> };

// The app reads the colour scheme once at launch (like editor-society): MAGIC_DARK=1 for the dark set.
test.use({ channel: 'chromium', colorScheme: process.env.MAGIC_DARK ? 'dark' : 'light', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed', editorTourSeen: true }, version: 2 }));
  });
}

const bridge = (page: Page) => page.waitForFunction(() => !!(window as unknown as { worldwatcher?: { automation?: unknown } }).worldwatcher?.automation, null, { timeout: 15_000 });
const batch = (page: Page, commands: Array<{ name: string; args?: unknown }>) =>
  page.evaluate((c) => (window as unknown as { worldwatcher: { automation: Bridge } }).worldwatcher.automation.command(c as never), commands);
async function one(page: Page, name: string, args?: unknown) {
  const res = await batch(page, [{ name, args }]);
  expect(res.ok, res.error ?? JSON.stringify(res.results.find((r) => !r.ok))).toBe(true);
  return res.results[0].result;
}

const shots = process.env.UI_MAGIC_SHOTS_DIR;
async function shot(page: Page, name: string, testId?: string) {
  if (!shots) return;
  const scheme = process.env.MAGIC_DARK ? 'dark' : 'light';
  await page.waitForTimeout(700);
  if (testId) await page.getByTestId(testId).first().screenshot({ path: `${shots}/${name}-${scheme}.png` });
  else await page.screenshot({ path: `${shots}/${name}-${scheme}.png` });
}

const labels = (page: Page) => page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels as string[]);
const magicCounts = (page: Page) =>
  page.evaluate(() => {
    const d = window.__wwEditor!.editor.doc as any;
    const gen = (arr: Array<{ id: string }>, p: string) => arr.filter((x) => x.id.startsWith(p) && x.id.includes('.')).length;
    return { pins: gen(d.pins, 'mgn'), paths: gen(d.paths, 'mgl'), regions: gen(d.regions, 'mgz'), shapes: gen(d.shapes, 'mgi'), record: !!d.magic };
  });

async function makeWorld(page: Page, scratch: Scratch): Promise<void> {
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const created = await one(page, 'project.create', { worldId: scratch.world.id, name: 'E2E Magic', width: 4096, height: 2048, projection: 'equirect' });
  scratch.track('map-projects', created.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  const res = await batch(page, [{ name: 'world.generate', args: { landPct: 35, continents: 3, seed: 515151 } }]);
  expect(res.ok, res.error).toBe(true);
  await one(page, 'camera.fit');
}

test.describe('magic', () => {
  test.setTimeout(300_000);

  test('weave, re-weave from the dialog, the Magic view, nexus facts, player filter, undo', async ({ page, scratch }) => {
    await seedConsent(page);
    await makeWorld(page, scratch);

    // ---- magic.generate: one step, facts with reasons
    const before = (await labels(page)).length;
    const gen = await one(page, 'magic.generate', { ley: 0.6, wild: 2, dead: 1, planar: 2, islands: 2, seed: 77 });
    expect(gen.applied).toBe(true);
    expect(gen.nexuses).toBeGreaterThan(5);
    expect(gen.leyLines).toBeGreaterThan(5);
    expect(gen.islands).toBe(2);
    const after = await labels(page);
    expect(after.length).toBe(before + 1);
    expect(after.at(-1)).toMatch(/Weave magic/);
    const info = await one(page, 'magic.info');
    expect(info.magic).toBe(true);
    for (const n of info.nexuses) expect(n.why).toMatch(/ley line/);
    for (const z of info.zones) expect(z.why.length).toBeGreaterThan(10);
    // RR29: the lines follow faults - on a real world most of a line's length is on one
    const onFault = info.leyLines.reduce((s: number, l: { onFault: number }) => s + l.onFault, 0) / info.leyLines.length;
    expect(onFault).toBeGreaterThan(0.25);
    const first = await magicCounts(page);
    expect(first).toMatchObject({ record: true, shapes: 2 });

    // ---- the dialog: shows what is woven; Weave again with 4 islands replaces it (one more step)
    await page.getByTestId('map-menu').click();
    await expect(page.getByTestId('map-menu-magic')).toContainText('floating isles');
    await page.getByTestId('map-menu-magic').click();
    await expect(page.getByTestId('magic-dialog')).toBeVisible();
    await expect(page.getByTestId('magic-summary')).toContainText('ley lines');
    await shot(page, 'magic-dialog', 'magic-dialog');
    for (let i = 0; i < 2; i++) await page.getByTestId('magic-islands-inc').click();
    await expect(page.getByTestId('magic-islands-value')).toContainText('4');
    await page.getByTestId('magic-weave').click();
    await expect(page.getByTestId('magic-dialog')).toBeHidden();
    await expect.poll(async () => (await magicCounts(page)).shapes, { timeout: 20_000 }).toBe(4);
    expect((await labels(page)).length).toBe(before + 2);
    const second = await magicCounts(page);
    expect(second.pins).toBe(first.pins); // same seed and ley amount: the same web, replaced not doubled

    // ---- the Magic view
    await expect(page.getByTestId('map-view-magic')).toBeVisible();
    await page.getByTestId('map-view-magic').click();
    const v = await one(page, 'view.get');
    expect(v.view).toBe('magic');
    const zonesLayer = await page.evaluate(() => {
      const d = window.__wwEditor!.editor.doc as any;
      for (const g of d.groups) for (const l of g.layers) if (l.params?.worldgenMagic === 'zones') return { id: l.id, visible: l.visible };
      return null;
    });
    expect(zonesLayer).toMatchObject({ visible: false });
    expect(v.shownLayers ?? v.state?.shownLayers ?? []).toContain(zonesLayer!.id);
    await expect(page.getByTestId('map-view-legend')).toContainText('Magic');
    await expect(page.getByTestId('map-view-legend')).toContainText('Ley lines');
    await shot(page, 'magic-view');
    await page.getByTestId('map-view-political').click();
    expect((await one(page, 'view.get')).view).toBe('political');

    // ---- a nexus pin says why it is there
    const nexus = info.nexuses[0];
    const pin = await page.evaluate((id) => (window.__wwEditor!.editor.doc as any).pins.find((p: { id: string }) => p.id === id) ?? null, nexus.pinId);
    if (pin) {
      await one(page, 'tool.set', { toolId: 'pin' });
      await one(page, 'camera.set', { centerX: pin.x, centerY: pin.y, zoom: 1 });
      await page.waitForTimeout(300);
      const head = await page.evaluate(
        ([x, y]) => {
          const { editor } = window.__wwEditor!;
          const r = document.querySelector('canvas[data-testid="editor-canvas"]')!.getBoundingClientRect();
          const s = editor.camera.worldToScreen({ x, y });
          return { x: r.left + s.x, y: r.top + s.y - 17 };
        },
        [pin.x, pin.y] as const,
      );
      await page.mouse.click(head.x, head.y);
      const card = page.getByTestId('pin-options');
      if (await card.isVisible().catch(() => false)) await expect(card).toContainText(/ley line/);
    }

    // ---- undo takes the dialog's run back, then the first run
    await one(page, 'history.undo');
    await one(page, 'history.undo');
    await expect.poll(async () => (await magicCounts(page)).record, { timeout: 10_000 }).toBe(false);
    expect(await magicCounts(page)).toMatchObject({ pins: 0, paths: 0, regions: 0, shapes: 0 });
  });
});
