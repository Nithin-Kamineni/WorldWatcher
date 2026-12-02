import { describe, expect, it } from 'vitest';
import type { MapChatPlan } from '../../../components/editor/chat/mapChatProtocol';
import { createAutomationRegistry } from '../automation';
import type { BatchResult, CommandCall } from '../automation/registry';
import type { WriteScope } from '../automation/writeScopes';
import { PlanPreview, type PlanRunner } from './planPreview';
import {
  PROTECT_LAND_REASON,
  blockedReason,
  createPlanGuard,
  effectsText,
  guardedRunner,
  outOfScope,
  planEffects,
  protectedScopes,
  requestFor,
  requestedScopes,
  stepEffects,
  type WritesLookup,
} from './planScope';

const registry = createAutomationRegistry();
const writesOf: WritesLookup = (name, args) => registry.writesOf(name, args);
const asSet = (r: ReturnType<typeof requestedScopes>): WriteScope[] => (r === 'all' ? ['all' as WriteScope] : [...r].sort());

/** Records what ran; every run succeeds as one history entry. */
class Runner implements PlanRunner {
  ran: string[][] = [];
  cursor = 0;
  async run(calls: CommandCall[]): Promise<BatchResult> {
    this.ran.push(calls.map((c) => c.name));
    this.cursor++;
    return { ok: true, results: [], steps: 1 };
  }
  async undo() {
    if (!this.cursor) return false;
    this.cursor--;
    return true;
  }
  async discardRedo() {
    return 0;
  }
  async idle() {}
  async mergeLast() {}
  historyCursor() {
    return this.cursor;
  }
}

const square = (x: number, y: number) => [x, y, x + 100, y, x + 100, y + 100, x, y + 100];

/** The 2026-12-02 plan: asked for 3 kingdoms, it re-ran the landmass AND drew territories. */
const KINGDOMS: MapChatPlan = {
  planId: 'p-kingdoms',
  title: 'Three kingdoms',
  steps: [
    { label: 'Raise the island', commands: [{ name: 'landmass.generate', args: { pattern: 'continent', seed: 7 } }] },
    { label: 'Kingdom of Varn', commands: [{ name: 'territory.add', args: { points: square(100, 100), name: 'Varn' } }] },
    { label: 'Kingdom of Esk', commands: [{ name: 'territory.add', args: { points: square(300, 100), name: 'Esk' } }] },
    { label: 'Kingdom of Ruth', commands: [{ name: 'territory.add', args: { points: square(500, 100), name: 'Ruth' } }] },
  ],
};

describe('requestedScopes', () => {
  it('reads what the DM asked for, not where', () => {
    expect(asSet(requestedScopes('make 3 kingdoms on the island'))).toEqual(['labels', 'territories']);
    expect(asSet(requestedScopes('Add a forest across the northern continent'))).toEqual(['symbols']);
    expect(asSet(requestedScopes('put towns along the coast and roads between them'))).toEqual(['labels', 'paths', 'symbols']);
    expect(asSet(requestedScopes('label the rivers'))).toEqual(['labels']);
    expect(asSet(requestedScopes('divide the land into four realms'))).toEqual(['labels', 'territories']);
  });

  it('a land request asks for land', () => {
    expect(asSet(requestedScopes('Make the island bigger'))).toContain('land');
    expect(asSet(requestedScopes('raise an archipelago in the south'))).toContain('land');
    expect(asSet(requestedScopes('add mountains and a river'))).toEqual(['elevation', 'symbols', 'water']);
    expect(asSet(requestedScopes('switch to a darker theme'))).toEqual(['look']);
  });

  it('the whole map, or nothing recognisable, allows everything', () => {
    expect(requestedScopes('Start over from scratch')).toBe('all');
    expect(requestedScopes('make me a map of a volcanic archipelago')).toBe('all');
    expect(requestedScopes('do your thing')).toBe('all');
    expect(requestedScopes('')).toBe('all');
    // "the borders of the world" is not "make a world"
    expect(asSet(requestedScopes('create the borders of the world'))).toEqual(['labels', 'territories']);
  });

  it('the recorded e2e conversations keep every step of their plans in scope', () => {
    const inScope = (text: string, cmds: string[]) => cmds.flatMap((n) => outOfScope(stepEffects([{ name: n }], writesOf), requestedScopes(text)));
    expect(inScope('Volcanic archipelago, one port, a compass', ['landmass.generate', 'elevation.generate', 'label.add', 'compass.add'])).toEqual([]);
    expect(inScope('Add a bay name and another compass', ['label.add', 'compass.add'])).toEqual([]);
    expect(inScope('Try again, an island with a compass', ['land.fromImage', 'compass.add'])).toEqual([]);
  });

  it('pictures say what they are for', () => {
    expect(asSet(requestedScopes('', [{ role: 'sketch' }]))).toEqual(['land']);
    expect(asSet(requestedScopes('like this', [{ role: 'mood' }]))).toEqual(['look']);
  });
});

