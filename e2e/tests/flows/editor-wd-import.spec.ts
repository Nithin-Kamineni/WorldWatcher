import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { API_URL } from '../../env';
import { test, expect } from './scratch';

/** `.wonderdraft_map` import (ED8, Q6): the Atlas page's "Import Wonderdraft map" dialog imports
 * the user's rich backup map (one click from the found-maps list), shows the report, opens the
 * project in the editor; everything renders (every renderer settled), land covers WD's fraction,
 * the 24 symbols and the label are there; an edit + undo leaves the document as imported, and a
 * reload gives the same document. Skipped when the backup isn't on this PC. Scratch world. */

const FIXTURE = 'backup_1795892015'; // the listing's `name` (no extension)

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

async function seedConsent(page: Page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('worldwatcher-editor-ui'))
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
}

async function settleAll(page: Page) {
  await page.evaluate(async () => {
    const sc = window.__wwEditor!.scene;
    await sc.fieldSettled();
    await sc.look?.settled();
    await Promise.all([sc.texturePaint.settled(), sc.objects.settled(), sc.paths.settled(), sc.shapes.settled(), sc.regions.settled(), sc.labels.settled(), sc.overlays.settled(), sc.grid.settled(), sc.trace.settled(), sc.pins?.settled?.()]);
  });
}

/** The document minus what changes on its own (nothing should, but keep it explicit). */
const docJson = (page: Page) =>
  page.evaluate(() => {
    const ed = window.__wwEditor!.editor;
    // raster.tiles is the save index (order and the deflate bytes are the saver's business):
    // compare the tile CONTENT through each store's checksum instead.
    const stores = [...ed.raster.entries()].filter(([, st]) => st.tileCount > 0).map(([id, st]) => `${id}:${st.tileCount}:${st.checksum()}`).sort();
    return JSON.stringify({ ...ed.doc, raster: { ...ed.doc.raster, tiles: null }, stores });
  });

