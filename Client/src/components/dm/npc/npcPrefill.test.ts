import { describe, expect, it } from 'vitest';
import { npcCreatureFromPrefill, npcPrefillFromEntries, npcSlotMeta } from './npcPrefill';

describe('npcPrefillFromEntries', () => {
  it('maps slots to fields, joins repeats, and files extras under the description', () => {
    const prefill = npcPrefillFromEntries([
      { meta: npcSlotMeta('name'), value: 'Mira Fenn' },
      { meta: npcSlotMeta('motivation'), value: 'Pay off a debt' },
      { meta: npcSlotMeta('ideal'), value: 'Loyalty' },
      { meta: npcSlotMeta('voice'), value: 'Whispers' },
      { meta: npcSlotMeta('favourite_food'), value: 'Eel pie' },
      { meta: npcSlotMeta('secret'), value: '   ' },
    ]);
    expect(prefill).toEqual({
      name: 'Mira Fenn',
      motivation: 'Pay off a debt\nLoyalty',
      description: 'Voice & mannerism: Whispers\nFavourite Food: Eel pie',
    });
  });
});

describe('npcCreatureFromPrefill', () => {
  it('builds a saveable NPC with the form defaults', () => {
    const npc = npcCreatureFromPrefill({ name: ' Mira ', occupation: 'Smuggler', personality: 'Blunt', secret: 'Owes the guild' }, 1000, 'id-1');
    expect(npc).toMatchObject({ id: 'id-1', category: 'npc', name: 'Mira', profession: 'Smuggler', traits: 'Blunt', secrets: 'Owes the guild', relation: 'neutral', importance: 'npc', isCustomBuild: true, ac: 10, hp: 10, createdAt: 1000, updatedAt: 1000 });
    expect(npc.motivations).toBeUndefined();
    expect(npc.currentSize).toBe(npc.defaultSize);
  });
  it('never saves a nameless NPC', () => {
    expect(npcCreatureFromPrefill({}).name).toBe('Unnamed NPC');
  });
});
