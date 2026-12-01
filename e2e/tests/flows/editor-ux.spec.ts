import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect } from './scratch';
import { PX, addWalls, openNewBattlemap, run } from './editorBattle';

/** Phase 9 editor UX (agent C): the hotkey keymap (remap in the `?` sheet -> works after a reload,
 * a pre-Phase-9 store record tolerated, a clash asks to swap), the command palette running a
 * registry command as one undoable step, the editor tour, and Select (V) picking a wall (ED7a 1). */

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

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

const activeTool = (page: Page) => page.evaluate(() => window.__wwEditor!.editor.activeToolId as string);

/** Focus the canvas without a click on the map (a click would be a tool action). */
const focusCanvas = (page: Page) => page.evaluate(() => (document.querySelector('[data-testid="editor-canvas"]') as HTMLCanvasElement).focus());

test('hotkeys: remap in the ? sheet survives a reload (legacy record tolerated); a clash asks to swap', async ({ page, scratch }) => {
  test.setTimeout(150_000);
  // A pre-Phase-9 (version 1) record: consent + tool options, no keymap / tour fields.
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('ux-seeded')) {
      sessionStorage.setItem('ux-seeded', '1');
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ version: 1, state: { rememberedConsent: 'allowed', toolOptions: { brush: { size: 33, hardness: 0.5, strength: 0.7 } }, panelsHidden: false } }));
    }
  });
  await openNewBattlemap(page, scratch, 'E2E UX keys');
  await focusCanvas(page);

  // Defaults per mode: D is the door tool on a battlemap.
  await page.keyboard.press('d');
  expect(await activeTool(page)).toBe('door');

  // ? opens the sheet; change Door to Shift+Q (battlemaps only is the scope that matters here).
  await page.keyboard.press('?');
  const sheet = page.getByTestId('shortcuts-dialog');
  await expect(sheet).toBeVisible();
  await expect(page.getByTestId('shortcut-key-tool.door')).toHaveAttribute('data-key', 'D');
  await page.getByTestId('shortcut-key-tool.door').click();
  await page.keyboard.press('Shift+Q');
  await expect(page.getByTestId('shortcut-key-tool.door')).toHaveAttribute('data-key', 'Shift+Q');
  // The tool strip's label follows at once (AU7: the strip shows the active category's tools).
  await page.evaluate(() => (window as any).__wwEditor.editor.setTool('door'));
  await expect(page.getByTestId('tool-door')).toHaveAttribute('aria-label', 'Door (Shift+Q)');

  // A browser key is refused with a reason.
  await page.getByTestId('shortcut-key-tool.light').click();
  await page.keyboard.press('F1');
  await expect(page.getByTestId('shortcut-error')).toContainText('browser');

  // Clash: Door -> Shift+W (Edit walls): the prompt names it; Swap gives Edit walls Door's old key.
  await page.getByTestId('shortcut-key-tool.door').click();
  await page.keyboard.press('Shift+W');
  await expect(page.getByTestId('shortcut-clash-message')).toHaveText('Shift+W is Edit walls in battlemaps');
  await page.getByTestId('shortcut-clash-cancel').click();
  await expect(page.getByTestId('shortcut-key-tool.door')).toHaveAttribute('data-key', 'Shift+Q');
  await page.getByTestId('shortcut-key-tool.door').click();
  await page.keyboard.press('Shift+W');
  await page.getByTestId('shortcut-clash-swap').click();
  await expect(page.getByTestId('shortcut-key-tool.door')).toHaveAttribute('data-key', 'Shift+W');
  await expect(page.getByTestId('shortcut-key-tool.wallEdit')).toHaveAttribute('data-key', 'Shift+Q');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  // After a reload the remap holds, and the old record's options survived the version bump.
  await page.reload();
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 90_000 });
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('worldwatcher-editor-ui')!));
  expect(stored.version).toBe(3); // Plan/11 UI2 added the inspector tab, More-per-tool and Style section
  expect(stored.state.rememberedConsent).toBe('allowed');
  expect(stored.state.toolOptions.brush.size).toBe(33);
  expect(stored.state.keymap).toEqual({ 'tool.door': { both: 'Shift+W' }, 'tool.wallEdit': { battlemap: 'Shift+Q' } });
  await focusCanvas(page);
  await page.keyboard.press('Shift+W');
  expect(await activeTool(page)).toBe('door');
  await page.keyboard.press('Shift+Q');
  expect(await activeTool(page)).toBe('wallEdit');
  await page.keyboard.press('d'); // D is free now: nothing
  expect(await activeTool(page)).toBe('wallEdit');

  // Reset all from the sheet.
  await page.keyboard.press('?');
  await page.getByTestId('shortcuts-reset-all').click();
  await page.getByTestId('shortcuts-reset-all-confirm').click();
  await expect(page.getByTestId('shortcut-key-tool.door')).toHaveAttribute('data-key', 'D');
});

test('palette: Ctrl+K lists the editor first and runs a registry command as one undo step', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await openNewBattlemap(page, scratch, 'E2E UX palette');
  await focusCanvas(page);
  const floors = () => page.evaluate(() => window.__wwEditor!.editor.doc.floors.length as number);
  expect(await floors()).toBe(1);

  await page.keyboard.press('Control+k');
  const input = page.getByPlaceholder('Search, jump to, or look up anything…');
  await expect(input).toBeVisible();
  // Empty query: "This page" first, tools at the top.
  await expect(page.locator('#command-palette-list li.MuiListSubheader-root').first()).toHaveText('This page');
  await input.fill('floor: add');
  await expect(page.getByRole('option').first()).toContainText('Floor: add');
  await page.keyboard.press('Enter');
  await expect.poll(floors).toBe(2);
  const labels = await page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels as string[]);
  expect(labels.at(-1)).not.toMatch(/via automation/);

  await focusCanvas(page);
  await page.keyboard.press('Control+z');
  await expect.poll(floors).toBe(1);

  // palette.open (automation) types a query in; a tool row picks the tool.
  await run(page, 'palette.open', { query: 'Light' });
  await expect(input).toHaveValue('Light');
  await page.getByRole('option', { name: /^Light\b/ }).first().click();
  expect(await activeTool(page)).toBe('light');
});

