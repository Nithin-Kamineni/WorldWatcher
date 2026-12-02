import '../perf/perf'; // window.__wwEditor typing
import type { Page, WebSocketRoute } from '@playwright/test';
import { test, expect } from './scratch';

/** Plan 12 S1 (checklist NM2): the map chat's scope guard, on a RECORDED conversation (Playwright
 * stands in for `/ws/map-chat/{projectId}`, as in editor-chat.spec.ts - no Claude Code, no tokens).
 *
 * The 2026-12-02 bug: asked for "3 kingdoms on the island", the chat re-ran landmass.generate and
 * drew territories - the island was replaced. Here the same plan arrives on a map that HAS land:
 *  - Protect land is on by default (chip by the composer; `protectLand: true` rides the send);
 *  - the landmass step starts unticked, says "Changes land - you didn't ask for that" AND is
 *    blocked (can't be ticked); the territory steps say "Will change: territories (new layer)";
 *  - turning Protect land off in the ⋯ menu unblocks it but leaves it unticked (still out of scope);
 *  - Preview runs only the territories: three of them, and the land is byte-for-byte unchanged. */

test.use({ channel: 'chromium', launchOptions: { args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] } });

type Batch = { ok: boolean; results: Array<{ name: string; ok: boolean; result?: any; error?: string }>; error?: string };
const automation = (page: Page, commands: Array<{ name: string; args?: unknown }>) =>
  page.evaluate(async (c) => {
    try {
      return (await (window as any).worldwatcher.automation.command(c)) as Batch;
    } catch (e) {
      return { ok: false, results: [], error: e instanceof Error ? e.message : String(e) } as Batch;
    }
  }, commands);

const square = (x: number, y: number) => [
  { x, y },
  { x: x + 120, y },
  { x: x + 120, y: y + 120 },
  { x, y: y + 120 },
];
const REQUEST = 'make 3 kingdoms on the island';
const PLAN = {
  planId: 'plan-kingdoms',
  title: 'Three kingdoms',
  steps: [
    { label: 'Raise the island', commands: [{ name: 'landmass.generate', args: { pattern: 'island', seed: 99 } }] },
    { label: 'Kingdom of Varn', commands: [{ name: 'territory.add', args: { points: square(200, 200), name: 'Varn' } }] },
    { label: 'Kingdom of Esk', commands: [{ name: 'territory.add', args: { points: square(400, 200), name: 'Esk' } }] },
    { label: 'Kingdom of Ruth', commands: [{ name: 'territory.add', args: { points: square(600, 200), name: 'Ruth' } }] },
  ],
};

/** One chat, one turn: the 2026-12-02 plan. Everything the editor sends is kept. */
function recordedBackend(projectRe: RegExp) {
  const received: any[] = [];
  const at = () => new Date().toISOString();
  const chat = { id: 'chat-guard', projectId: 'p', title: 'Kingdoms', messages: [] as any[], createdAt: at(), updatedAt: at() };
  let pending = false;
  const handler = (ws: WebSocketRoute) => {
    if (!projectRe.test(ws.url())) return;
    const send = (m: unknown) => ws.send(JSON.stringify(m));
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw));
      received.push(msg);
      if (msg.type === 'hello') {
        send({ type: 'status', status: { state: 'ready', message: '', version: '2.1.0 (recorded)' } });
        send({ type: 'chat', chat });
      } else if (msg.type === 'send') {
        const user = { role: 'user', text: msg.text, at: at(), images: [] };
        chat.messages.push(user);
        send({ type: 'user_message', chatId: chat.id, message: user });
        send({ type: 'thinking', chatId: chat.id, text: 'Planning…' });
        send({ type: 'plan', chatId: chat.id, plan: PLAN });
        pending = true;
        send({ type: 'validate', requestId: 'v1', plan: PLAN });
      } else if (msg.type === 'query_result' && pending) {
        pending = false;
        const reply = { role: 'assistant', text: 'Three kingdoms on the island.', at: at(), plan: PLAN };
        chat.messages.push(reply);
        send({ type: 'assistant_message', chatId: chat.id, message: reply });
        send({ type: 'turn_done', chatId: chat.id });
      }
    });
  };
  return { handler, received };
}

const shot = async (page: Page, name: string) => {
  if (process.env.CHAT_SHOTS) await page.screenshot({ path: `${process.env.CHAT_SHOTS}/${name}.png` });
};

const landState = (page: Page) =>
  page.evaluate(() => {
    const ed = window.__wwEditor!.editor as any;
    const land = ed.doc.groups.flatMap((g: any) => g.layers).find((l: any) => l.kind === 'land');
    const store = land ? ed.raster.get(land.id) : null;
    return { tiles: (store?.tileCount ?? 0) as number, checksum: (store?.checksum() ?? 0) as number, territories: (ed.doc.regions ?? []).length as number };
  });

