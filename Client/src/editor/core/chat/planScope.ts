/** The map chat's scope guard (Plan 12 S1, checklist NM2).
 *
 * 2026-12-02: asked for "3 kingdoms on the island", the chat hand-drew territories AND re-ran
 * `landmass.generate`, which replaced the island. Three defences, all here and all pure:
 *
 * 1. EFFECTS - every command declares what it writes (automation/writeScopes.ts); a step's effects
 *    are the union of its commands' (`stepEffects`), shown on the plan card ("Will change:
 *    territories (new layer)").
 * 2. SCOPE - `requestedScopes(text)` reads what the DM asked for (keywords + synonyms; a word after
 *    "on / in / across the ..." is WHERE, not WHAT, so "on the island" does not ask for land). A
 *    step writing something not asked for starts UNTICKED with a warning. The DM may tick it.
 * 3. PROTECTION - Protect land (on by default once the map has land) and fully locked layers make
 *    scopes untouchable: such a step is blocked (can't be ticked) and `guardedRunner` refuses any
 *    batch that writes one, whatever the card says (defence in depth).
 *
 * No React, no DOM. */
import type { BatchResult, CommandCall } from '../automation/registry';
import { SCOPE_LAYER_KINDS, WRITE_SCOPES, WRITE_SCOPE_LABELS, scopeListText, type WriteScope } from '../automation/writeScopes';
import type { PlanCommand } from '../../../components/editor/chat/mapChatProtocol';
import type { PlanGuard, PlanRunner } from './planPreview';

/** What a command call writes, or undefined when it declares nothing (`CommandRegistry.writesOf`). */
export type WritesLookup = (name: string, args?: unknown) => readonly WriteScope[] | undefined;

export interface StepEffects {
  /** What the step changes, in WRITE_SCOPES order, without `layers`. */
  scopes: WriteScope[];
  /** One of its commands adds (or may add) a layer. */
  newLayer: boolean;
  /** Commands that declare nothing (shown as "unknown"; never the case for the vocabulary). */
  unknown: string[];
}

const order = (set: Set<WriteScope>): WriteScope[] => WRITE_SCOPES.filter((s) => set.has(s));

export function stepEffects(commands: readonly PlanCommand[], writesOf: WritesLookup): StepEffects {
  const scopes = new Set<WriteScope>();
  const unknown: string[] = [];
  let newLayer = false;
  for (const c of commands) {
    const w = writesOf(c.name, c.args);
    if (!w) {
      if (!unknown.includes(c.name)) unknown.push(c.name);
      continue;
    }
    for (const s of w) {
      if (s === 'layers') newLayer = true;
      else scopes.add(s);
    }
  }
  return { scopes: order(scopes), newLayer, unknown };
}

/** The union over steps (the card header: what the whole plan changes). */
export function planEffects(steps: ReadonlyArray<readonly PlanCommand[]>, writesOf: WritesLookup): StepEffects {
  const scopes = new Set<WriteScope>();
  const unknown = new Set<string>();
  let newLayer = false;
  for (const cmds of steps) {
    const e = stepEffects(cmds, writesOf);
    e.scopes.forEach((s) => scopes.add(s));
    e.unknown.forEach((u) => unknown.add(u));
    newLayer ||= e.newLayer;
  }
  return { scopes: order(scopes), newLayer, unknown: [...unknown] };
}

/** "territories (new layer)", "land, rivers & lakes", "" (changes nothing on the map). */
export function effectsText(e: StepEffects): string {
  const parts = e.scopes.map((s) => WRITE_SCOPE_LABELS[s]);
  if (!parts.length && e.newLayer) parts.push('layers');
  if (e.unknown.length) parts.push(`unknown (${e.unknown.join(', ')})`);
  if (!parts.length) return '';
  return `${parts.join(', ')}${e.newLayer && e.scopes.length ? ' (new layer)' : ''}`;
}

// ------------------------------------------------------------------ what the DM asked for

/** Never warned about: adding a layer to hold what was asked for, and the map's tags. */
export const ALWAYS_ALLOWED: ReadonlySet<WriteScope> = new Set<WriteScope>(['layers', 'tags']);

/** `'all'` = the request is about the whole map (or could not be read): nothing is out of scope. */
export type RequestedScopes = ReadonlySet<WriteScope> | 'all';

