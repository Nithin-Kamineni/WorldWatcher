import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';

/** Phase 6 label tool (X), with the mouse and keyboard: click the map and type a label in place
 * (no dialog), place a second one and curve it from the right-click menu, double-click the first
 * to edit it in place, generate a name from the random tables tagged names:<kind>, undo -> save,
 * reload: the labels are equal. Asserts on the document and history (the label pixels belong to
 * the LabelRenderer's own flow). Writes go to a scratch world. */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
declare global {
  interface Window {
    worldwatcher?: {
      automation?: {
        command(commands: Array<{ name: string; args?: unknown }>, opts?: { label?: string }): Promise<Batch>;
        document(select?: string[] | string): Promise<Record<string, any>>;
      };
    };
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
const run = async (page: Page, commands: Array<{ name: string; args?: unknown }>) => {
  const res = await page.evaluate((c) => window.worldwatcher!.automation!.command(c as never), commands);
  expect(res.ok, res.error ?? JSON.stringify(res.results.find((r) => !r.ok))).toBe(true);
  return res;
};
const query = (page: Page, select: string[]) => page.evaluate((s) => window.worldwatcher!.automation!.document(s), select);
const historyLabels = async (page: Page) => (await query(page, ['history'])).history.labels as string[];
type Lbl = { id: string; text: string; x: number; y: number; curve?: number; preset?: string; layer: string };
const labels = (page: Page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__wwEditor!.editor.doc.labels)) as Lbl[]);
const sig = async (page: Page) => JSON.stringify([...(await labels(page))].sort((a, b) => (a.id < b.id ? -1 : 1)));

async function toPage(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ([wx, wy]) => {
      const s = window.__wwEditor!.editor.camera.worldToScreen({ x: wx, y: wy });
      const r = (document.querySelector('[data-testid="editor-canvas"]') as HTMLCanvasElement).getBoundingClientRect();
      return { x: r.left + s.x, y: r.top + s.y };
    },
    [x, y] as const,
  );
}
const clickAt = async (page: Page, x: number, y: number, opts: { button?: 'left' | 'right' } = {}) => {
  const p = await toPage(page, x, y);
  await page.mouse.click(p.x, p.y, opts);
};

async function settle(page: Page) {
  await page.evaluate(async () => {
    const { editor, scene } = window.__wwEditor!;
    await editor.idle();
    const s = scene as unknown as { labels?: { settled?: () => Promise<void> } };
    await s.labels?.settled?.();
  });
}

