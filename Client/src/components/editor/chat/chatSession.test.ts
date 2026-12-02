import { describe, expect, it } from 'vitest';
import type { PlanRunner } from '../../../editor/core/chat/planPreview';
import { chatPreviewBar } from './chatPreviewBus';
import { APPLYING_GUARD, ATTACHMENT_RULE, ChatSession, MAX_ATTACHMENTS, PREVIEWING_GUARD, attachmentProblem, chatSessionFor, formatBytes, type ChatLink } from './chatSession';
import type { ChatAreaWire, ClientMessage, MapChatPlan, ServerMessage } from './mapChatProtocol';
import { PROTECT_LAND_REASON, protectedScopes } from '../../../editor/core/chat/planScope';
import type { WriteScope } from '../../../editor/core/automation/writeScopes';

const file = (name: string, type = 'image/png', size = 1000) => ({ name, type, size }) as unknown as File;

function fakeUrls() {
  const live = new Set<string>();
  let n = 0;
  return {
    live,
    create: () => {
      const u = `blob:${++n}`;
      live.add(u);
      return u;
    },
    revoke: (u: string) => void live.delete(u),
  };
}

describe('ChatSession (Plan/11 §5.2-5.3)', () => {
  it('refuses wrong types, big files and a fifth picture', () => {
    expect(attachmentProblem({ type: 'image/png', size: 5 }, 0)).toBeNull();
    expect(attachmentProblem({ type: 'image/gif', size: 5 }, 0)).toBe(ATTACHMENT_RULE);
    expect(attachmentProblem({ type: 'image/webp', size: 11 * 1024 * 1024 }, 0)).toBe(ATTACHMENT_RULE);
    expect(attachmentProblem({ type: 'image/jpeg', size: 5 }, MAX_ATTACHMENTS)).toMatch(/Up to 4/);
    expect(formatBytes(1.25 * 1024 * 1024)).toBe('1.3 MB');
    expect(formatBytes(340 * 1024)).toBe('340 KB');
  });

  it('keeps attachments with roles, revokes their URLs on remove, and notifies per change', () => {
    const urls = fakeUrls();
    const s = new ChatSession('p1', urls);
    let heard = 0;
    s.subscribe(() => heard++);
    expect(s.addFiles([file('sketch.png'), file('ref.jpg', 'image/jpeg'), file('anim.gif', 'image/gif')])).toBe(2);
    expect(s.attachments.map((a) => a.role)).toEqual(['sketch', 'reference']);
    expect(s.attachError).toBe(ATTACHMENT_RULE);
    s.setRole(s.attachments[1].id, 'mood');
    expect(s.attachments[1].role).toBe('mood');
    s.addFiles([file('3.png'), file('4.png'), file('5.png')]);
    expect(s.attachments).toHaveLength(MAX_ATTACHMENTS);
    expect(s.attachError).toMatch(/Up to 4/);
    s.removeAttachment(s.attachments[0].id);
    expect(urls.live.size).toBe(3);
    expect(heard).toBe(4);
  });

  it('typing is quiet; a replaced draft bumps its epoch; one session per map', () => {
    const s = new ChatSession('p2', fakeUrls());
    let heard = 0;
    s.subscribe(() => heard++);
    s.setDraftQuietly('Volcanic north');
    expect(heard).toBe(0);
    s.replaceDraft('Archipelago');
    expect(s.draftEpoch).toBe(1);
    expect(heard).toBe(1);
    expect(chatSessionFor('map-a')).toBe(chatSessionFor('map-a'));
    expect(chatSessionFor('map-a')).not.toBe(chatSessionFor('map-b'));
  });

  it('live: hello on open, answers validate and query, sends with summary + vocabulary + model', async () => {
    const t = liveSession();
    t.open();
    expect(t.sent[0]).toEqual({ type: 'hello', chatId: null });
    t.server({ type: 'status', status: { state: 'ready', message: '' } });
    t.server({ type: 'chat', chat: { id: 'c1', projectId: 'p', title: 't', messages: [], createdAt: '', updatedAt: '' } });
    t.server({ type: 'validate', requestId: 'v1', plan: PLAN });
    expect(t.sent.at(-1)).toEqual({ type: 'query_result', requestId: 'v1', ok: true, result: ['Step 2: bad'] });
    t.server({ type: 'query', requestId: 'q1', name: 'label.list', args: {} });
    await flush();
    expect(t.sent.at(-1)).toEqual({ type: 'query_result', requestId: 'q1', ok: true, result: { total: 0 } });
    t.server({ type: 'query', requestId: 'q2', name: 'land.fromImage', args: {} });
    await flush();
    expect(t.sent.at(-1)).toMatchObject({ type: 'query_result', requestId: 'q2', ok: false, error: 'not read-only' });

    t.session.setDraftQuietly('  Islands  ');
    t.session.addFiles([file('sketch.png')]);
    expect(t.session.canSend()).toBe(true);
    expect(await t.session.send()).toBe(true);
    expect(t.sent.at(-1)).toEqual({
      type: 'send',
      chatId: 'c1',
      text: 'Islands',
      images: [{ name: 'sketch.png', role: 'sketch', mediaType: 'image/png', data: 'SHRUNK' }],
      scope: 'map',
      summary: 'summary:map',
      vocabulary: 'vocab',
      model: 'haiku',
    });
    expect(t.session.draft).toBe('');
    expect(t.session.attachments).toHaveLength(0);
    expect(t.session.live.turn?.thinking).toBe('Sending…');
    expect(t.session.canSend('more')).toBe(false); // a turn is running
    t.session.stop();
    expect(t.sent.at(-1)).toEqual({ type: 'stop' });
  });

  it('live: Preview first off applies and keeps the reply plan as one step, records it, and guards the canvas meanwhile', async () => {
    const t = liveSession();
    t.open();
    t.server({ type: 'status', status: { state: 'ready', message: '' } });
    t.server({ type: 'chat', chat: { id: 'c1', projectId: 'p', title: 't', messages: [], createdAt: '', updatedAt: '' } });
    t.session.setPreviewFirst(false);
    t.session.setDraftQuietly('Islands');
    await t.session.send();
    t.server({ type: 'assistant_message', chatId: 'c1', message: { role: 'assistant', text: 'Plan', at: '', plan: PLAN } });
    await settle(() => t.session.previewFor(PLAN)!.status === 'kept');
    expect(t.guards).toContain(APPLYING_GUARD);
    expect(t.merged).toEqual([{ n: 2, label: 'Map chat: Two steps' }]);
    expect(t.sent.at(-1)).toEqual({ type: 'record', chatId: 'c1', planId: 'pl1', action: 'kept', steps: [0, 1] });
    expect(t.session.live.chat!.messages[0].outcome?.action).toBe('kept');
    expect(t.guards.at(-1)).toBeNull();
    expect(chatPreviewBar('p-live')).toBeNull();
  });

  it('live: preview, then keep as separate steps / discard, each recorded; the canvas bar follows', async () => {
    const t = liveSession();
    t.open();
    t.server({ type: 'chat', chat: { id: 'c1', projectId: 'p', title: 't', messages: [], createdAt: '', updatedAt: '' } });
    t.session.applyPlan(PLAN);
    await settle(() => t.session.previewFor(PLAN)!.status === 'previewing');
    expect(t.guards.at(-1)).toBe(PREVIEWING_GUARD);
    expect(chatPreviewBar('p-live')).toMatchObject({ status: 'previewing', title: 'Two steps', total: 2 });
    t.session.keepPlan(PLAN, true);
    await settle(() => t.session.previewFor(PLAN)!.status === 'kept');
    expect(t.merged).toEqual([]);
    expect(t.sent.at(-1)).toMatchObject({ type: 'record', action: 'kept-separate', steps: [0, 1] });

    const other: MapChatPlan = { ...PLAN, planId: 'pl2' };
    t.session.applyPlan(other);
    await settle(() => t.session.previewFor(other)!.status === 'previewing');
    t.session.discardPlan(other);
    await settle(() => t.session.previewFor(other)!.status === 'discarded');
    expect(t.sent.at(-1)).toMatchObject({ type: 'record', planId: 'pl2', action: 'discarded' });
    expect(chatPreviewBar('p-live')).toBeNull();
  });
});

