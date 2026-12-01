import { describe, expect, it } from 'vitest';
import { fitWithin, stripDataUrl, wireTypeFor } from './chatImages';
import { initialChatState, reduceChat, stepRangeText, type ChatLiveState } from './chatState';
import type { MapChatPlan, ScriptRun, ServerMessage, StoredChat } from './mapChatProtocol';

const at = '2026-12-01T10:00:00Z';
const chat = (id: string, messages: StoredChat['messages'] = []): StoredChat => ({ id, projectId: 'p1', title: 'Volcanic north', messages, createdAt: at, updatedAt: at });
const plan: MapChatPlan = { planId: 'plan1', title: 'Archipelago', steps: [{ label: 'Raise land', commands: [{ name: 'landmass.generate', args: { seed: 4 } }] }] };

function run(events: Array<Parameters<typeof reduceChat>[1]>, from: ChatLiveState = initialChatState()): ChatLiveState {
  return events.reduce(reduceChat, from);
}

describe('map chat state (Plan/11 UI9)', () => {
  it('a whole turn: send, stored message, thinking, streamed text, plan check, reply', () => {
    const s0 = run([{ type: '$connecting' }, { type: '$open' }, { type: 'status', status: { state: 'ready', message: '' } }, { type: 'chat', chat: chat('c1') }]);
    expect(s0.connection).toBe('open');
    expect(s0.status.state).toBe('ready');
    const s1 = reduceChat(s0, { type: '$sending', chatId: 'c1' });
    expect(s1.turn).toEqual({ chatId: 'c1', thinking: 'Sending…', text: '' });
    const s2 = run(
      [
        { type: 'user_message', chatId: 'c1', message: { role: 'user', text: 'Islands', at } },
        { type: 'thinking', chatId: 'c1', text: 'Planning…' },
        { type: 'assistant_text', chatId: 'c1', text: 'Here' },
        { type: 'assistant_text', chatId: 'c1', text: "Here's the plan." },
        { type: 'plan', chatId: 'c1', plan },
      ],
      s1,
    );
    expect(s2.chat!.messages).toHaveLength(1);
    expect(s2.turn).toMatchObject({ chatId: 'c1', text: "Here's the plan.", plan: { planId: 'plan1' } });
    const s3 = run([{ type: 'assistant_message', chatId: 'c1', message: { role: 'assistant', text: "Here's the plan.", at, plan } }, { type: 'turn_done', chatId: 'c1' }], s2);
    expect(s3.turn).toBeNull();
    expect(s3.chat!.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(s3.chat!.messages[1].plan?.planId).toBe('plan1');
    // A recorded outcome lands on that assistant message.
    const s4 = reduceChat(s3, { type: '$outcome', planId: 'plan1', outcome: { planId: 'plan1', action: 'kept', steps: [0] } });
    expect(s4.chat!.messages[1].outcome).toEqual({ planId: 'plan1', action: 'kept', steps: [0] });
    // ...and nothing else changes identity for an unknown plan.
    expect(reduceChat(s4, { type: '$outcome', planId: 'nope', outcome: { planId: 'nope', action: 'discarded', steps: [] } })).toBe(s4);
  });

  it('a brand-new chat: the first user_message makes it; a setup error ends the turn with its status', () => {
    const s = run([{ type: '$open' }, { type: '$sending', chatId: null }, { type: 'user_message', chatId: 'new1', message: { role: 'user', text: 'Hi', at, images: [{ id: 'img1', name: 's.png', role: 'sketch' }] } }]);
    expect(s.chat?.id).toBe('new1');
    expect(s.turn?.chatId).toBe('new1');
    const e = reduceChat(s, { type: 'turn_error', chatId: 'new1', message: 'Usage limit', status: { state: 'usage_limit', message: 'Limit', resetsAt: 1 } });
    expect(e.turn).toBeNull();
    expect(e.turnError).toBe('Usage limit');
    expect(e.status.state).toBe('usage_limit');
  });

  it('opening another chat drops a turn that belonged to the old one; a dropped socket ends the turn', () => {
    const s = run([{ type: 'chat', chat: chat('c1') }, { type: '$sending', chatId: 'c1' }]);
    expect(reduceChat(s, { type: 'chat', chat: chat('c2') }).turn).toBeNull();
    expect(reduceChat(s, { type: 'chat', chat: chat('c1') }).turn).not.toBeNull();
    const closed = reduceChat(s, { type: '$closed' });
    expect(closed.connection).toBe('closed');
    expect(closed.turn).toBeNull();
    expect(closed.turnError).toMatch(/dropped/);
    // query / validate never change state (the session answers them)
    const q: ServerMessage = { type: 'query', requestId: 'r1', name: 'label.list', args: {} };
    expect(reduceChat(s, q)).toBe(s);
    expect(reduceChat(s, { type: 'chats', chats: [] }).chats).toEqual([]);
  });

  it('UI10 generators: options from the chat / the server / optimistic; permission until answered and replaced by its run', () => {
    const run1: ScriptRun = { runId: 'r1', script: 'gen_rivers.py', command: 'python gen_rivers.py --seed 3', status: 'asking' };
    const s0 = run([{ type: 'chat', chat: chat('c1') }]);
    expect(s0.options).toEqual({ generators: false, allowPython: false });
    const s1 = reduceChat(s0, { type: '$options', options: { generators: true } });
    expect(s1.options).toEqual({ generators: true, allowPython: false });
    // the same chat again without options keeps the optimistic switch; the server's word wins
    expect(reduceChat(s1, { type: 'chat', chat: chat('c1') }).options.generators).toBe(true);
    expect(reduceChat(s1, { type: 'options', chatId: 'c1', options: { generators: true, allowPython: true } }).options.allowPython).toBe(true);
    expect(reduceChat(s1, { type: 'options', chatId: 'other', options: { generators: false, allowPython: false } })).toBe(s1);
    // another chat brings its own
    expect(reduceChat(s1, { type: 'chat', chat: chat('c2') }).options.generators).toBe(false);
    expect(reduceChat(s1, { type: 'chat', chat: { ...chat('c2'), options: { generators: true, allowPython: true } } }).options).toEqual({ generators: true, allowPython: true });

    const s2 = run([{ type: '$sending', chatId: 'c1' }, { type: 'permission', requestId: 'q9', chatId: 'c1', run: run1, code: 'print(1)', codeTruncated: false }], s1);
    expect(s2.permission).toMatchObject({ requestId: 'q9', code: 'print(1)', run: { runId: 'r1' } });
    const s3 = reduceChat(s2, { type: '$answered', requestId: 'q9', decision: 'allow' });
    expect(s3.permission?.answer).toBe('allow');
    expect(reduceChat(s2, { type: '$answered', requestId: 'nope', decision: 'deny' })).toBe(s2);
    // the run's card replaces it; updates with the same runId replace the card
    const s4 = reduceChat(s3, { type: 'script_run', chatId: 'c1', run: { ...run1, status: 'running' } });
    expect(s4.permission).toBeNull();
    expect(s4.turn?.runs).toEqual([{ ...run1, status: 'running' }]);
    const s5 = run(
      [
        { type: 'thinking', chatId: 'c1', text: 'Planning…' },
        { type: 'script_run', chatId: 'c1', run: { ...run1, status: 'ok', ms: 120 } },
        { type: 'assistant_text', chatId: 'c1', text: 'Done' },
        { type: 'plan', chatId: 'c1', plan },
      ],
      s4,
    );
    expect(s5.turn?.runs).toHaveLength(1);
    expect(s5.turn?.runs?.[0].status).toBe('ok');
    // the stored message's runs are the truth
    const stored: ScriptRun = { ...run1, status: 'ok', ms: 118, outputs: [{ name: 'land.png', url: '/api/map-chat/masks/c1/land.png', width: 64, height: 64 }] };
    const s6 = reduceChat(s5, { type: 'assistant_message', chatId: 'c1', message: { role: 'assistant', text: 'Done', at, plan, runs: [stored] } });
    expect(s6.turn).toBeNull();
    expect(s6.chat!.messages.at(-1)!.runs).toEqual([stored]);
    // a late update lands on the stored message
    const s7 = reduceChat(s6, { type: 'script_run', chatId: 'c1', run: { ...stored, output: 'tail' } });
    expect(s7.chat!.messages.at(-1)!.runs![0].output).toBe('tail');
    // no turn and no message: ignored
    expect(reduceChat(s6, { type: 'script_run', chatId: 'c1', run: { ...run1, runId: 'zz' } })).toBe(s6);
  });

  it('UI10: a pending permission ends with the turn, an error, a dropped socket or another chat', () => {
    const run1: ScriptRun = { runId: 'r1', script: 'a.py', command: 'python a.py', status: 'asking' };
    const s = run([{ type: 'chat', chat: chat('c1') }, { type: '$sending', chatId: 'c1' }, { type: 'permission', requestId: 'q1', chatId: 'c1', run: run1, code: '', codeTruncated: false }]);
    expect(s.permission).not.toBeNull();
    expect(reduceChat(s, { type: '$closed' }).permission).toBeNull();
    expect(reduceChat(s, { type: 'turn_done', chatId: 'c1' }).permission).toBeNull();
    expect(reduceChat(s, { type: 'turn_error', chatId: 'c1', message: 'x' }).permission).toBeNull();
    expect(reduceChat(s, { type: 'chat', chat: chat('c2') }).permission).toBeNull();
    expect(reduceChat(s, { type: 'chat', chat: chat('c1') }).permission).not.toBeNull();
  });

  it('step ranges read like the plan card says them', () => {
    expect(stepRangeText([2, 3, 4, 5, 6, 7, 8])).toBe('Steps 3-9');
    expect(stepRangeText([3])).toBe('Step 4');
    expect(stepRangeText([2, 4, 6, 7])).toBe('Steps 3, 5 and 7-8');
    expect(stepRangeText([])).toBe('');
  });
});

describe('map chat pictures (§5.10b)', () => {
  it('shrinks to the long edge, never enlarges, keeps the aspect', () => {
    expect(fitWithin(4000, 3000, 1024)).toEqual({ width: 1024, height: 768, scaled: true });
    expect(fitWithin(600, 2400, 1024)).toEqual({ width: 256, height: 1024, scaled: true });
    expect(fitWithin(800, 600, 1024)).toEqual({ width: 800, height: 600, scaled: false });
    expect(fitWithin(1024, 1024, 1024).scaled).toBe(false);
    expect(fitWithin(10000, 3, 1024)).toEqual({ width: 1024, height: 1, scaled: true });
    expect(fitWithin(0, 0, 512)).toEqual({ width: 1, height: 1, scaled: false });
  });

  it('JPEG stays JPEG, everything else goes as PNG; data URLs lose their prefix', () => {
    expect(wireTypeFor('image/jpeg')).toBe('image/jpeg');
    expect(wireTypeFor('image/webp')).toBe('image/png');
    expect(wireTypeFor('image/png')).toBe('image/png');
    expect(stripDataUrl('data:image/png;base64,AAAA')).toBe('AAAA');
    expect(stripDataUrl('AAAA')).toBe('AAAA');
  });
});