describe('effects', () => {
  it('a step sums its commands; layers become "(new layer)"', () => {
    const e = stepEffects([{ name: 'territory.add', args: {} }], writesOf);
    expect(e).toEqual({ scopes: ['territories'], newLayer: true, unknown: [] });
    expect(effectsText(e)).toBe('territories (new layer)');
    expect(effectsText(stepEffects([{ name: 'landmass.generate' }], writesOf))).toBe('land');
    expect(effectsText(stepEffects([{ name: 'camera.fit' }], writesOf))).toBe('');
    expect(effectsText(stepEffects([{ name: 'nope.cmd' }], writesOf))).toBe('unknown (nope.cmd)');
    // layer.add refines by kind
    expect(stepEffects([{ name: 'layer.add', args: { kind: 'regions' } }], writesOf).scopes).toEqual(['territories']);
  });

  it('a plan sums its steps in a fixed order', () => {
    const e = planEffects(KINGDOMS.steps.map((s) => s.commands), writesOf);
    expect(e.scopes).toEqual(['land', 'territories']);
    expect(effectsText(e)).toBe('land, territories (new layer)');
  });

  it('out of scope ignores layers and tags', () => {
    const req = requestedScopes('3 kingdoms');
    expect(outOfScope(stepEffects([{ name: 'territory.add' }], writesOf), req)).toEqual([]);
    expect(outOfScope(stepEffects([{ name: 'project.setMapTags' }], writesOf), req)).toEqual([]);
    expect(outOfScope(stepEffects([{ name: 'landmass.generate' }], writesOf), req)).toEqual(['land']);
    expect(outOfScope(stepEffects([{ name: 'landmass.generate' }], writesOf), 'all')).toEqual([]);
  });
});

describe('the 2026-12-02 scenario: "make 3 kingdoms on the island"', () => {
  const guard = (protectLand: boolean, layers: Array<{ kind: string; locked?: boolean; name?: string }> = []) =>
    createPlanGuard({ writesOf, requested: requestedScopes('make 3 kingdoms on the island'), protectedNow: () => protectedScopes({ protectLand, layers }) });

  it('the landmass step starts unticked with a warning; the territories stay ticked', async () => {
    const p = new PlanPreview(KINGDOMS, new Runner(), { guard: guard(false) });
    const steps = p.steps();
    expect(steps.map((s) => s.ticked)).toEqual([false, true, true, true]);
    expect(steps[0].scopeWarning).toBe("Changes land - you didn't ask for that");
    expect(steps[0].blocked).toBeUndefined();
    expect(steps[1].effects).toBe('territories (new layer)');
    expect(steps[1].scopeWarning).toBeUndefined();
    expect(p.effectsSummary()).toBe('territories (new layer)');
    // The DM may still tick it - it is a warning, not a lock.
    await p.setTicked(0, true);
    expect(p.steps()[0].ticked).toBe(true);
  });

  it('with Protect land the landmass step is blocked and cannot be ticked', async () => {
    const runner = new Runner();
    const p = new PlanPreview(KINGDOMS, runner, { guard: guard(true) });
    expect(p.steps()[0]).toMatchObject({ ticked: false, blocked: PROTECT_LAND_REASON });
    await p.setTicked(0, true);
    expect(p.steps()[0].ticked).toBe(false);
    await p.start();
    expect(runner.ran).toEqual([['territory.add'], ['territory.add'], ['territory.add']]);
  });

  it('a fully locked layer protects its scope too', () => {
    const prot = protectedScopes({ protectLand: false, layers: [{ kind: 'regions', locked: true, name: 'Kingdoms' }, { kind: 'land', locked: false }] });
    expect(prot.get('territories')).toBe('The Kingdoms layer is locked - unlock it to allow this');
    expect(prot.has('land')).toBe(false);
    // one of two unlocked: not protected
    expect(protectedScopes({ protectLand: false, layers: [{ kind: 'regions', locked: true }, { kind: 'regions' }] }).has('territories')).toBe(false);
    const p = new PlanPreview(KINGDOMS, new Runner(), { guard: guard(false, [{ kind: 'regions', locked: true, name: 'Kingdoms' }]) });
    expect(p.steps().map((s) => s.ticked)).toEqual([false, false, false, false]);
  });

  it('the runner refuses a protected write whatever the card says (defence in depth)', async () => {
    const inner = new Runner();
    const prot = protectedScopes({ protectLand: true });
    const runner = guardedRunner(inner, (calls) => blockedReason(calls, writesOf, prot));
    const refused = await runner.run([{ name: 'territory.add', args: {} }, { name: 'land.paint', args: {} }], { label: 'x' });
    expect(refused.ok).toBe(false);
    expect(refused.error).toBe(`Refused: ${PROTECT_LAND_REASON}`);
    expect(inner.ran).toEqual([]);
    expect((await runner.run([{ name: 'territory.add', args: {} }], { label: 'x' })).ok).toBe(true);
    expect(blockedReason([{ name: 'elevation.generate' }], writesOf, prot)).toBe(PROTECT_LAND_REASON);
    expect(blockedReason([{ name: 'label.add' }], writesOf, prot)).toBeNull();
  });
});

describe('requestFor', () => {
  it('finds the user message a plan answers', () => {
    const msgs = [
      { role: 'user' as const, text: 'an island' },
      { role: 'assistant' as const, text: 'ok', plan: { planId: 'a' } },
      { role: 'user' as const, text: '3 kingdoms', images: [{ role: 'reference' }] },
      { role: 'assistant' as const, text: 'ok', plan: { planId: 'b' } },
    ];
    expect(requestFor(msgs, 'a')?.text).toBe('an island');
    expect(requestFor(msgs, 'b')).toEqual({ text: '3 kingdoms', images: [{ role: 'reference' }] });
    expect(requestFor(msgs, 'not-stored-yet')?.text).toBe('3 kingdoms');
    expect(requestFor([], 'x')).toBeNull();
  });
});
