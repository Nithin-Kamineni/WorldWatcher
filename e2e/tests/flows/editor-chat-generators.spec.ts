import '../perf/perf'; // window.__wwEditor typing
import { deflateSync } from 'node:zlib';
import type { Page, Route, WebSocketRoute } from '@playwright/test';
import { test, expect } from './scratch';

/** Plan/11 UI10 (§5.10b, "Claude's own generators"), driven by a RECORDED backend: Playwright stands
 * in for `/ws/map-chat/{projectId}` (mapChatProtocol.ts), so no Claude Code runs, no script runs
 * and no tokens are spent. Real commands run on a scratch atlas map:
 *  - the ⋯ switch sends `set_options {generators: true}` and the "Generators on" line shows;
 *  - turn 1: Claude asks to run a script -> Deny -> `query_result {decision: 'deny'}`, and the run
 *    card says it never started;
 *  - turn 2: ask -> Allow -> running -> ok with an output PNG (served here) -> a plan whose first step
 *    is `land.fromImage` with that url; the editor validates it ([] problems), Preview lands the
 *    land, unticking takes it off, ticking puts it back, Keep = ONE history entry;
 *  - "Save as a generator": a 409 asks "Replace it?", the second POST carries replace: true, and
 *    the card says "Saved as …";
 *  - turn 3: "Allow python in this chat" answers 'allow-always' and the ⋯ menu offers
 *    "Ask before each run again".
 * `UI_CHAT_SHOTS_DIR=<dir>` keeps gen-01..04 screenshots to judge the look. */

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

// ------------------------------------------------------------------ a PNG made here (white disc on black)

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** A size x size 8-bit grayscale PNG: white inside a centred disc, black outside. */
function discPng(size: number): Buffer {
  const raw = Buffer.alloc((size + 1) * size);
  const r = size * 0.32;
  for (let y = 0; y < size; y++) {
    raw[y * (size + 1)] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2);
      raw[y * (size + 1) + 1 + x] = d < r ? 255 : 0;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const MASK_PNG = discPng(64);
const MASK_URL = '/api/map-chat/masks/chat-g/island.png';

// ------------------------------------------------------------------ the recorded backend

const PLAN_TITLE = 'Island from a script';
const PLAN = {
  planId: 'plan-g1',
  title: PLAN_TITLE,
  steps: [
    { label: 'Land from gen_island.py', commands: [{ name: 'land.fromImage', args: { url: MASK_URL } }], note: 'The disc the script drew.' },
    { label: 'Compass rose', commands: [{ name: 'compass.add', args: { x: 300, y: 300 } }] },
  ],
};
const CODE = [
  'import argparse, math',
  'from PIL import Image',
  '',
  'p = argparse.ArgumentParser()',
  "p.add_argument('--seed', type=int, default=1)",
  'a = p.parse_args()',
  'size = 64',
  "img = Image.new('L', (size, size), 0)",
  'for y in range(size):',
  '    for x in range(size):',
  '        if math.hypot(x - size / 2, y - size / 2) < size * 0.32:',
  '            img.putpixel((x, y), 255)',
  "img.save('island.png')",
  "print('wrote island.png', a.seed)",
].join('\n');

const asking = (runId: string, script: string, command: string) => ({ runId, script, command, status: 'asking' });

function recordedBackend() {
  const received: any[] = [];
  const at = () => new Date().toISOString();
  const chat = { id: 'chat-g', projectId: 'p', title: 'Generators', options: { generators: false, allowPython: false }, messages: [] as any[], createdAt: at(), updatedAt: at() };
  let turn = 0;
  const handler = (ws: WebSocketRoute) => {
    const send = (m: unknown) => ws.send(JSON.stringify(m));
    const reply = (text: string, extra: Record<string, unknown> = {}) => {
      const message = { role: 'assistant', text, at: at(), ...extra };
      chat.messages.push(message);
      send({ type: 'assistant_message', chatId: chat.id, message });
      send({ type: 'turn_done', chatId: chat.id });
    };
    let okRun: any = null;
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw));
      received.push(msg);
      switch (msg.type) {
        case 'hello':
          send({ type: 'status', status: { state: 'ready', message: '', version: '2.1.0 (recorded)' } });
          send({ type: 'chat', chat });
          break;
        case 'set_options':
          chat.options = { ...chat.options, ...msg.options };
          send({ type: 'options', chatId: chat.id, options: chat.options });
          break;
        case 'send': {
          turn++;
          const user = { role: 'user', text: msg.text, at: at(), images: [] };
          chat.messages.push(user);
          send({ type: 'user_message', chatId: chat.id, message: user });
          send({ type: 'thinking', chatId: chat.id, text: 'Writing a generator…' });
          if (turn === 1) send({ type: 'permission', requestId: 'perm1', chatId: chat.id, run: asking('r1', 'gen_coast.py', 'python gen_coast.py --seed 1'), code: CODE, codeTruncated: false });
          if (turn === 2) send({ type: 'permission', requestId: 'perm2', chatId: chat.id, run: asking('r2', 'gen_island.py', 'python gen_island.py --seed 3'), code: CODE, codeTruncated: false });
          if (turn === 3) send({ type: 'permission', requestId: 'perm3', chatId: chat.id, run: asking('r3', 'gen_rivers.py', 'python gen_rivers.py'), code: 'print(1)', codeTruncated: false });
          break;
        }
        case 'query_result': {
          const decision = msg.result?.decision;
          if (msg.requestId === 'perm1') {
            const run = { ...asking('r1', 'gen_coast.py', 'python gen_coast.py --seed 1'), status: 'denied' };
            send({ type: 'script_run', chatId: chat.id, run });
            reply("OK - I won't run it. I can use the built-in generators instead.", { runs: [run] });
          } else if (msg.requestId === 'perm2' && decision === 'allow') {
            const base = asking('r2', 'gen_island.py', 'python gen_island.py --seed 3');
            send({ type: 'script_run', chatId: chat.id, run: { ...base, status: 'running' } });
            okRun = { ...base, status: 'ok', exitCode: 0, ms: 412, output: 'wrote island.png 3', outputs: [{ name: 'island.png', url: MASK_URL, width: 64, height: 64 }] };
            send({ type: 'script_run', chatId: chat.id, run: okRun });
            send({ type: 'assistant_text', chatId: chat.id, text: 'The script drew an island. Here is a plan that uses it.' });
            send({ type: 'plan', chatId: chat.id, plan: PLAN });
            send({ type: 'validate', requestId: 'v2', plan: PLAN });
          } else if (msg.requestId === 'v2') {
            reply('The script drew an island. Here is a plan that uses it.', { runs: [okRun], plan: PLAN });
          } else if (msg.requestId === 'perm3' && decision === 'allow-always') {
            chat.options = { ...chat.options, allowPython: true };
            send({ type: 'options', chatId: chat.id, options: chat.options });
            const run = { ...asking('r3', 'gen_rivers.py', 'python gen_rivers.py'), status: 'ok', ms: 90, output: '1' };
            send({ type: 'script_run', chatId: chat.id, run });
            reply('Ran it.', { runs: [run] });
          }
          break;
        }
      }
    });
  };
  return { handler, received };
}