describe('ChatSession generators (Plan/11 UI10)', () => {
  it('setOptions sends set_options optimistically; refused without a chat or a socket', () => {
    const t = liveSession();
    expect(t.session.setOptions({ generators: true })).toBe(false); // not open
    t.open();
    expect(t.session.setOptions({ generators: true })).toBe(false); // no chat yet
    t.server({ type: 'chat', chat: { id: 'c1', projectId: 'p', title: 't', messages: [], createdAt: '', updatedAt: '' } });
    expect(t.session.setOptions({ generators: true })).toBe(true);
    expect(t.sent.at(-1)).toEqual({ type: 'set_options', chatId: 'c1', options: { generators: true } });
    expect(t.session.live.options).toEqual({ generators: true, allowPython: false });
    t.server({ type: 'options', chatId: 'c1', options: { generators: true, allowPython: false } });
    expect(t.session.live.options.generators).toBe(true);
  });

  it('answerPermission sends the decision once; allow-always turns allowPython on; a dropped socket clears it', () => {
    const t = liveSession();
    t.open();
    t.server({ type: 'chat', chat: { id: 'c1', projectId: 'p', title: 't', messages: [], createdAt: '', updatedAt: '' } });
    const run = { runId: 'r1', script: 'gen.py', command: 'python gen.py', status: 'asking' as const };
    t.server({ type: 'permission', requestId: 'perm1', chatId: 'c1', run, code: 'print(1)', codeTruncated: false });
    expect(t.session.live.permission?.requestId).toBe('perm1');
    expect(t.session.answerPermission('other', 'allow')).toBe(false);
    expect(t.session.answerPermission('perm1', 'deny')).toBe(true);
    expect(t.sent.at(-1)).toEqual({ type: 'query_result', requestId: 'perm1', ok: true, result: { decision: 'deny' } });
    expect(t.session.live.permission?.answer).toBe('deny');
    expect(t.session.answerPermission('perm1', 'allow')).toBe(false); // answered already
    t.server({ type: 'script_run', chatId: 'c1', run: { ...run, status: 'denied' } });
    expect(t.session.live.permission).toBeNull();

    t.server({ type: 'permission', requestId: 'perm2', chatId: 'c1', run: { ...run, runId: 'r2' }, code: '', codeTruncated: false });
    expect(t.session.answerPermission('perm2', 'allow-always')).toBe(true);
    expect(t.sent.at(-1)).toMatchObject({ result: { decision: 'allow-always' } });
    expect(t.session.live.options.allowPython).toBe(true);

    t.server({ type: 'permission', requestId: 'perm3', chatId: 'c1', run: { ...run, runId: 'r3' }, code: '', codeTruncated: false });
    t.session.disconnect();
    expect(t.session.live.permission).toBeNull();

    t.session.markSaved('r1', 'Rivers');
    expect(t.session.savedRuns.get('r1')).toBe('Rivers');
  });

  it('Plan 12 S1: sends Protect land and the area; guards plans by the request and the protection', async () => {
    const writes: Record<string, WriteScope[]> = { 'landmass.generate': ['land'], 'territory.add': ['territories', 'layers'] };
    let area: ChatAreaWire | null = { x: 10, y: 20, width: 300, height: 200, label: 'the territory “Varn”' };
    const t = liveSession({
      scope: () => ({ writesOf: (n) => writes[n], protectedNow: () => protectedScopes({ protectLand: true }) }),
      protectLand: () => true,
      area: () => area,
    });
    t.open();
    t.server({ type: 'status', status: { state: 'ready', message: '' } });
    t.server({ type: 'chat', chat: { id: 'c1', projectId: 'p', title: 't', messages: [], createdAt: '', updatedAt: '' } });
    t.session.setDraftQuietly('make 3 kingdoms on the island');
    await t.session.send();
    expect(t.sent.at(-1)).toMatchObject({ type: 'send', protectLand: true, area: { x: 10, y: 20, width: 300, height: 200, label: 'the territory “Varn”' } });

    const plan: MapChatPlan = {
      planId: 'pk',
      title: 'Kingdoms',
      steps: [
        { label: 'Island', commands: [{ name: 'landmass.generate', args: { seed: 3 } }] },
        { label: 'Varn', commands: [{ name: 'territory.add', args: {} }] },
      ],
    };
    t.server({ type: 'user_message', chatId: 'c1', message: { role: 'user', text: 'make 3 kingdoms on the island', at: '' } });
    t.server({ type: 'assistant_message', chatId: 'c1', message: { role: 'assistant', text: 'Plan', at: '', plan } });
    const p = t.session.previewFor(plan)!;
    const steps = p.steps();
    expect(steps[0]).toMatchObject({ ticked: false, scopeWarning: "Changes land - you didn't ask for that", blocked: PROTECT_LAND_REASON, effects: 'land' });
    expect(steps[1]).toMatchObject({ ticked: true, effects: 'territories (new layer)' });
    expect(steps[1].scopeWarning).toBeUndefined();

    // the ✕ on the chip: this area is not sent; a new selection is
    t.session.dismissArea(area);
    expect(t.session.currentArea()).toBeNull();
    area = { ...area, x: 11 };
    expect(t.session.currentArea()?.x).toBe(11);
  });

  it('Plan 12 S1: the guarded runner refuses a protected step even when ticked', async () => {
    let protect = false;
    const t = liveSession({
      scope: () => ({ writesOf: (n) => (n === 'landmass.generate' ? ['land'] : ['labels']), protectedNow: () => protectedScopes({ protectLand: protect }) }),
    });
    t.open();
    t.server({ type: 'status', status: { state: 'ready', message: '' } });
    t.server({ type: 'chat', chat: { id: 'c1', projectId: 'p', title: 't', messages: [{ role: 'user', text: 'make a new map', at: '' }], createdAt: '', updatedAt: '' } });
    const p = t.session.previewFor(PLAN)!;
    expect(p.steps().map((s) => s.ticked)).toEqual([true, true]); // "a new map" = everything in scope
    protect = true; // the DM turned Protect land on after the card showed
    t.session.applyPlan(PLAN);
    await settle(() => p.status === 'failed');
    expect(p.steps()[0].error).toBe(`Refused: ${PROTECT_LAND_REASON}`);
  });
});

