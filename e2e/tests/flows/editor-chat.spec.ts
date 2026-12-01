import '../perf/perf'; // window.__wwEditor typing
import type { Page, WebSocketRoute } from '@playwright/test';
import { test, expect } from './scratch';

/** Plan/11 UI9: the live map chat, driven by a RECORDED conversation - Playwright stands in for the
 * backend's `/ws/map-chat/{projectId}` (mapChatProtocol.ts), so no Claude Code runs and no tokens
 * are spent. Real commands run on a scratch atlas map:
 *  - send -> thinking -> streamed text -> a 4-step plan; the editor validates it ([] = fine);
 *  - Preview applies it (amber canvas bar); unticking a step takes its effect off the map;
 *    re-rolling an early step changes its seed and re-runs the steps after it;
 *  - Keep as one step = ONE history entry "Map chat: <title>", and one undo takes it all back;
 *  - Keep as separate steps = one entry per kept step;
 *  - each outcome is sent back as `record`. */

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

const T1 = 'Volcanic archipelago';
const PLAN1 = {
  planId: 'plan-1',
  title: T1,
  steps: [
    { label: 'Raise an archipelago, rough coast', commands: [{ name: 'landmass.generate', args: { pattern: 'archipelago', seed: 4417, roughness: 0.6 } }] },
    { label: 'Heighten the land', commands: [{ name: 'elevation.generate', args: { seed: 7 } }], note: 'Mountains inland, from the land of step 1.' },
    { label: 'Name the port', commands: [{ name: 'label.add', args: { text: 'Harrowmere', x: 640, y: 480 } }] },
    { label: 'Compass rose', commands: [{ name: 'compass.add', args: { x: 300, y: 300 } }] },
  ],
};
const T2 = 'Two marks';
const PLAN2 = {
  planId: 'plan-2',
  title: T2,
  steps: [
    { label: 'Name the bay', commands: [{ name: 'label.add', args: { text: 'Gull Bay', x: 900, y: 500 } }] },
    { label: 'Another compass', commands: [{ name: 'compass.add', args: { x: 500, y: 300 } }] },
  ],
};

/** The recorded backend: one chat, two turns (one plan each). Everything the editor sends is kept. */
function recordedBackend(projectRe: RegExp) {
  const received: any[] = [];
  const validations: Array<{ requestId: string; result: unknown }> = [];
  const at = () => new Date().toISOString();
  const chat = { id: 'chat-1', projectId: 'p', title: 'Islands', messages: [] as any[], createdAt: at(), updatedAt: at() };
  let turn = 0;
  let pendingPlan: any = null;
  const handler = (ws: WebSocketRoute) => {
    if (!projectRe.test(ws.url())) return;
    const send = (m: unknown) => ws.send(JSON.stringify(m));
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw));
      received.push(msg);
      switch (msg.type) {
        case 'hello':
          send({ type: 'status', status: { state: 'ready', message: '', version: '2.1.0 (recorded)' } });
          send({ type: 'chat', chat });
          break;
        case 'send': {
          turn++;
          const plan = turn === 1 ? PLAN1 : PLAN2;
          const user = { role: 'user', text: msg.text, at: at(), images: [] };
          chat.messages.push(user);
          send({ type: 'user_message', chatId: chat.id, message: user });
          send({ type: 'thinking', chatId: chat.id, text: 'Planning…' });
          send({ type: 'assistant_text', chatId: chat.id, text: "Here's the plan." });
          send({ type: 'plan', chatId: chat.id, plan });
          pendingPlan = plan;
          send({ type: 'validate', requestId: `v${turn}`, plan });
          break;
        }
        case 'query_result': {
          validations.push({ requestId: msg.requestId, result: msg.result });
          if (!pendingPlan) break;
          const reply = { role: 'assistant', text: `Here's the plan: ${pendingPlan.title}.`, at: at(), plan: pendingPlan };
          pendingPlan = null;
          chat.messages.push(reply);
          send({ type: 'assistant_message', chatId: chat.id, message: reply });
          send({ type: 'turn_done', chatId: chat.id });
          break;
        }
      }
    });
  };
  return { handler, received, validations };
}