test('labels: click and type in place, curve from the menu, double-click edit, generate a name, undo, reload', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await seedConsent(page);
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);

  const created = await run(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Labels', width: 4096, height: 2048 } }]);
  scratch.track('map-projects', created.results[0].result.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 30_000 });
  await run(page, [{ name: 'camera.fit', args: {} }]);

  // --- X, click empty map, type: a straight label, no dialog. ---------------------------------
  await page.keyboard.press('x');
  await expect(page.getByTestId('tool-label')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('label-options')).toBeVisible();
  await clickAt(page, 1000, 600);
  const input = page.getByTestId('label-text-input');
  await expect(input).toBeFocused();
  await expect(page.getByTestId('label-edit-toolbar')).toBeVisible();
  await page.keyboard.type('Eboron');
  expect(await labels(page)).toHaveLength(0); // typing writes nothing
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await labels(page)).length).toBe(1);
  const first = (await labels(page))[0];
  expect({ text: first.text, x: Math.round(first.x), y: Math.round(first.y), preset: first.preset }).toEqual({ text: 'Eboron', x: 1000, y: 600, preset: 'town' });
  await expect.poll(() => historyLabels(page)).toEqual(expect.arrayContaining(['Add layer "Labels"', 'Add label']));
  await expect(page.getByTestId('label-edit-toolbar')).toBeHidden();

  // Esc cancels a new label and records nothing.
  const before = (await historyLabels(page)).length;
  await clickAt(page, 3000, 1600);
  await expect(input).toBeFocused();
  await page.keyboard.type('Nope');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('label-edit-toolbar')).toBeHidden();
  expect(await labels(page)).toHaveLength(1);
  expect((await historyLabels(page)).length).toBe(before);

  // --- A second label, multi-line (Shift+Enter), committed by clicking away; then curved from
  // the right-click menu. -----------------------------------------------------------------------
  await clickAt(page, 2200, 1300);
  await expect(input).toBeFocused();
  await page.keyboard.type('The Glass');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('Sea');
  await clickAt(page, 3500, 300); // away: commits
  await expect.poll(async () => (await labels(page)).length).toBe(2);
  const sea = (await labels(page)).find((l) => l.text.startsWith('The Glass'))!;
  expect(sea.text).toBe('The Glass\nSea');
  await clickAt(page, 2200, 1300, { button: 'right' });
  await expect(page.getByTestId('label-context-menu')).toBeVisible();
  await page.getByTestId('labelmenu-curve-up').click();
  await expect.poll(async () => (await labels(page)).find((l) => l.id === sea.id)?.curve).toBe(0.25);
  await expect(page.locator('.MuiBackdrop-root')).toHaveCount(0);

  // --- Double-click the first label: edit it in place (all text selected, typing replaces). ---
  const p = await toPage(page, 1000, 600);
  await page.mouse.dblclick(p.x, p.y);
  await expect(input).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type(' Prime');
  await page.screenshot({ path: test.info().outputPath('editing.png') }); // for review
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await labels(page)).find((l) => l.id === first.id)?.text).toBe('Eboron Prime');
  await expect.poll(() => historyLabels(page)).toEqual(expect.arrayContaining(['Edit label text']));

  // --- Plan/11 UI4 (ED6a 5): the same double-click now works from ANY tool - before this it was
  // select and pan only. A tool MID-DRAFT keeps its double-click, because that is how it finishes.
  // The measure tool is the honest witness: it is not one of the old two, and it writes nothing.
  await page.evaluate(() => window.__wwEditor!.editor.setTool('measure'));
  await page.mouse.dblclick(p.x, p.y);
  await expect(input).toBeFocused();
  expect(await page.evaluate(() => window.__wwEditor!.editor.activeToolId)).toBe('label');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await labels(page)).find((l) => l.id === first.id)?.text).toBe('Eboron Prime');

  await page.evaluate(() => window.__wwEditor!.editor.setTool('measure'));
  await clickAt(page, 2200, 1200);
  await clickAt(page, 2600, 1200); // two points: the measure is mid-draft now
  expect(await page.evaluate(() => window.__wwEditor!.editor.activeTool!.midDraft!(window.__wwEditor!.editor))).toBe(true);
  await page.mouse.dblclick(p.x, p.y); // finishes the measure; the label stays shut
  await expect(input).toHaveCount(0); // no session at all - the label was never opened
  expect(await page.evaluate(() => window.__wwEditor!.editor.activeToolId)).toBe('measure');
  await page.evaluate(() => window.__wwEditor!.editor.setTool('label'));
  await expect.poll(async () => (await labels(page)).length).toBe(2);

  // --- Generate a name (the preset's kind: settlement) from the panel. -------------------------
  await clickAt(page, 1000, 600); // select it
  await expect.poll(() => page.evaluate(() => (window.__wwEditor!.editor.doc.labels.length))).toBe(2);
  await page.screenshot({ path: test.info().outputPath('selected.png') }); // for review
  await page.getByTestId('label-name').click();
  const result = page.getByTestId('label-name-result');
  await expect(result).not.toHaveText(/^(…)?$/, { timeout: 15_000 });
  const rolled = (await result.textContent())!.trim();
  // Reroll is seeded: a different seed, usually a different name - and still a name.
  await page.getByTestId('label-name-reroll').click();
  await expect(result).not.toHaveText(/^(…)?$/);
  const named = (await result.textContent())!.trim();
  expect(rolled.length).toBeGreaterThan(0);
  await page.getByTestId('label-name-use').click();
  await expect.poll(async () => (await labels(page)).find((l) => l.id === first.id)?.text).toBe(named);
  await expect.poll(() => historyLabels(page)).toEqual(expect.arrayContaining(['Generate label name']));

  // --- Undo the name: back to the typed text. ----------------------------------------------------
  await page.keyboard.press('Escape'); // deselect (focus back on the page)
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await labels(page)).find((l) => l.id === first.id)?.text).toBe('Eboron Prime');
  const expected = await sig(page);
  await settle(page);

  // --- Save, reload: the labels are equal. -------------------------------------------------------
  const saved = await run(page, [{ name: 'project.save' }]);
  expect(saved.results[0].result).toMatchObject({ saved: true });
  await page.reload();
  await bridge(page);
  await expect.poll(async () => (await query(page, ['editorOpen'])).editorOpen, { timeout: 30_000 }).toBe(true);
  await page.evaluate(() => window.__wwEditor!.editor.idle());
  expect(await sig(page)).toEqual(expected);
  await settle(page);
});