const PLAN: MapChatPlan = {
  planId: 'pl1',
  title: 'Two steps',
  steps: [
    { label: 'Land', commands: [{ name: 'landmass.generate', args: { seed: 1 } }] },
    { label: 'Compass', commands: [{ name: 'compass.add', args: { x: 1, y: 1 } }] },
  ],
};

const flush = () => new Promise((r) => setTimeout(r, 0));
async function settle(done: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !done(); i++) await flush();
  expect(done()).toBe(true);
}

/** A ChatSession over a fake socket and a fake runner (a history cursor it moves). */
function liveSession(extra: Partial<ChatLink> = {}) {
  const sent: ClientMessage[] = [];
  const guards: Array<string | null> = [];
  const merged: Array<{ n: number; label: string }> = [];
  let handlers: Parameters<ChatLink['createClient']>[0] | null = null;
  let open = false;
  let cursor = 0;
  const runner: PlanRunner = {
    run: async () => {
      cursor++;
      return { ok: true, results: [], steps: 1 };
    },
    undo: async () => {
      cursor--;
      return true;
    },
    discardRedo: async () => 0,
    idle: async () => undefined,
    mergeLast: async (n, label) => {
      merged.push({ n, label });
      cursor -= n - 1;
    },
    historyCursor: () => cursor,
  };
  const link: ChatLink = {
    createClient: (h) => {
      handlers = h;
      return {
        start: () => h.onConnecting(),
        stop: () => undefined,
        retryNow: () => undefined,
        send: (m) => {
          if (!open) return false;
          sent.push(m);
          return true;
        },
        get open() {
          return open;
        },
      };
    },
    query: async (name) => {
      if (name !== 'label.list') throw new Error('not read-only');
      return { total: 0 };
    },
    check: () => ['Step 2: bad'],
    runner: () => runner,
    summary: (scope) => `summary:${scope}`,
    vocabulary: () => 'vocab',
    model: () => 'haiku',
    shrink: async () => ({ mediaType: 'image/png', data: 'SHRUNK' }),
    look: async () => ({ name: 'map view.png', role: 'view', mediaType: 'image/png', data: 'VIEW' }),
    guard: (r) => void guards.push(r),
    notify: () => undefined,
    ...extra,
  };
  const session = new ChatSession('p-live', fakeUrls());
  session.connect(link);
  return {
    session,
    sent,
    guards,
    merged,
    open: () => {
      open = true;
      handlers!.onOpen();
    },
    server: (m: ServerMessage) => handlers!.onMessage(m),
  };
}