test('map chat scope guard: "3 kingdoms on the island" never touches the land', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('chat-seeded')) {
      sessionStorage.setItem('chat-seeded', '1');
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed', tourSeen: true, editorTourSeen: true }, version: 3 }));
    }
  });
  const backend = recordedBackend(/\/ws\/map-chat\//);
  await page.routeWebSocket(/\/ws\/map-chat\//, backend.handler);

  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 20_000 });
  const created = await automation(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Map chat guard', mode: 'atlas' } }]);
  expect(created.ok, JSON.stringify(created)).toBe(true);
  scratch.track('map-projects', created.results[0].result.projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 60_000 });

  // The island the DM already has.
  const island = await automation(page, [{ name: 'landmass.generate', args: { pattern: 'island', seed: 4417 } }]);
  expect(island.ok, JSON.stringify(island)).toBe(true);
  const before = await landState(page);
  expect(before.tiles).toBeGreaterThan(0);

  // ---- the chat: Protect land is on by default now the map has land
  await page.locator('header').getByTestId('chat-toggle').click();
  const dock = page.getByTestId('chat-dock');
  await expect(dock).toBeVisible();
  await expect(dock.getByTestId('chat-protect-land-chip')).toBeVisible();
  await expect(dock.getByTestId('chat-protect-land-chip')).toContainText('Land protected');

  const input = dock.getByTestId('chat-input');
  await input.fill(REQUEST);
  await input.press('Enter');
  await expect.poll(() => backend.received.find((m) => m.type === 'send')).toBeTruthy();
  expect(backend.received.find((m) => m.type === 'send').protectLand).toBe(true);

  // ---- the card: the land step is off, warned AND blocked; the kingdoms are on
  const card = dock.getByTestId('plan-card').first();
  await expect(card).toHaveAttribute('data-state', 'ready');
  const land = card.getByTestId('plan-step-0');
  await expect(land).toHaveAttribute('data-ticked', 'false');
  await expect(land).toHaveAttribute('data-blocked', 'true');
  await expect(card.getByTestId('plan-step-warning-0')).toContainText("Changes land - you didn't ask for that");
  await expect(card.getByTestId('plan-step-blocked-0')).toContainText('Protect land is on');
  await expect(card.getByTestId('chat-step-tick-0')).toBeDisabled();
  await expect(card.getByTestId('plan-step-effects-0')).toContainText('Will change: land');
  for (const i of [1, 2, 3]) {
    await expect(card.getByTestId(`plan-step-${i}`)).toHaveAttribute('data-ticked', 'true');
    await expect(card.getByTestId(`plan-step-effects-${i}`)).toContainText('Will change: territories (new layer)');
    await expect(card.getByTestId(`plan-step-warning-${i}`)).toHaveCount(0);
  }
  await expect(card.getByTestId('plan-effects')).toContainText('Will change: territories (new layer)');
  await expect(card.getByTestId('plan-effects')).toContainText('1 step left off');
  await shot(page, 'guard-1-card');

  // ---- Protect land off (⋯ menu): no longer blocked, still unticked - it is still out of scope
  await dock.getByTestId('chat-menu').click();
  await page.getByTestId('chat-protect-land-toggle').click();
  await expect(dock.getByTestId('chat-protect-land-chip')).toHaveCount(0);
  await expect(land).not.toHaveAttribute('data-blocked', 'true');
  await expect(land).toHaveAttribute('data-ticked', 'false');
  await expect(card.getByTestId('plan-step-warning-0')).toContainText("Changes land - you didn't ask for that");
  await expect(card.getByTestId('chat-step-tick-0')).toBeEnabled();

  // ... and back on (the menu again): blocked again
  await dock.getByTestId('chat-menu').click();
  await page.getByTestId('chat-protect-land-toggle').click();
  await expect(dock.getByTestId('chat-protect-land-chip')).toBeVisible();
  await expect(land).toHaveAttribute('data-blocked', 'true');

  // ---- Preview: three territories, the island untouched
  await card.getByTestId('plan-preview').click();
  await expect(card).toHaveAttribute('data-state', 'previewing', { timeout: 60_000 });
  for (const i of [1, 2, 3]) await expect(card.getByTestId(`plan-step-${i}`)).toHaveAttribute('data-state', 'done');
  await expect(land).not.toHaveAttribute('data-state', 'done');
  const after = await landState(page);
  expect(after.territories).toBe(3);
  expect({ tiles: after.tiles, checksum: after.checksum }).toEqual({ tiles: before.tiles, checksum: before.checksum });
  await shot(page, 'guard-2-previewing');

  await card.getByTestId('plan-keep').click();
  await expect(card).toHaveAttribute('data-state', 'kept');
  await expect.poll(() => backend.received.find((m) => m.type === 'record')).toEqual({ type: 'record', chatId: 'chat-guard', planId: 'plan-kingdoms', action: 'kept', steps: [1, 2, 3] });
  expect((await landState(page)).checksum).toBe(before.checksum);
});