/** `CHAT_SHOTS=<dir>` keeps a screenshot of each state, to judge the look. */
const shot = async (page: Page, name: string) => {
  if (process.env.CHAT_SHOTS) await page.screenshot({ path: `${process.env.CHAT_SHOTS}/${name}.png` });
};

const hist = (page: Page) => page.evaluate(() => {
  const h = window.__wwEditor!.editor.history.snapshot();
  return { cursor: h.cursor as number, labels: (h.labels as string[]).slice(0, h.cursor) };
});
const doc = (page: Page) =>
  page.evaluate(() => {
    const d = window.__wwEditor!.editor.doc as any;
    return { labels: d.labels.map((l: any) => l.text) as string[], compasses: (d.overlays ?? []).filter((o: any) => o.kind === 'compass').length as number };
  });

test('map chat live: recorded plan - preview, untick, re-roll, keep as one step, keep as separate steps', async ({ page, scratch }) => {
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
  const created = await automation(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Map chat live', mode: 'atlas' } }]);
  expect(created.ok, JSON.stringify(created)).toBe(true);
  scratch.track('map-projects', created.results[0].result.projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 60_000 });

  // ---- open: hello -> ready + the (empty) chat; W17 shows, no setup notice, the send button waits for text
  await page.locator('header').getByTestId('chat-toggle').click();
  const dock = page.getByTestId('chat-dock');
  await expect(dock).toBeVisible();
  await expect.poll(() => backend.received.find((m) => m.type === 'hello')).toBeTruthy();
  await expect(dock.getByTestId('chat-empty')).toBeVisible();
  await expect(dock.getByTestId('chat-status')).toHaveCount(0);
  await expect(dock.getByTestId('chat-send')).toBeDisabled();
  await shot(page, '1-empty');

  // ---- send: the turn streams in, the editor validates the plan ([] = every command is fine)
  const input = dock.getByTestId('chat-input');
  await input.fill('Volcanic archipelago, one port, a compass');
  await expect(dock.getByTestId('chat-send')).toBeEnabled();
  await input.press('Enter');
  await expect(dock.getByTestId('chat-message-user')).toContainText('Volcanic archipelago, one port');
  await expect.poll(() => backend.validations.find((v) => v.requestId === 'v1')?.result).toEqual([]);
  const sent = backend.received.find((m) => m.type === 'send');
  expect(sent.summary).toContain('Map "E2E Map chat live"');
  expect(sent.vocabulary).toContain('landmass.generate');
  expect(sent.images).toEqual([]);
  await expect(dock.getByTestId('chat-message-assistant').last()).toContainText(`Here's the plan: ${T1}`);
  await expect(dock.getByTestId('chat-thinking')).toHaveCount(0);

  const card = dock.getByTestId('plan-card').first();
  await expect(card).toHaveAttribute('data-state', 'ready');
  await expect(card.locator('[data-testid^="plan-step-"][data-state]')).toHaveCount(4);
  await expect(card.getByTestId('plan-step-0')).toContainText('seed 4417');
  await shot(page, '2-plan');

  // ---- Preview: every ticked step lands, each with its own entry; the canvas says so
  const before = await hist(page);
  await card.getByTestId('plan-preview').click();
  await expect(card).toHaveAttribute('data-state', 'previewing', { timeout: 60_000 });
  await expect(page.getByTestId('chat-preview-bar')).toBeVisible();
  await expect(page.getByTestId('chat-preview-bar')).toHaveAttribute('data-status', 'previewing');
  for (let i = 0; i < 4; i++) await expect(card.getByTestId(`plan-step-${i}`)).toHaveAttribute('data-state', 'done');
  expect(await doc(page)).toEqual({ labels: ['Harrowmere'], compasses: 1 });
  expect((await hist(page)).cursor).toBe(before.cursor + 4);
  await shot(page, '3-previewing');

  // ---- untick the compass (the last step - nothing depends on it): it leaves the map
  await card.getByTestId('chat-step-tick-3').click();
  await expect.poll(async () => (await doc(page)).compasses).toBe(0);
  await expect(card).toHaveAttribute('data-state', 'previewing');
  await expect(card.getByTestId('plan-step-3')).toHaveAttribute('data-ticked', 'false');
  expect((await doc(page)).labels).toEqual(['Harrowmere']);

  // ---- re-roll the landmass: it warns that the later steps re-run, then the seed changes
  await card.getByTestId('plan-step-reroll-0').click();
  await expect(card.getByTestId('plan-step-deps-0')).toContainText('Steps 2-3');
  await shot(page, '4-deps');
  await card.getByTestId('plan-step-deps-ok').click();
  await expect(card.getByTestId('plan-step-0')).not.toContainText('seed 4417');
  await expect(card).toHaveAttribute('data-state', 'previewing', { timeout: 60_000 });
  await expect(card.getByTestId('plan-step-2')).toHaveAttribute('data-state', 'done');
  expect(await doc(page)).toEqual({ labels: ['Harrowmere'], compasses: 0 });
  expect((await hist(page)).cursor).toBe(before.cursor + 3);

  // ---- Keep (one step): exactly ONE new history entry "Map chat: <title>", recorded as kept
  await card.getByTestId('plan-keep').click();
  await expect(card).toHaveAttribute('data-state', 'kept');
  await expect(card.getByTestId('plan-applied')).toBeVisible();
  await shot(page, '5-kept');
  await expect(page.getByTestId('chat-preview-bar')).toHaveCount(0);
  const kept = await hist(page);
  expect(kept.cursor).toBe(before.cursor + 1);
  expect(kept.labels[kept.cursor - 1]).toBe(`Map chat: ${T1}`);
  await expect.poll(() => backend.received.find((m) => m.type === 'record' && m.planId === 'plan-1')).toEqual({ type: 'record', chatId: 'chat-1', planId: 'plan-1', action: 'kept', steps: [0, 1, 2] });

  // one undo takes it ALL back: no label, no land
  await card.getByTestId('plan-undo').click();
  await expect.poll(async () => (await hist(page)).cursor).toBe(before.cursor);
  expect(await doc(page)).toEqual({ labels: [], compasses: 0 });
  const landTiles = () =>
    page.evaluate(() => {
      const ed = window.__wwEditor!.editor as any;
      const land = ed.doc.groups.flatMap((g: any) => g.layers).find((l: any) => l.kind === 'land');
      return (land ? ed.raster.get(land.id)?.tileCount : 0) ?? 0;
    });
  await expect.poll(landTiles).toBe(0);

  // ---- a second turn: Keep as separate steps = one entry per kept step
  await input.fill('Add a bay name and another compass');
  await input.press('Enter');
  await expect.poll(() => backend.validations.find((v) => v.requestId === 'v2')?.result).toEqual([]);
  const card2 = dock.getByTestId('plan-card').nth(1);
  await expect(card2).toHaveAttribute('data-state', 'ready');
  const before2 = await hist(page);
  await card2.getByTestId('plan-preview').click();
  await expect(card2).toHaveAttribute('data-state', 'previewing', { timeout: 30_000 });
  await card2.getByTestId('plan-keep-menu').click();
  await page.getByTestId('plan-keep-separate').click();
  await expect(card2).toHaveAttribute('data-state', 'kept');
  const sep = await hist(page);
  expect(sep.cursor).toBe(before2.cursor + 2);
  expect(sep.labels.slice(-2)).toEqual([`Map chat: ${T2} · Name the bay`, `Map chat: ${T2} · Another compass`]);
  expect(await doc(page)).toEqual({ labels: ['Gull Bay'], compasses: 1 });
  await expect.poll(() => backend.received.find((m) => m.type === 'record' && m.planId === 'plan-2')).toEqual({ type: 'record', chatId: 'chat-1', planId: 'plan-2', action: 'kept-separate', steps: [0, 1] });
});