const shot = async (page: Page, name: string) => {
  const dir = process.env.UI_CHAT_SHOTS_DIR;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png` });
};

const hist = (page: Page) =>
  page.evaluate(() => {
    const h = window.__wwEditor!.editor.history.snapshot();
    return { cursor: h.cursor as number, labels: (h.labels as string[]).slice(0, h.cursor) };
  });
const landTiles = (page: Page) =>
  page.evaluate(() => {
    const ed = window.__wwEditor!.editor as any;
    const land = ed.doc.groups.flatMap((g: any) => g.layers).find((l: any) => l.kind === 'land');
    return (land ? ed.raster.get(land.id)?.tileCount : 0) ?? 0;
  });
const compasses = (page: Page) => page.evaluate(() => ((window.__wwEditor!.editor.doc as any).overlays ?? []).filter((o: any) => o.kind === 'compass').length as number);

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS', 'access-control-allow-headers': '*' };

test('map chat generators: opt-in, deny never runs, allow -> output -> land.fromImage plan step, save as a generator', async ({ page, scratch }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('chat-seeded')) {
      sessionStorage.setItem('chat-seeded', '1');
      localStorage.setItem('worldwatcher-editor-ui', JSON.stringify({ state: { rememberedConsent: 'allowed', tourSeen: true, editorTourSeen: true }, version: 3 }));
    }
  });
  const backend = recordedBackend();
  await page.routeWebSocket(/\/ws\/map-chat\//, backend.handler);
  // The script's output, as the backend would serve it from the chat's scratch folder.
  let maskFetches = 0;
  await page.route('**/api/map-chat/masks/**', (route: Route) => {
    maskFetches++;
    return route.fulfill({ status: 200, contentType: 'image/png', headers: CORS, body: MASK_PNG });
  });
  // Save as a generator: first a 409 (the name is taken), then 201.
  const saves: any[] = [];
  await page.route('**/api/map-chat/generators', (route: Route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (req.method() !== 'POST') return route.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: '[]' });
    const body = req.postDataJSON();
    saves.push(body);
    if (!body.replace) return route.fulfill({ status: 409, contentType: 'application/json', headers: CORS, body: JSON.stringify({ detail: 'A generator called "Island" exists' }) });
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      headers: CORS,
      body: JSON.stringify({ slug: 'island', name: body.name, description: body.description, script: body.script, files: [body.script], createdAt: new Date().toISOString() }),
    });
  });

  await page.goto(scratch.worldUrl('/atlas'));
  await page.waitForFunction(() => !!(window as any).worldwatcher?.automation, null, { timeout: 20_000 });
  const created = await automation(page, [{ name: 'project.create', args: { worldId: scratch.world.id, name: 'E2E Map chat generators', mode: 'atlas' } }]);
  expect(created.ok, JSON.stringify(created)).toBe(true);
  scratch.track('map-projects', created.results[0].result.projectId);
  await page.waitForFunction(() => !!window.__wwEditor?.ready, null, { timeout: 60_000 });

  await page.locator('header').getByTestId('chat-toggle').click();
  const dock = page.getByTestId('chat-dock');
  await expect(dock).toBeVisible();
  await expect.poll(() => backend.received.find((m) => m.type === 'hello')).toBeTruthy();
  await expect(dock.getByTestId('chat-generators-on')).toHaveCount(0); // off by default

  // ---- opt in: the ⋯ switch sends set_options, the calm line appears
  await dock.getByTestId('chat-menu').click();
  const toggle = page.getByTestId('chat-generators-toggle');
  await expect(toggle).toContainText('Advanced: let Claude write generators');
  await expect(toggle).toContainText('Uses more of your Claude plan · every run is asked first · scratch folder only');
  await expect(page.getByTestId('chat-generators-ask-again')).toHaveCount(0);
  await toggle.click();
  await expect.poll(() => backend.received.find((m) => m.type === 'set_options')).toEqual({ type: 'set_options', chatId: 'chat-g', options: { generators: true } });
  await expect(dock.getByTestId('chat-generators-on')).toBeVisible();

  // ---- turn 1: asked -> Deny -> it never runs
  const input = dock.getByTestId('chat-input');
  await input.fill('Make a coast with a script');
  await input.press('Enter');
  const perm = dock.getByTestId('chat-permission');
  await expect(perm).toBeVisible();
  await expect(perm).toHaveAttribute('data-state', 'asking');
  await expect(perm).toContainText('python gen_coast.py --seed 1');
  await expect(perm.getByTestId('chat-permission-code')).toHaveCount(0); // collapsed by default
  await perm.getByTestId('chat-permission-code-toggle').click();
  await expect(perm.getByTestId('chat-permission-code')).toContainText("img.save('island.png')");
  await shot(page, 'gen-01-permission');
  await perm.getByTestId('chat-permission-deny').click();
  await expect.poll(() => backend.received.find((m) => m.type === 'query_result' && m.requestId === 'perm1')).toEqual({ type: 'query_result', requestId: 'perm1', ok: true, result: { decision: 'deny' } });
  const denied = dock.getByTestId('chat-run').first();
  await expect(denied).toHaveAttribute('data-state', 'denied');
  await expect(denied).toContainText('You denied this run - it never started.');
  await expect(denied.getByTestId('chat-run-save')).toHaveCount(0);
  await expect(dock.getByTestId('chat-permission')).toHaveCount(0);
  await expect(dock.getByTestId('chat-thinking')).toHaveCount(0);

  // ---- turn 2: Allow -> running -> ok with an output -> a land.fromImage plan step
  await input.fill('Try again, an island with a compass');
  await input.press('Enter');
  await expect(dock.getByTestId('chat-permission')).toHaveAttribute('data-state', 'asking');
  await dock.getByTestId('chat-permission-allow').click();
  await expect.poll(() => backend.received.find((m) => m.type === 'query_result' && m.requestId === 'perm2')?.result).toEqual({ decision: 'allow' });
  await expect.poll(() => backend.received.find((m) => m.type === 'query_result' && m.requestId === 'v2')?.result).toEqual([]);
  const okRun = dock.getByTestId('chat-run').nth(1);
  await expect(okRun).toHaveAttribute('data-state', 'ok');
  await expect(okRun.getByTestId('chat-run-status')).toContainText('Done · 412 ms');
  const thumb = okRun.getByTestId('chat-run-thumb').locator('img');
  await expect(thumb).toBeVisible();
  await expect.poll(() => thumb.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(64);
  await okRun.getByTestId('chat-run-output-toggle').click();
  await expect(okRun.getByTestId('chat-run-output')).toContainText('wrote island.png 3');
  await shot(page, 'gen-02-run-card');

  const card = dock.getByTestId('plan-card').first();
  await expect(card).toHaveAttribute('data-state', 'ready');
  await expect(card.getByTestId('plan-step-0')).toContainText('land.fromImage');
  const before = await hist(page);
  expect(await landTiles(page)).toBe(0);
  const fetchesBefore = maskFetches;
  await card.getByTestId('plan-preview').click();
  await expect(card).toHaveAttribute('data-state', 'previewing', { timeout: 60_000 });
  for (let i = 0; i < 2; i++) await expect(card.getByTestId(`plan-step-${i}`)).toHaveAttribute('data-state', 'done');
  expect(maskFetches).toBeGreaterThan(fetchesBefore); // land.fromImage really fetched the output
  await expect.poll(() => landTiles(page)).toBeGreaterThan(0);
  expect(await compasses(page)).toBe(1);
  await shot(page, 'gen-03-plan-from-run');

  // untick the land step: the warning says the later step re-runs; the land goes, the compass stays
  await card.getByTestId('chat-step-tick-0').click();
  await expect(card.getByTestId('plan-step-deps-0')).toBeVisible();
  await card.getByTestId('plan-step-deps-ok').click();
  await expect(card.getByTestId('plan-step-0')).toHaveAttribute('data-ticked', 'false');
  await expect(card).toHaveAttribute('data-state', 'previewing', { timeout: 60_000 });
  await expect.poll(() => landTiles(page)).toBe(0);
  expect(await compasses(page)).toBe(1);
  // tick it back: the land returns
  await card.getByTestId('chat-step-tick-0').click();
  await expect(card).toHaveAttribute('data-state', 'previewing', { timeout: 60_000 });
  await expect(card.getByTestId('plan-step-0')).toHaveAttribute('data-state', 'done');
  await expect.poll(() => landTiles(page)).toBeGreaterThan(0);

  // Keep = ONE history entry
  await card.getByTestId('plan-keep').click();
  await expect(card).toHaveAttribute('data-state', 'kept');
  const kept = await hist(page);
  expect(kept.cursor).toBe(before.cursor + 1);
  expect(kept.labels[kept.cursor - 1]).toBe(`Map chat: ${PLAN_TITLE}`);
  const counts = await automation(page, [{ name: 'doc.query', args: { select: ['counts'] } }]);
  expect(counts.ok, JSON.stringify(counts)).toBe(true);
  expect(await landTiles(page)).toBeGreaterThan(0);
  await expect.poll(() => backend.received.find((m) => m.type === 'record' && m.planId === 'plan-g1')).toEqual({ type: 'record', chatId: 'chat-g', planId: 'plan-g1', action: 'kept', steps: [0, 1] });

  // ---- Save as a generator: 409 -> "Replace it?" -> replace: true -> "Saved as"
  await okRun.getByTestId('chat-run-save').click();
  const dialog = page.getByTestId('chat-save-generator-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('chat-save-generator-name')).toHaveValue('Island');
  await dialog.getByTestId('chat-save-generator-description').fill('A round island, from the middle of the map');
  await shot(page, 'gen-04-save-dialog');
  await dialog.getByTestId('chat-save-generator-confirm').click();
  await expect(dialog.getByTestId('chat-save-generator-exists')).toBeVisible();
  expect(saves[0]).toEqual({ chatId: 'chat-g', script: 'gen_island.py', name: 'Island', description: 'A round island, from the middle of the map' });
  await expect(dialog.getByTestId('chat-save-generator-confirm')).toHaveText('Replace it');
  await dialog.getByTestId('chat-save-generator-confirm').click();
  await expect(dialog).toBeHidden();
  expect(saves[1]).toEqual({ ...saves[0], replace: true });
  await expect(okRun.getByTestId('chat-run-saved')).toContainText('Saved as Island');
  await expect(okRun.getByTestId('chat-run-save')).toHaveCount(0);

  // ---- turn 3: "Allow python in this chat" = allow-always; the menu can take it back
  await input.fill('Rivers too');
  await input.press('Enter');
  await expect(dock.getByTestId('chat-permission')).toBeVisible();
  await dock.getByTestId('chat-permission-always').click();
  await expect.poll(() => backend.received.find((m) => m.type === 'query_result' && m.requestId === 'perm3')?.result).toEqual({ decision: 'allow-always' });
  await expect(dock.getByTestId('chat-run').nth(2)).toHaveAttribute('data-state', 'ok');
  await expect(dock.getByTestId('chat-generators-on')).toContainText('python allowed');
  await dock.getByTestId('chat-menu').click();
  await page.getByTestId('chat-generators-ask-again').click();
  await expect.poll(() => backend.received.filter((m) => m.type === 'set_options').at(-1)).toEqual({ type: 'set_options', chatId: 'chat-g', options: { allowPython: false } });
  await expect(dock.getByTestId('chat-generators-on')).toContainText('every run asked');

  // ---- and off again from the line itself
  await dock.getByTestId('chat-generators-on').click();
  await page.getByTestId('chat-generators-off').click();
  await expect.poll(() => backend.received.filter((m) => m.type === 'set_options').at(-1)?.options).toEqual({ generators: false, allowPython: false });
  await expect(dock.getByTestId('chat-generators-on')).toHaveCount(0);
});