test('wonderdraft import: dialog -> report -> editor renders the map; undo + reload keep it', async ({ page, scratch }) => {
  test.setTimeout(240_000);
  const found = (await (await fetch(`${API_URL}/wonderdraft/maps`)).json()) as Array<{ name: string; path: string }>;
  test.skip(!found.some((m) => m.name === FIXTURE), `${FIXTURE} is not in Wonderdraft's maps folder on this PC`);

  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await page.getByTestId('atlas-import-wd').click();
  const dialog = page.getByTestId('wd-import-dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator(`[data-testid="wd-found-map"][data-name="${FIXTURE}"]`).click();
  await expect(page.getByTestId('wd-name')).toHaveValue('backup 1795892015');
  await page.getByTestId('wd-name').fill('E2E Highcastle');
  await page.getByTestId('wd-import').click();
  await expect(page.getByTestId('wd-report')).toBeVisible({ timeout: 120_000 });
  const open = page.getByTestId('wd-open');
  const projectId = (await open.getAttribute('data-project-id'))!;
  scratch.track('map-projects', projectId);

  // The summary card and the report: every category, the unknown parts listed.
  await expect(page.getByTestId('wd-summary')).toContainText('of 24 symbols matched');
  for (const cat of ['land', 'freshwater', 'ground', 'symbols', 'territories', 'labels', 'grid', 'frame', 'theme', 'fonts'])
    await expect(page.locator(`[data-testid="wd-report-category"][data-category="${cat}"]`)).toHaveCount(1);
  await expect(page.getByTestId('wd-unknown')).toContainText('mask.G');
  await page.screenshot({ path: 'results-d/wd-import-report.png' });

  // The stored report + the original file.
  const row = await (await fetch(`${API_URL}/map-projects/${projectId}`)).json();
  const wd = row.document.raw.wonderdraft;
  expect(wd.onMissing).toBe('substitute');
  expect(wd.summary.symbolsMatched + wd.summary.symbolsSubstituted + wd.summary.symbolsPlaceholder).toBe(24);
  expect(wd.source.assetId).toBeTruthy();

  await open.click();
  await expect.poll(() => page.evaluate((id) => !!window.__wwEditor?.ready && window.__wwEditor.editor.projectId === id, projectId), { timeout: 60_000 }).toBe(true);
  await settleAll(page);

  const facts = await page.evaluate(() => {
    const ed = window.__wwEditor!.editor;
    const land = ed.raster.get('land')!;
    let landPx = 0;
    for (const [, t] of land.entries()) for (let i = 0; i < t.length; i++) if (t[i] >= 128) landPx++;
    const objects = Object.values(ed.doc.objects as Record<string, unknown[]>).reduce((n, list) => n + list.length, 0);
    return {
      width: ed.doc.canvas.width,
      height: ed.doc.canvas.height,
      landFraction: landPx / (land.maskWidth * land.maskHeight),
      objects,
      stampLayers: Object.keys(ed.doc.objects).length,
      labels: ed.doc.labels.map((l: { text: string }) => l.text),
      regions: ed.doc.regions.length,
      grid: ed.doc.canvas.grid.kind,
      frame: ed.doc.overlays.filter((o: { kind: string }) => o.kind === 'frame').length,
      freshwater: ed.raster.get('freshwater')?.tileCount ?? 0,
    };
  });
  expect(facts).toMatchObject({ width: 4096, height: 2048, objects: 24, regions: 1, grid: 'hex', frame: 1 });
  expect(facts.stampLayers).toBeGreaterThanOrEqual(1);
  expect(facts.labels).toEqual(['HighcastleENTER']);
  expect(facts.landFraction).toBeGreaterThan(0.54);
  expect(facts.landFraction).toBeLessThan(0.58);
  expect(facts.freshwater).toBeGreaterThan(0);

  // It actually drew: land and sea differ on screen.
  await page.screenshot({ path: 'results-d/wd-import-editor.png' });

  // ---- Plan/11 UI4 (W15): the substituted stamps are findable, and settling one takes it off
  // the report. The fixture may have none (every symbol matched), in which case the switch is
  // disabled and says so - which is also the thing to prove.
  await page.getByTestId('map-menu').click();
  await page.getByTestId('map-menu-import-report').click();
  const report = page.getByTestId('wd-import-report');
  await expect(report).toBeVisible();
  const left = report.getByTestId('wd-substitutes-left');
  const switchInput = report.getByTestId('wd-highlight-substitutes').locator('input');
  const subs = (await page.evaluate(() => window.worldwatcher!.automation!.command([{ name: 'wonderdraft.substitutes', args: {} }]))) as {
    results: Array<{ result: { total: number; onMap: number; substitutes: Array<{ objectId: string; original: string }> } }>;
  };
  const info = subs.results[0].result;
  if (info.total === 0) {
    await expect(left).toHaveText('All settled.');
    await expect(switchInput).toBeDisabled();
    await page.getByRole('button', { name: 'Close' }).click();
  } else {
    await expect(left).toContainText(`${info.total} still to check`);
    await switchInput.check();
    expect(await page.evaluate(() => window.__wwEditor!.scene.app !== null)).toBe(true);
    await page.getByRole('button', { name: 'Close' }).click();
    // Keep one: the count falls by one, in a single undo step that undo puts back.
    const victim = info.substitutes[0];
    await page.evaluate((id) => window.worldwatcher!.automation!.command([{ name: 'wonderdraft.resolveSubstitute', args: { objectId: id } }]), victim.objectId);
    await expect
      .poll(async () => ((await page.evaluate(() => window.worldwatcher!.automation!.command([{ name: 'wonderdraft.substitutes', args: {} }]))) as typeof subs).results[0].result.total)
      .toBe(info.total - 1);
    await page.evaluate(() => window.worldwatcher!.automation!.command([{ name: 'history.undo' }]));
    await expect
      .poll(async () => ((await page.evaluate(() => window.worldwatcher!.automation!.command([{ name: 'wonderdraft.substitutes', args: {} }]))) as typeof subs).results[0].result.total)
      .toBe(info.total);
    // The selection card names the Wonderdraft texture it stood in for.
    await page.evaluate((id) => {
      const ed = window.__wwEditor!.editor;
      ed.setTool('select');
      return window.worldwatcher!.automation!.command([{ name: 'select.set', args: { ids: [id] } }]);
    }, victim.objectId);
    await expect(page.getByTestId('object-substituted')).toContainText('Substituted for');
    await expect(page.getByTestId('object-substituted-keep')).toBeVisible();
  }

  // An edit + undo leaves the imported document; a reload gives the same document.
  const imported = await docJson(page);
  const res = await page.evaluate(() => window.worldwatcher!.automation!.command([{ name: 'layer.add', args: { kind: 'stamps', name: 'Scratch' } }]));
  expect(res.ok).toBe(true);
  expect(await docJson(page)).not.toBe(imported);
  await page.evaluate(() => window.worldwatcher!.automation!.command([{ name: 'history.undo' }]));
  expect(await docJson(page)).toBe(imported);
  await page.evaluate(() => window.worldwatcher!.automation!.command([{ name: 'project.save' }]));
  await page.reload();
  await expect.poll(() => page.evaluate((id) => !!window.__wwEditor?.ready && window.__wwEditor.editor.projectId === id, projectId), { timeout: 60_000 }).toBe(true);
  expect(await docJson(page)).toBe(imported);
});
