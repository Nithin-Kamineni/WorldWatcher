import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect, type Scratch } from './scratch';
import { openInspectorTab } from './editorUi';

/** Plan 12 S6: People and kingdoms, the UI.
 *
 * 1. A scratch globe gets a small world (`world.generate`), then Map › People and kingdoms… opens
 *    the dialog (six controls at rest, More ▸ for the rest); 3 kingdoms, "Settle the world": the
 *    progress card finishes, kingdoms (level 'kingdom'), settlement pins and roads exist, generated
 *    factions landed in the scratch campaign, and ONE undo takes all of it away. Redo, then
 *    `kingdoms.generate {count: 4}` re-makes the kingdoms and keeps the settlements. A generated
 *    settlement pin, selected with the pin tool, shows why it is there (its S7 town card); the
 *    Kingdoms layer's details card has its Fill / Border / Domain switches.
 * 2. The New map screen: World's People group is Off by default, turns on, and the preview's
 *    Kingdoms tab draws the people engine's kingdoms.
 *
 * Writes go to a scratch world only (its delete cascades to the maps and the factions).
 * PEOPLE_SHOTS_DIR=<dir> keeps screenshots; PEOPLE_DARK=1 takes them in the dark theme. */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
type Bridge = { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch> };

const DARK = !!process.env.PEOPLE_DARK;
test.use({ channel: 'chromium', colorScheme: DARK ? 'dark' : 'light', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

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

const shots = process.env.PEOPLE_SHOTS_DIR;
const suffix = DARK ? '-dark' : '';
async function shot(page: Page, name: string, opts: { wait?: number; clip?: { x: number; y: number; width: number; height: number } } = {}) {
  if (!shots) return;
  await page.waitForTimeout(opts.wait ?? 800);
  await page.screenshot({ path: `${shots}/${name}${suffix}.png`, ...(opts.clip ? { clip: opts.clip } : {}) });
}
async function shotOf(page: Page, testId: string, name: string) {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.getByTestId(testId).screenshot({ path: `${shots}/${name}${suffix}.png` });
}

const labels = (page: Page) => page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels as string[]);

/** Generated items by id prefix (applyPeople.ts PREFIX). */
const generated = (page: Page) =>
  page.evaluate(() => {
    const doc = window.__wwEditor!.editor.doc as { regions: Array<{ id: string; level?: string }>; pins: Array<{ id: string }>; paths: Array<{ id: string }> };
    const gen = (id: string, p: string) => id.startsWith(p) && id.includes('.');
    return {
      kingdoms: doc.regions.filter((r) => gen(r.id, 'ppk') && r.level === 'kingdom').length,
      provinces: doc.regions.filter((r) => gen(r.id, 'ppv')).length,
      settlements: doc.pins.filter((p) => gen(p.id, 'pps')).map((p) => p.id),
      roads: doc.paths.filter((p) => gen(p.id, 'ppr')).length,
    };
  });

async function openPeopleDialog(page: Page) {
  await page.getByTestId('map-menu').click();
  await page.getByTestId('map-menu-people').click();
  await expect(page.getByTestId('people-dialog')).toBeVisible();
}

async function makeWorld(page: Page, scratch: Scratch): Promise<string> {
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const created = await one(page, 'project.create', { worldId: scratch.world.id, name: 'E2E People', width: 4096, height: 2048, projection: 'equirect' });
  scratch.track('map-projects', created.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  const res = await batch(page, [{ name: 'world.generate', args: { landPct: 35, continents: 3, seed: 515151 } }]);
  expect(res.ok, res.error).toBe(true);
  await one(page, 'camera.fit');
  return created.projectId as string;
}

test.describe('people and kingdoms', () => {
  test.setTimeout(300_000);

  test('dialog: settle 3 kingdoms in one undo step, re-make kingdoms only, pin facts, layer details', async ({ page, scratch }) => {
    await seedConsent(page);
    await makeWorld(page, scratch);

    // --- the dialog: six controls at rest, a world with climate needs no hint
    await openPeopleDialog(page);
    const dlg = page.getByTestId('people-dialog');
    for (const id of ['people-kingdoms', 'people-provinces', 'people-settlements', 'people-cultures', 'people-landmarks', 'people-landmark-tier', 'people-more', 'people-settle']) await expect(dlg.getByTestId(id).first()).toBeAttached();
    await expect(dlg.getByTestId('people-hint')).toHaveCount(0);
    await expect(dlg.getByTestId('people-summary')).toHaveCount(0);
    await expect(dlg.getByTestId('people-kingdoms-value')).toHaveAttribute('data-auto', 'true');
    // − leaves Auto at 4 (from 5), − again = 3
    await dlg.getByTestId('people-kingdoms-dec').click();
    await dlg.getByTestId('people-kingdoms-dec').click();
    await expect(dlg.getByTestId('people-kingdoms-value')).toHaveText('3');
    await shotOf(page, 'people-dialog', 'people-01-dialog');
    await dlg.getByTestId('people-more').click();
    await expect(dlg.getByTestId('people-more-panel')).toBeVisible();
    await expect(dlg.getByTestId('people-area-selection')).toBeDisabled(); // nothing selected
    await shotOf(page, 'people-dialog', 'people-02-dialog-more');
    await dlg.getByTestId('people-only').click();
    for (const id of ['kingdoms', 'settlements', 'roads', 'landmarks', 'cultures', 'labels']) await expect(page.getByTestId(`people-only-${id}`)).toBeVisible();
    await shot(page, 'people-03-only-menu');
    await page.keyboard.press('Escape');

    // --- Settle the world: the progress card follows it, one undo step
    const before = (await labels(page)).length;
    await dlg.getByTestId('people-settle').click();
    await expect(dlg).toBeHidden();
    const card = page.getByTestId('worldgen-progress');
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card).toHaveAttribute('data-state', 'done', { timeout: 120_000 });
    await expect.poll(() => labels(page), { timeout: 30_000 }).toContain('Settle the world');
    await page.evaluate(() => window.__wwEditor!.editor.idle());
    expect((await labels(page)).length).toBe(before + 1);

    const info = await one(page, 'people.info');
    expect(info.settled).toBe(true);
    expect(info.kingdoms.length).toBe(3);
    const g = await generated(page);
    expect(g.kingdoms).toBeGreaterThanOrEqual(3);
    expect(g.settlements.length).toBeGreaterThan(3);
    expect(g.roads).toBeGreaterThan(0);
    // generated factions went into the scratch campaign (the world's only one)
    expect(info.kingdoms.filter((k: { factionId?: string }) => !!k.factionId).length).toBe(3);
    const factions = await scratch.api('GET', `/factions?campaign_id=${scratch.campaign.id}`).catch(() => null);
    if (factions) {
      const rows = Array.isArray(factions) ? factions : (factions.items ?? []);
      expect(rows.length).toBeGreaterThanOrEqual(3);
    }
    await one(page, 'tool.set', { toolId: 'pan' });
    await shot(page, 'people-04-settled', { wait: 2500 });

    // the Map menu now says what is there
    await page.getByTestId('map-menu').click();
    await expect(page.getByTestId('map-menu-people')).toContainText('3 kingdoms');
    await page.keyboard.press('Escape');

    // --- ONE undo takes everything away; redo brings it back
    await one(page, 'history.undo');
    const gone = await generated(page);
    expect(gone).toEqual({ kingdoms: 0, provinces: 0, settlements: [], roads: 0 });
    expect((await one(page, 'people.info')).settled).toBe(false);
    await one(page, 'history.redo');
    const back = await generated(page);
    expect(back.settlements).toEqual(g.settlements);

    // --- kingdoms only: 4 kingdoms, the very same settlements
    await one(page, 'kingdoms.generate', { count: 4 });
    const k4 = await generated(page);
    expect((await one(page, 'people.info')).kingdoms.length).toBe(4);
    expect(k4.settlements).toEqual(g.settlements);

    // --- the dialog shows the summary now
    await openPeopleDialog(page);
    await expect(page.getByTestId('people-summary')).toContainText('4 kingdoms');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('people-dialog')).toBeHidden();

    // --- a generated settlement pin says why it is there
    const capitalPin = await page.evaluate(() => {
      const doc = window.__wwEditor!.editor.doc as { pins: Array<{ id: string; x: number; y: number }>; people?: { settlements: Array<{ pinId: string; tier: string }> } };
      const cap = doc.people!.settlements.find((s) => s.tier === 'capital') ?? doc.people!.settlements[0];
      return doc.pins.find((p) => p.id === cap.pinId)!;
    });
    await one(page, 'tool.set', { toolId: 'pin' });
    await one(page, 'camera.set', { centerX: capitalPin.x, centerY: capitalPin.y, zoom: 1 });
    await page.waitForTimeout(300);
    const head = await page.evaluate(
      ([x, y]) => {
        const { editor } = window.__wwEditor!;
        const r = document.querySelector('canvas[data-testid="editor-canvas"]')!.getBoundingClientRect();
        const s = editor.camera.worldToScreen({ x, y });
        return { x: r.left + s.x, y: r.top + s.y - 17 };
      },
      [capitalPin.x, capitalPin.y] as const,
    );
    await page.mouse.click(head.x, head.y);
    // S7: a settlement's facts are its town card now (pin-people-facts stays for strongholds /
    // landmarks / lairs / ruins).
    const facts = page.getByTestId('town-card');
    await expect(facts).toBeVisible();
    await expect(facts).toContainText(/Capital|City|Town|Village/);
    await expect(page.getByTestId('town-generated')).toBeVisible();
    await shotOf(page, 'pin-selection', 'people-05-pin-card');
    await page.mouse.move(head.x, head.y + 1);
    await page.mouse.move(head.x, head.y);
    if (await page.getByTestId('pin-preview-generated').isVisible().catch(() => false)) await shot(page, 'people-06-pin-hover');

    // --- the Kingdoms layer's details: Fill / Border / Domain
    await page.keyboard.press('Escape');
    await openInspectorTab(page, 'layers');
    const kingdomsLayer = await page.evaluate(() => {
      const ed = window.__wwEditor!.editor;
      return (ed.doc.groups as Array<{ layers: Array<{ id: string; params: Record<string, unknown> }> }>).flatMap((x) => x.layers).find((l) => l.params.worldgenPeople === 'kingdoms')!.id;
    });
    await page.getByTestId(`layer-${kingdomsLayer}`).click();
    await expect(page.getByTestId('region-layer-controls')).toBeVisible();
    const steps = (await labels(page)).length;
    await page.getByTestId('region-layer-fill').click();
    await expect.poll(() => page.evaluate((id) => (window.__wwEditor!.editor.doc.groups as Array<{ layers: Array<{ id: string; params: Record<string, unknown> }> }>).flatMap((x) => x.layers).find((l) => l.id === id)!.params.fill, kingdomsLayer)).toBe(false);
    expect((await labels(page)).length).toBe(steps + 1);
    await shotOf(page, 'layer-details', 'people-07-layer-details');
    await one(page, 'history.undo');
  });

  test('new map: People is off by default, turns on, the Kingdoms preview is the people engine', async ({ page, scratch }) => {
    await seedConsent(page);
    await page.goto(scratch.worldUrl('/atlas'));
    await page.getByTestId('atlas-new-map').first().click();
    await expect(page.getByTestId('new-map-dialog')).toBeVisible();
    await expect(page.getByTestId('new-map-kind-world')).toHaveAttribute('aria-current', 'true');
    const group = page.getByTestId('new-map-group-people');
    await expect(group).toContainText('Off');
    await group.click();
    await page.getByTestId('new-map-people-on').check();
    await expect(page.getByTestId('new-map-people-kingdoms-value')).toHaveAttribute('data-auto', 'true');
    await page.getByTestId('new-map-people-kingdoms-dec').click(); // 4
    await page.getByTestId('new-map-preview-tab-kingdoms').click();
    const preview = page.getByTestId('new-map-preview');
    await expect.poll(async () => Number((await preview.getAttribute('data-kingdoms')) || 0), { timeout: 30_000 }).toBe(4);
    await expect(page.getByTestId('new-map-kingdoms-legend')).toBeVisible();
    await page.getByTestId('new-map-preview-flat').click();
    await shot(page, 'people-08-new-map', { wait: 1200 });
    // closed, the group says its values
    await group.click();
    await expect(group).toContainText('4 kingdoms · 3 languages');
  });
});
