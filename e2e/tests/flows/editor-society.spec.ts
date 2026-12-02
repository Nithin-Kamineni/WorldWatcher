import '../perf/perf'; // window.__wwEditor typing
import type { Page } from '@playwright/test';
import { test, expect, type Scratch } from './scratch';

/** Plan 12 S7: society (religions, trade, lairs, ruins) and the town card (preview 6).
 *
 * A scratch globe gets a small world (`world.generate`) and is settled (`people.generate`);
 * `people.info` must report religions, trade routes, lairs and ruins. A generated town pin,
 * selected with the pin tool, opens the TOWN CARD in the inspector: arms + name + where, the
 * fact grid (People / Why here / Main export / Imports / Faith / Trade), Nearby, and the three
 * actions. Then:
 *   - a fact is edited in place (pencil -> type -> Enter): the card and `town.info` show the
 *     edit, ONE undo step; undo brings the generated value back; redo + Reset does too; Esc
 *     cancels an edit without writing (and without deselecting the pin);
 *   - "Roll encounter here" opens the tables popover (rolls one when a table matches);
 *   - "Make article" makes a world article and links the pin (one "Link pin" step), after which
 *     the button reads "Open article";
 *   - "Make city map" is offered (enabled since Plan 12 S12; editor-city covers what it does).
 *
 * Writes go to a scratch world only (its delete cascades to the maps, factions and articles).
 * UI_SOCIETY_SHOTS_DIR=<dir> keeps screenshots, light AND dark (the dark set via emulateMedia).
 *
 * Automation this relies on (Plan 12 S7 editor side): `people.info` with society counts
 * (`counts.religions` / `counts.tradeRoutes` / `counts.lairs` / `counts.ruins` - read leniently,
 * see `societyCount`), `town.info {pinId}` -> the TownCardData, `town.setFact {pinId, key, value}`. */

type Batch = { ok: boolean; steps: number; error?: string; results: Array<{ name: string; ok: boolean; result?: any; error?: string }> };
type Bridge = { command(commands: Array<{ name: string; args?: unknown }>): Promise<Batch> };