/** Keyword -> the scopes it asks for. Patterns are matched on lower-case words (plurals included). */
const KEYWORDS: ReadonlyArray<{ re: RegExp; scopes: WriteScope[] }> = [
  // territories: a kingdom is also NAMED, so labels come with it
  { re: /\b(kingdoms?|realms?|empires?|territor(?:y|ies)|borders?|provinces?|nations?|countr(?:y|ies)|dominions?|duch(?:y|ies)|factions?|regions?|states|clans?|domains?)\b/g, scopes: ['territories', 'labels'] },
  { re: /\b(coast(?:line)?s?|islands?|isles?|archipelagos?|continents?|landmass(?:es)?|land|shores?|peninsulas?|bays?|seas?|oceans?|beach(?:es)?|capes?|fjords?|gulfs?|straits?)\b/g, scopes: ['land'] },
  { re: /\b(mountains?|mountain ranges?|hills?|ridges?|peaks?|highlands?|plateaus?|volcano(?:es|s)?|volcanic)\b/g, scopes: ['elevation', 'symbols'] },
  { re: /\b(heights?|elevation|relief|valleys?|terrain)\b/g, scopes: ['elevation'] },
  { re: /\b(rivers?|lakes?|streams?|ponds?|freshwater|waterfalls?|deltas?|tributar(?:y|ies))\b/g, scopes: ['water'] },
  { re: /\b(forests?|woods?|woodlands?|trees?|jungles?|stamps?|icons?|symbols?|props?|scatter|decorat\w*|ruins?|castles?|towers?|buildings?|farms?)\b/g, scopes: ['symbols'] },
  { re: /\b(towns?|cit(?:y|ies)|villages?|settlements?|capitals?|ports?|hamlets?)\b/g, scopes: ['symbols', 'labels'] },
  { re: /\b(paint|texture[sd]?|biomes?|deserts?|grass(?:land)?s?|snow|tundra|swamps?|marsh(?:es)?|ground|fields?|steppes?|savann?ah?s?)\b/g, scopes: ['ground'] },
  { re: /\b(colou?rs?|tint)\b/g, scopes: ['ground', 'look'] },
  { re: /\b(roads?|paths?|trails?|routes?|highways?|tracks?|trade routes?)\b/g, scopes: ['paths'] },
  { re: /\b(names?|label(?:s|led)?|text|titles?|rename)\b/g, scopes: ['labels'] },
  { re: /\b(pins?|markers?)\b/g, scopes: ['pins'] },
  // Plan 12 S8: magic.generate writes ley lines (paths), nexuses (pins), zones (territories), names
  { re: /\b(magic(?:al)?|ley ?lines?|nexus(?:es)?|planar|thin places?|floating islands?|sky islands?|arcane)\b/g, scopes: ['paths', 'pins', 'territories', 'labels'] },
  { re: /\b(compass(?:es)?|compass roses?|scale ?bars?|frames?|cartouches?|legends?|grids?|windroses?|rhumb lines?|boxes)\b/g, scopes: ['cartography'] },
  { re: /\b(unexplored|fog|blackout|hidden areas?|reveal|explored)\b/g, scopes: ['unexplored'] },
  { re: /\b(themes?|styles?|looks?|palettes?|vignette|parchment|depth bands?|contours?|hill ?shad\w*|prettier|nicer|moodier|darker|lighter)\b/g, scopes: ['look'] },
  { re: /\b(globe|canvas|resize|crop|bigger map|wider)\b/g, scopes: ['canvas'] },
  { re: /\b(tags?)\b/g, scopes: ['tags'] },
];

/** Phrases that mean "the whole map": nothing is out of scope. */
const EVERYTHING = /\b(everything|whole map|entire map|full map|new map|from scratch|start over|start again|redo the map|rebuild|regenerate the map|(?:make|create|build|generate|design|draw) (?:me )?(?:a|an|the|my) (?:(?!of\b|on\b|in\b|for\b|across\b)\w+ ){0,3}(?:map|world))\b/;

/** A word after one of these (with at most a few articles / adjectives between) says WHERE, not
 * what to change: "kingdoms on the island", "towns along the coast". Not 'to' / 'into': in
 * "divide it into realms" and "switch to a darker theme" they name the result. */
const LOCATIVE = new Set([
  'on', 'in', 'across', 'over', 'along', 'around', 'near', 'onto', 'inside', 'within', 'throughout', 'at', 'beside', 'by', 'between', 'among', 'upon', 'off',
  'from', 'of', 'beyond', 'past', 'behind', 'under', 'above', 'below', 'through', 'nearest', 'next',
  // verbs whose object is the place, not the change: "divide the island", "label the rivers"
  'divide', 'split', 'partition', 'cover', 'fill', 'populate', 'dot', 'sprinkle', 'label', 'name', 'describe',
]);
/** Words that end a locative phrase when walking back: a new instruction starts. */
const STOP = new Set(['and', 'then', 'with', 'also', 'plus', 'or', 'but', 'add', 'make', 'draw', 'create', 'put', 'place', 'paint', 'raise', 'give', 'build', 'generate', 'change', 'move', 'remove', 'delete', 'erase']);

function isLocative(before: string): boolean {
  const tokens = before.split(/(\s+|[,.;:!?()])/).map((t) => t.trim()).filter(Boolean);
  for (let k = tokens.length - 1, seen = 0; k >= 0 && seen < 4; k--, seen++) {
    const t = tokens[k];
    if (/^[,.;:!?()]$/.test(t) || STOP.has(t)) return false;
    if (LOCATIVE.has(t)) return true;
  }
  return false;
}

/** What the DM's message asks to change. `images`: a sketch asks for land, a mood picture for the
 * look. Nothing recognisable (or "everything", "a new map") = 'all'. Pure. */