test('tour: steps through the battlemap tour, Back and Finish; remembered as seen', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await openNewBattlemap(page, scratch, 'E2E UX tour');
  await page.getByTestId('editor-help').click();
  await page.getByTestId('shortcuts-tour').click();
  const card = page.getByTestId('tour-card');
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-tour-step', 'editor-canvas');
  await page.getByTestId('tour-next').click();
  await expect(card).toHaveAttribute('data-tour-step', 'editor-rail');
  await page.getByTestId('tour-back').click();
  await expect(card).toHaveAttribute('data-tour-step', 'editor-canvas');
  const seen: string[] = [];
  for (let i = 0; i < 20 && (await card.isVisible()); i++) {
    seen.push((await card.getAttribute('data-tour-step'))!);
    await page.getByTestId('tour-next').click();
  }
  await expect(card).toBeHidden();
  // Plan/11 UI6: the 8-step calm-layout tour; a battlemap sends instead of publishing.
  expect(seen).toEqual(['editor-canvas', 'editor-rail', 'inspector-tab-tool', 'inspector-tab-layers', 'inspector-tab-style', 'view-cluster', 'send-to-map', 'status-palette']);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('worldwatcher-editor-ui')!).state.editorTourSeen)).toBe(true);
  // tour.start (automation) runs it again; Esc ends it.
  await run(page, 'tour.start');
  await expect(card).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
});

test('select (V) picks a wall: Del removes it, Ctrl+Z brings it back; the top-bar lighting toggle', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await openNewBattlemap(page, scratch, 'E2E UX select walls');
  await run(page, 'camera.fit', {});
  await addWalls(page, [{ id: 'w-ux', points: [PX, PX, 6 * PX, PX] }], []);
  const hasWall = () => page.evaluate(() => !!window.__wwEditor!.editor.vectorItem('walls', 'w-ux'));
  expect(await hasWall()).toBe(true);

  await focusCanvas(page);
  await page.keyboard.press('v');
  expect(await activeTool(page)).toBe('select');
  const p = await toPage(page, 3 * PX, PX);
  await page.mouse.move(p.x, p.y);
  await page.mouse.click(p.x, p.y);
  await page.keyboard.press('Delete');
  await expect.poll(hasWall).toBe(false);
  expect(await activeTool(page)).toBe('select');
  await page.keyboard.press('Control+z');
  await expect.poll(hasWall).toBe(true);

  // ED7a 13: Preview lighting from the top bar, whatever tool is active.
  const toggle = page.getByTestId('topbar-preview-lighting');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
});

/** Plan/11 UI6: a command with arguments opens a form whose layer picker starts on the active
 * layer; layer.delete asks first (its `confirm`) and runs as one undo step; Ctrl+Enter on a row
 * assigns it a key (`cmd.*`), and that key runs the command. */
test('palette: picker form, confirm before delete, and a key for any command', async ({ page, scratch }) => {
  test.setTimeout(120_000);
  await openNewBattlemap(page, scratch, 'E2E UX palette pickers');
  const added = (await run(page, 'layer.add', { kind: 'colourPaint', name: 'E2E doomed' })) as { layerId: string };
  const hasLayer = () => page.evaluate((id) => window.__wwEditor!.editor.doc.groups.some((g: { layers: Array<{ id: string }> }) => g.layers.some((l) => l.id === id)), added.layerId);
  expect(await hasLayer()).toBe(true);
  await focusCanvas(page);

  await page.keyboard.press('Control+k');
  const input = page.getByPlaceholder('Search, jump to, or look up anything…');
  await input.fill('layer: delete');
  await expect(page.getByRole('option').first()).toContainText('Layer: delete');
  await page.keyboard.press('Enter');
  const form = page.getByTestId('palette-form');
  await expect(form).toBeVisible();
  await expect(form.getByTestId('palette-field-layerId')).toContainText('E2E doomed');
  await form.getByTestId('palette-form-run').click();
  await expect(form.getByTestId('palette-confirm')).toContainText('Delete the layer "E2E doomed"');
  expect(await hasLayer()).toBe(true);
  await form.getByTestId('palette-confirm-run').click();
  await expect(form).toBeHidden();
  await expect.poll(hasLayer).toBe(false);
  await focusCanvas(page);
  await page.keyboard.press('Control+z');
  await expect.poll(hasLayer).toBe(true);

  // Ctrl+Enter on a row: assign a key, then the key runs the command.
  const floors = () => page.evaluate(() => window.__wwEditor!.editor.doc.floors.length as number);
  expect(await floors()).toBe(1);
  await focusCanvas(page);
  await page.keyboard.press('Control+k');
  await input.fill('floor: add');
  await expect(page.getByRole('option').first()).toContainText('Floor: add');
  await page.keyboard.press('Control+Enter');
  const dialog = page.getByTestId('assign-key-dialog');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Control+Alt+j');
  await expect(dialog).toBeHidden();
  expect(await floors()).toBe(1);
  await focusCanvas(page);
  await page.keyboard.press('Control+Alt+j');
  await expect.poll(floors).toBe(2);
});
