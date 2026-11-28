import type { NpcRollPrefill } from '../NpcFormDialog';
import type { Creature } from '../../../types/creature';
import { DEFAULT_RELATIVE_SIZE } from '../../../types/token';

/** The NPC generator, under every slug it has been seeded as. */
export const NPC_GENERATOR_SLUGS = ['npc-builder', 'npc-quick-roll', 'quick-npc'];

export interface NpcSlotMeta {
  label: string;
  description: string;
  prefillKey: keyof NpcRollPrefill;
}

/** Which NPC field each generator output slot fills. Shared by the step-by-step wizard
 * (QuickNpcRollDialog) and the one-screen quick roll, so both put a rolled "voice" in the same
 * place. */
export const NPC_SLOT_META: Record<string, NpcSlotMeta> = {
  name: { label: 'Name', description: 'A ready-to-use character name.', prefillKey: 'name' },
  appearance: { label: 'Appearance', description: 'A memorable physical detail or first impression.', prefillKey: 'appearance' },
  occupation: { label: 'Occupation', description: 'Their trade, station, or everyday role.', prefillKey: 'occupation' },
  motivation: { label: 'Motivation', description: 'What they want badly enough to act on.', prefillKey: 'motivation' },
  secret: { label: 'Secret', description: 'Hidden leverage, danger, or a story hook.', prefillKey: 'secret' },
  alignment: { label: 'Alignment', description: 'Their broad moral outlook.', prefillKey: 'alignment' },
  personality: { label: 'Personality trait', description: 'A strong behavior players can notice.', prefillKey: 'personality' },
  trait: { label: 'Personality trait', description: 'A strong behavior players can notice.', prefillKey: 'personality' },
  pitfall: { label: 'Flaw or pitfall', description: 'A weakness that complicates their choices.', prefillKey: 'pitfall' },
  relationship: { label: 'Relationship', description: 'A useful connection to another character.', prefillKey: 'relationship' },
  history: { label: 'History hook', description: 'A past event that can pull them into play.', prefillKey: 'history' },
  voice: { label: 'Voice & mannerism', description: 'A quick roleplaying cue for the table.', prefillKey: 'description' },
  ancestry: { label: 'Ancestry', description: 'Their lineage, heritage, or people.', prefillKey: 'description' },
  age: { label: 'Age', description: 'Their age or stage of life.', prefillKey: 'description' },
  attitude: { label: 'Attitude', description: 'How they initially respond to the party.', prefillKey: 'personality' },
  ideal: { label: 'Ideal', description: 'The principle that guides their choices.', prefillKey: 'motivation' },
  bond: { label: 'Bond', description: 'A person, place, or cause they cannot abandon.', prefillKey: 'relationship' },
};

export function titleCase(value: string) {
  return value.replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function npcSlotMeta(slot: string): NpcSlotMeta {
  return NPC_SLOT_META[slot] ?? {
    label: titleCase(slot),
    description: 'An additional detail appended to the NPC notes.',
    prefillKey: 'description',
  };
}

/** Folds rolled values into one prefill. Values landing on the same field are newline-joined;
 * anything without a field of its own goes into the description as "Label: value", which is
 * what the wizard has always done. */
export function npcPrefillFromEntries(entries: Array<{ meta: NpcSlotMeta; value: string }>): NpcRollPrefill {
  const prefill: NpcRollPrefill = {};
  entries.forEach(({ meta, value }) => {
    const text = value.trim();
    if (!text) return;
    if (meta.prefillKey === 'description') {
      prefill.description = [prefill.description, `${meta.label}: ${text}`].filter(Boolean).join('\n');
    } else {
      prefill[meta.prefillKey] = [prefill[meta.prefillKey], text].filter(Boolean).join('\n');
    }
  });
  return prefill;
}

/** A brand-new NPC built straight from a prefill, for the quick roll's one-click Save.
 *
 * Field mapping and defaults are the ones NpcFormDialog produces when it opens empty, merges
 * the same prefill (applyPrefill) and is saved untouched - so saving from the preview and
 * saving after "Full form..." give the same creature. */
export function npcCreatureFromPrefill(prefill: NpcRollPrefill, now = Date.now(), id: string = crypto.randomUUID()): Creature {
  const opt = (value: string | undefined) => value?.trim() || undefined;
  return {
    id,
    category: 'npc',
    tokenImage: '',
    name: prefill.name?.trim() || 'Unnamed NPC',
    relation: 'neutral',
    importance: 'npc',
    description: opt(prefill.description),
    profession: opt(prefill.occupation),
    isCustomBuild: true,
    baseCreatureId: undefined,
    size: 'Medium',
    type: '',
    alignment: prefill.alignment?.trim() ?? '',
    ac: 10,
    hp: 10,
    hpFormula: undefined,
    speed: '30 ft',
    abilities: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
    skills: undefined,
    senses: undefined,
    passivePerception: 10,
    languages: undefined,
    cr: '',
    proficiency: 2,
    traits: opt(prefill.personality),
    level: 1,
    characterClass: undefined,
    motivations: opt(prefill.motivation),
    pitfalls: opt(prefill.pitfall),
    history: opt(prefill.history),
    appearance: opt(prefill.appearance),
    secrets: opt(prefill.secret),
    relationships: opt(prefill.relationship),
    defaultSize: DEFAULT_RELATIVE_SIZE,
    currentSize: DEFAULT_RELATIVE_SIZE,
    isFavorite: false,
    createdAt: now,
    updatedAt: now,
  };
}
