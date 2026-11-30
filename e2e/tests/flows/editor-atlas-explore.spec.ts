import '../perf/perf'; // window.__wwEditor typing
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Exploration pass over every atlas tool (AU6), not a gate: runs only with EXPLORE_DIR set.
 * For each tool on the rail - picked by clicking its button, as the DM would - it clicks, drags,
 * double-clicks, presses Enter and Esc on the canvas, first on an all-sea map and then on one with
 * a generated landmass, and records whether anything changed (undo history), what the editor said
 * (notice), console errors, the options panel text and a screenshot.
 *
 *   $env:EXPLORE_DIR='<dir>'; npx playwright test tests/flows/editor-atlas-explore.spec.ts --project=flows */

const OUT = process.env.EXPLORE_DIR;

type Batch = { ok: boolean; results: Array<{ name: string; ok: boolean; result?: any; error?: string }>; error?: string };
const run = async (page: Page, commands: Array<{ name: string; args?: unknown }>) => {
  const res = (await page.evaluate((c) => (window as any).worldwatcher.automation.command(c), commands)) as Batch;
  expect(res.ok, JSON.stringify(res).slice(0, 2000)).toBe(true);
  return res.results.map((r) => r.result);
};

interface Row {
  pass: string;
  tool: string;
  label: string;
  layerBefore: string | null;
  layerAfter: string | null;
  steps: string[];
  notices: string[];
  errors: string[];
  options: string;
  dialogs: string[];
  ms: number;
}

test.skip(!OUT, 'exploration only: set EXPLORE_DIR');

for (const pass of ['sea', 'land'] as const) test(`explore every atlas tool: ${pass}`, async ({ page, scratch }) => {
  test.setTimeout(2_400_000);
  fs.mkdirSync(OUT!, { recursive: true });
  let errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text().slice(0, 300)}`);
  });
  await page.addInitScript(() => {
    localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed' }, version: 1 }));
  });
  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 20_000 });
  const rows: Row[] = [];

  {
    const [p] = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: `E2E Explore ${pass}`, mode: 'atlas' } }]);
    scratch.track('map-projects', p.projectId);
    await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 60_000 });
    await page.waitForTimeout(500);
    if (pass === 'land') await run(page, [{ name: 'landmass.generate', args: { pattern: 'continent', seed: 7 } }]);
    await run(page, [{ name: 'camera.fit', args: {} }]);
    await page.screenshot({ path: path.join(OUT!, `${pass}-00-start.png`) });
    errors = [];

    const rail = page.getByRole('navigation', { name: 'Tools' });
    // AU7: categories on the rail, each category's tools in the options strip.
    const ids: string[] = [];
    const catIds = await rail.locator('[data-testid^="toolcat-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!));
    for (const c of catIds) {
      await rail.getByTestId(c).click();
      ids.push(...(await page.getByTestId('tool-strip').locator('[data-testid^="tool-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.slice(5)))));
    }
    let n = 0;
    for (const id of ids) {
      if (id === 'asset-browser' || id === 'landmass-wizard') continue;
      n++;
      const t0 = Date.now();
      errors = [];
      const notices: string[] = [];
      const dialogs: string[] = [];
      const noticeOf = () => page.evaluate(() => window.__wwEditor!.editor.notice ?? null);
      let lastNotice = (await noticeOf())?.id ?? 0;
      const grabNotice = async () => {
        const nn = await noticeOf();
        if (nn && nn.id !== lastNotice) {
          lastNotice = nn.id;
          notices.push(`${nn.severity}: ${nn.message}`);
        }
      };
      await page.keyboard.press('Escape');
      await page.evaluate((t) => window.__wwEditor!.editor.setTool(t), id);
      await page.getByTestId(`tool-${id}`).click({ timeout: 5_000 }); // through the strip, as the DM would
      await page.waitForTimeout(150);
      const info = await page.evaluate(() => {
        const e = window.__wwEditor!.editor;
        return { label: e.activeTool?.label ?? '?', active: e.activeToolId, layer: e.activeLayer ? `${e.activeLayer.name} (${e.activeLayer.kind})` : null, cursor: e.history.snapshot().cursor };
      });
      await grabNotice();
      const box = (await page.getByTestId('editor-canvas').boundingBox())!;
      // the asset browser docks on the right; keep clicks on the left 60%
      const at = (fx: number, fy: number) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });
      const c = at(0.35, 0.5);
      await page.mouse.move(c.x, c.y);
      await page.mouse.click(c.x, c.y);
      await page.waitForTimeout(300);
      await grabNotice();
      const a = at(0.3, 0.42);
      const b = at(0.42, 0.58);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++) await page.mouse.move(a.x + ((b.x - a.x) * i) / 8, a.y + ((b.y - a.y) * i) / 8);
      await page.mouse.up();
      await page.waitForTimeout(300);
      await grabNotice();
      const d = at(0.25, 0.6);
      await page.mouse.click(d.x, d.y);
      await page.mouse.dblclick(d.x + 30, d.y - 40);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(800);
      await grabNotice();
      for (const dlg of await page.getByRole('dialog').all()) if (await dlg.isVisible()) dialogs.push(((await dlg.innerText()) || '').slice(0, 200).replace(/\s+/g, ' '));
      await page.screenshot({ path: path.join(OUT!, `${pass}-${String(n).padStart(2, '0')}-${id}.png`) });
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      if (dialogs.length) await page.keyboard.press('Escape');
      await page.evaluate(() => window.__wwEditor!.editor.history.idle());
      const after = await page.evaluate(() => {
        const e = window.__wwEditor!.editor;
        const s = e.history.snapshot();
        return { cursor: s.cursor, labels: s.labels, layer: e.activeLayer ? `${e.activeLayer.name} (${e.activeLayer.kind})` : null };
      });
      const options = ((await page.getByTestId('tool-options').innerText().catch(() => '')) || '').replace(/\s+/g, ' ').slice(0, 400);
      const row: Row = {
        pass,
        tool: id,
        label: info.label,
        layerBefore: info.layer,
        layerAfter: after.layer,
        steps: after.labels.slice(info.cursor, after.cursor),
        notices,
        errors: [...new Set(errors)],
        options,
        dialogs,
        ms: Date.now() - t0,
      };
      rows.push(row);
      fs.appendFileSync(path.join(OUT!, `report-${pass}.jsonl`), JSON.stringify(row) + '\n');
    }
  }
  const lines = rows.map((r) => `${r.ms}ms ${r.pass.padEnd(4)} ${r.tool.padEnd(18)} steps=${r.steps.length ? r.steps.join(' | ') : '-'}  notices=${r.notices.join(' | ') || '-'}  errors=${r.errors.length}${r.dialogs.length ? `  dialog=${r.dialogs.join(' | ')}` : ''}  layer=${r.layerBefore} -> ${r.layerAfter}`);
  fs.writeFileSync(path.join(OUT!, `report-${pass}.txt`), lines.join('\n'));
});