// The app reads the colour scheme once at launch (like editor-people's PEOPLE_DARK): SOCIETY_DARK=1 for dark shots.
test.use({ channel: 'chromium', colorScheme: process.env.SOCIETY_DARK ? 'dark' : 'light', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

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

const shots = process.env.UI_SOCIETY_SHOTS_DIR;
async function shotOf(page: Page, testId: string, name: string) {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.getByTestId(testId).first().screenshot({ path: `${shots}/${name}.png` });
}
async function shot(page: Page, name: string) {
  if (!shots) return;
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${shots}/${name}.png` });
}
/** Light and dark of the same state. The app follows the system scheme live. */
async function shotBoth(page: Page, testId: string, name: string) {
  if (!shots) return;
  await shotOf(page, testId, `${name}-light`);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shotOf(page, testId, `${name}-dark`);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForTimeout(200);
}

const labels = (page: Page) => page.evaluate(() => window.__wwEditor!.editor.history.snapshot().labels as string[]);

/** A society count from `people.info`, wherever the editor side put it (counts / society / top
 * level), as a number or an array. */
function societyCount(info: any, ...keys: string[]): number {
  for (const k of keys) {
    for (const v of [info?.counts?.[k], info?.society?.[k], info?.[k]]) {
      if (typeof v === 'number') return v;
      if (Array.isArray(v)) return v.length;
    }
  }
  return 0;
}

async function makeWorld(page: Page, scratch: Scratch): Promise<string> {
  await page.goto(scratch.worldUrl('/atlas'));
  await bridge(page);
  const created = await one(page, 'project.create', { worldId: scratch.world.id, name: 'E2E Society', width: 4096, height: 2048, projection: 'equirect' });
  scratch.track('map-projects', created.projectId as string);
  await page.waitForFunction(() => !!window.__wwEditor?.ready && window.__wwEditor.scene.framesRendered > 2, null, { timeout: 60_000 });
  const res = await batch(page, [{ name: 'world.generate', args: { landPct: 35, continents: 3, seed: 717171 } }]);
  expect(res.ok, res.error).toBe(true);
  await one(page, 'camera.fit');
  return created.projectId as string;
}

/** Click a pin's head with the pin tool (the head sits ~17 screen px above its point). */
async function clickPin(page: Page, pin: { x: number; y: number }) {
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
}

const factValue = (page: Page, key: string) => page.getByTestId(`town-fact-${key}`).getByTestId('town-fact-value');

test.describe('society and the town card', () => {
  test.setTimeout(300_000);

  test('settle, open a town card, edit a fact (undo / reset / Esc), roll an encounter, make an article', async ({ page, scratch }) => {
    await seedConsent(page);
    await makeWorld(page, scratch);

    // --- settle: people + society in one go
    await one(page, 'people.generate', { kingdoms: 3, seed: 424242 });
    await page.evaluate(() => window.__wwEditor!.editor.idle());
    const info = await one(page, 'people.info');
    expect(info.settled).toBe(true);
    const society = {
      religions: societyCount(info, 'religions', 'faiths'),
      trade: societyCount(info, 'tradeRoutes', 'trade', 'routes'),
      lairs: societyCount(info, 'lairs'),
      ruins: societyCount(info, 'ruins'),
    };
    for (const [k, n] of Object.entries(society)) expect(n, `people.info reports ${k}: ${JSON.stringify(info.counts ?? info.society ?? {})}`).toBeGreaterThan(0);

    // --- pick a town (else any settlement) that has a card
    const pins = await page.evaluate(() => {
      const doc = window.__wwEditor!.editor.doc as { pins: Array<{ id: string; x: number; y: number }>; people?: { settlements: Array<{ pinId: string; tier: string }> } };
      // capitals / cities first: the Settlements group hides towns on a continent-wide map (showFromTier)
      const order = ['city', 'capital', 'town', 'village'];
      const sorted = [...doc.people!.settlements].sort((a, b) => order.indexOf(a.tier) - order.indexOf(b.tier));
      return sorted.map((s) => doc.pins.find((p) => p.id === s.pinId)).filter((p): p is { id: string; x: number; y: number } => !!p);
    });
    expect(pins.length).toBeGreaterThan(0);
    let town: { id: string; x: number; y: number } | null = null;
    let card: any = null;
    for (const p of pins.slice(0, 12)) {
      const res = await batch(page, [{ name: 'town.info', args: { pinId: p.id } }]);
      if (res.ok && res.results[0].result && Array.isArray(res.results[0].result.facts)) {
        town = p;
        card = res.results[0].result;
        break;
      }
    }
    expect(town, 'town.info answers for a generated settlement').not.toBeNull();
    expect(card.facts.map((f: { key: string }) => f.key)).toEqual(expect.arrayContaining(['people', 'why', 'export', 'imports', 'faith', 'trade']));

    // --- select it: the inspector shows its town card
    await clickPin(page, town!);
    const townCard = page.getByTestId('town-card');
    await expect(townCard).toBeVisible();
    await expect(townCard).toHaveAttribute('data-pin', town!.id);
    await expect(page.getByTestId('town-name')).toHaveText(card.name);
    for (const key of ['people', 'why', 'export', 'imports', 'faith', 'trade']) await expect(page.getByTestId(`town-fact-${key}`)).toBeVisible();
    await expect(page.getByTestId('pin-people-facts')).toHaveCount(0);
    await expect(page.getByTestId('town-make-city')).toBeEnabled();
    await expect(page.getByTestId('town-nearby-row')).toHaveCount(card.nearby.length);
    // The pin tool still shows at most six controls at rest (Plan/11 UI2).
    expect(await page.locator('[data-tool-field]:not([data-more])').count()).toBeLessThanOrEqual(6);
    await shotBoth(page, 'pin-selection', 'society-01-town-card');
    await shot(page, 'society-02-town-card-page');

    // --- edit a fact in place: pencil -> type -> Enter = one undo step
    const generatedFaith = card.facts.find((f: { key: string }) => f.key === 'faith').value as string;
    const steps = (await labels(page)).length;
    const faithRow = page.getByTestId('town-fact-faith');
    await faithRow.hover();
    await faithRow.getByTestId('town-fact-edit').click();
    const input = page.getByTestId('town-fact-input');
    await expect(input).toBeFocused();
    await input.fill('The Salt Saint');
    await shotBoth(page, 'pin-selection', 'society-03-fact-editing');
    await input.press('Enter');
    await expect(factValue(page, 'faith')).toHaveText('The Salt Saint');
    await expect(faithRow).toHaveAttribute('data-edited', 'true');
    await expect(faithRow.getByTestId('town-fact-edited')).toBeVisible();
    await page.evaluate(() => window.__wwEditor!.editor.idle());
    expect((await labels(page)).length).toBe(steps + 1);
    const edited = await one(page, 'town.info', { pinId: town!.id });
    const ef = edited.facts.find((f: { key: string }) => f.key === 'faith');
    expect(ef.value).toBe('The Salt Saint');
    expect(ef.edited).toBe(true);
    expect(ef.generated).toBe(generatedFaith);
    await shotBoth(page, 'pin-selection', 'society-04-fact-edited');

    // undo restores the generated value; redo brings the edit back; Reset = generated again
    await one(page, 'history.undo');
    await expect(factValue(page, 'faith')).toHaveText(generatedFaith);
    await expect(faithRow).not.toHaveAttribute('data-edited', 'true');
    await one(page, 'history.redo');
    await expect(factValue(page, 'faith')).toHaveText('The Salt Saint');
    await faithRow.getByTestId('town-fact-reset').click();
    await expect(factValue(page, 'faith')).toHaveText(generatedFaith);
    expect((await one(page, 'town.info', { pinId: town!.id })).facts.find((f: { key: string }) => f.key === 'faith').edited).toBe(false);

    // Esc cancels: nothing written, the pin stays selected
    const beforeEsc = (await labels(page)).length;
    await factValue(page, 'imports').click();
    await page.getByTestId('town-fact-input').fill('Nothing at all');
    await page.getByTestId('town-fact-input').press('Escape');
    await expect(page.getByTestId('town-fact-input')).toHaveCount(0);
    await expect(townCard).toBeVisible();
    await expect(factValue(page, 'imports')).not.toHaveText('Nothing at all');
    expect((await labels(page)).length).toBe(beforeEsc);

    // --- Roll encounter here: the tables popover (rolls the first match when there is one)
    await page.getByTestId('town-roll-encounter').click();
    const pop = page.getByTestId('town-encounter-popover');
    await expect(pop).toBeVisible();
    if (card.env.length) {
      const tables = pop.getByTestId('town-encounter-tables');
      await expect(tables).toHaveAttribute('data-status', /ready|error/, { timeout: 15_000 });
      const rows = pop.getByTestId('town-encounter-table');
      if ((await tables.getAttribute('data-status')) === 'ready' && (await rows.count()) > 0) {
        await rows.first().getByTestId('town-encounter-table-roll').click();
        await expect(pop.getByTestId('town-encounter-roll-result')).toBeVisible({ timeout: 15_000 });
      } else if ((await tables.getAttribute('data-status')) === 'ready') {
        await expect(pop.getByTestId('town-encounter-tables-empty')).toBeVisible();
      }
    } else {
      await expect(pop.getByTestId('town-encounter-tables-empty')).toBeVisible();
    }
    if (shots) {
      await page.waitForTimeout(400);
      await pop.screenshot({ path: `${shots}/society-05-roll-encounter-light.png` });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(400);
      await pop.screenshot({ path: `${shots}/society-05-roll-encounter-dark.png` });
      await page.emulateMedia({ colorScheme: 'light' });
    }
    await page.keyboard.press('Escape');
    await expect(pop).toBeHidden();
    await expect(townCard).toBeVisible();

    // --- Make article: a world article + the pin linked to it, ONE "Link pin" step
    const beforeArticle = (await labels(page)).length;
    const make = page.getByTestId('town-make-article');
    await expect(make).toHaveAttribute('data-state', 'make');
    await make.click();
    await expect(page.getByTestId('town-make-article')).toHaveAttribute('data-state', 'open', { timeout: 15_000 });
    await expect(page.getByTestId('town-make-article')).toHaveText(/Open article/);
    const link = await page.evaluate((id) => (window.__wwEditor!.editor.doc as { pins: Array<{ id: string; link?: { type: string; id: string } }> }).pins.find((p) => p.id === id)?.link ?? null, town!.id);
    expect(link?.type).toBe('article');
    await page.evaluate(() => window.__wwEditor!.editor.idle());
    expect((await labels(page)).length).toBe(beforeArticle + 1);
    const article = await scratch.api('GET', `/articles/${link!.id}`);
    expect(article.name).toBe(card.name);
    expect(article.world_id).toBe(scratch.world.id);
    expect(String(article.body)).toContain('Main export');
    // the card stays (linked to an article), now with the link line
    await expect(townCard).toBeVisible();
    await expect(page.getByTestId('pin-link-name')).toContainText('Article');
    await shotBoth(page, 'pin-selection', 'society-06-article-linked');

    // --- a nearby row selects that place's pin
    const nearbyWithPin = page.locator('[data-testid="town-nearby-row"][data-pin]');
    if ((await nearbyWithPin.count()) > 0) {
      const target = await nearbyWithPin.first().getAttribute('data-pin');
      await nearbyWithPin.first().locator('button').first().click();
      await expect
        .poll(() => page.evaluate(() => document.querySelector('[data-testid="pin-options"] [data-pin]')?.getAttribute('data-pin') ?? 'other'))
        .not.toBe(town!.id);
      expect(target).toBeTruthy();
    }
  });
});