export function requestedScopes(text: string, images: ReadonlyArray<{ role?: string }> = []): RequestedScopes {
  const t = ` ${(text ?? '').toLowerCase().replace(/[‘’]/g, "'")} `;
  if (EVERYTHING.test(t)) return 'all';
  const out = new Set<WriteScope>();
  for (const { re, scopes } of KEYWORDS) {
    re.lastIndex = 0;
    for (let m = re.exec(t); m; m = re.exec(t)) {
      if (isLocative(t.slice(0, m.index))) continue;
      scopes.forEach((s) => out.add(s));
    }
  }
  for (const img of images) {
    if (img.role === 'sketch') out.add('land');
    else if (img.role === 'mood') out.add('look');
    else if (img.role === 'reference') {
      out.add('territories');
      out.add('labels');
    }
  }
  return out.size ? out : 'all';
}

/** The step's scopes the DM did not ask for. */
export function outOfScope(e: StepEffects, requested: RequestedScopes): WriteScope[] {
  if (requested === 'all') return [];
  return e.scopes.filter((s) => !ALWAYS_ALLOWED.has(s) && !requested.has(s));
}

export const scopeWarningText = (scopes: readonly WriteScope[]): string => {
  const t = scopeListText(scopes);
  return `Changes ${t} - you didn't ask for that`;
};

// ------------------------------------------------------------------ protection

/** What Protect land keeps the chat away from. */
export const PROTECT_LAND_SCOPES: readonly WriteScope[] = ['land', 'elevation'];
export const PROTECT_LAND_REASON = "Protect land is on - turn it off in the chat's ⋯ menu to allow this";

/** Scope -> why it can't be written now. */
export type ProtectedScopes = ReadonlyMap<WriteScope, string>;

/** Protect land, plus every scope whose layers are ALL locked (a scope with no layer of its kind
 * is not protected by a lock - the command would make one). */
export function protectedScopes(opts: { protectLand: boolean; layers?: ReadonlyArray<{ kind: string; locked?: boolean; name?: string }> }): Map<WriteScope, string> {
  const out = new Map<WriteScope, string>();
  if (opts.protectLand) for (const s of PROTECT_LAND_SCOPES) out.set(s, PROTECT_LAND_REASON);
  const layers = opts.layers ?? [];
  for (const s of WRITE_SCOPES) {
    if (out.has(s)) continue;
    const kinds = SCOPE_LAYER_KINDS[s];
    if (!kinds) continue;
    const of = layers.filter((l) => kinds.includes(l.kind as never));
    if (of.length && of.every((l) => l.locked)) {
      const name = of.length === 1 && of[0].name ? `The ${of[0].name} layer is` : `Every ${WRITE_SCOPE_LABELS[s]} layer is`;
      out.set(s, `${name} locked - unlock it to allow this`);
    }
  }
  return out;
}

/** Why these commands can't run (the first protected scope they write), or null. */
export function blockedReason(commands: ReadonlyArray<{ name: string; args?: unknown }>, writesOf: WritesLookup, prot: ProtectedScopes): string | null {
  if (!prot.size) return null;
  for (const c of commands) for (const s of writesOf(c.name, c.args) ?? []) {
    const why = prot.get(s);
    if (why) return why;
  }
  return null;
}

/** The PlanGuard a PlanPreview takes: effects + scope warning per step, and the live block. */
export function createPlanGuard(opts: { writesOf: WritesLookup; requested: RequestedScopes; protectedNow: () => ProtectedScopes }): PlanGuard {
  return {
    effects: (cmds) => effectsText(stepEffects(cmds, opts.writesOf)),
    planEffects: (steps) => effectsText(planEffects(steps, opts.writesOf)),
    warning: (cmds) => {
      const out = outOfScope(stepEffects(cmds, opts.writesOf), opts.requested);
      return out.length ? scopeWarningText(out) : null;
    },
    blocked: (cmds) => blockedReason(cmds, opts.writesOf, opts.protectedNow()),
  };
}

/** Defence in depth: a runner that refuses any batch writing a protected scope - the card's
 * checkbox is not the only thing standing between the chat and the land. */
export function guardedRunner(runner: PlanRunner, blocked: (calls: CommandCall[]) => string | null): PlanRunner {
  return {
    ...runner,
    run: async (calls, opts): Promise<BatchResult> => {
      const why = blocked(calls);
      if (why) return { ok: false, results: [], failedIndex: 0, error: `Refused: ${why}`, steps: 0 };
      return runner.run(calls, opts);
    },
  };
}

// ------------------------------------------------------------------ which request a plan answers

export interface RequestMessage {
  role: 'user' | 'assistant';
  text: string;
  images?: ReadonlyArray<{ role?: string }>;
  plan?: { planId: string } | null;
}

/** The DM's message a plan answers: the last user message before the assistant message carrying
 * it - or, for a plan still in its turn (not stored yet), the last user message. */
export function requestFor(messages: readonly RequestMessage[], planId: string): { text: string; images: ReadonlyArray<{ role?: string }> } | null {
  let end = messages.findIndex((m) => m.role === 'assistant' && m.plan?.planId === planId);
  if (end < 0) end = messages.length;
  for (let i = end - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user') return { text: m.text ?? '', images: m.images ?? [] };
  }
  return null;
}
