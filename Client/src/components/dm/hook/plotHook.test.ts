import { describe, expect, it } from 'vitest';
import { plotHookTitle, plotHookToQuest } from './plotHook';

describe('plotHookTitle', () => {
  it('uses a short premise as-is, minus the full stop', () => {
    expect(plotHookTitle('A stolen object is safer with the thief.')).toBe('A stolen object is safer with the thief');
  });
  it('cuts a long premise at a word boundary', () => {
    const title = plotHookTitle('A frontier settlement is built atop a sleeping machine that is starting to wake up');
    expect(title.endsWith('…')).toBe(true);
    expect(title.length).toBeLessThanOrEqual(61);
    expect(title).not.toMatch(/\s…$/);
  });
  it('falls back when empty', () => {
    expect(plotHookTitle('  ')).toBe('Untitled quest');
  });
});

describe('plotHookToQuest', () => {
  it('puts the premise in the description, the climax in an objective and the twist in DM notes', () => {
    const quest = plotHookToQuest({ premise: 'A rescue target refuses rescue', twist: 'The patron is the target', climax: 'A duel on a collapsing bridge' }, 5, 'q1');
    expect(quest).toMatchObject({ id: 'q1', name: 'A rescue target refuses rescue', description: 'A rescue target refuses rescue', status: 'not_started', notes: 'Twist (DM only): The patron is the target', createdAt: 5 });
    expect(quest.objectives.map((o) => o.text)).toEqual(['Climax: A duel on a collapsing bridge']);
  });
  it('leaves out what was not rolled', () => {
    const quest = plotHookToQuest({ premise: 'Only a premise' });
    expect(quest.objectives).toEqual([]);
    expect(quest.notes).toBe('');
  });
});
