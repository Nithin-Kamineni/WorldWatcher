/** Phase 8 atlas commands for the automation bridge: pins (add / update / remove / list), pin groups
 * (add / update), territory <-> faction links and the link resolver. Each runs what the pin tool,
 * its panel / menu and the layers panel run (atlas/pinActions.ts, atlas/territoryFaction.ts:
 * Editor.editVector / patch, one undo step or the batch's step), so an AI edit is
 * indistinguishable from clicks. Pins store LINKS, never names: `link.resolve` returns the live
 * names and missing flags. Pure. */
import { PIN_ENTITY_TYPES, PIN_GLYPHS, linkKey, pinGlyph, pinGroupStyle, validatePinLink, type PinGlyph, type PinItem, type PinLink } from '../document/pins';
import type { Layer } from '../document/types';
import type { Editor } from '../Editor';
import { editorLinkResolver, refreshEditorLinks, resolvedLink } from '../atlas/editorLinks';
import { addPin, addPinGroup, deletePins, pinGroups, pinLayer, updatePin, updatePinGroup } from '../atlas/pinActions';
import { collectLinks, pinTitle, type ResolvedEntity } from '../atlas/links';
import { linkTerritoryFaction, editorTerritoryColour } from '../atlas/territoryFaction';
import { AutomationError, type CommandRegistry } from './registry';
import { S, type JsonSchema } from './schema';

const HEX = /^#[0-9a-fA-F]{6}$/;

const linkSchema: JsonSchema = {
  ...S.obj({ type: S.oneOf([...PIN_ENTITY_TYPES], 'What the pin points at.'), id: S.str('The entity uuid (a map project id for "project").') }, ['type', 'id']),
  type: ['object', 'null'],
  description: 'A link {type, id}; null clears it (the pin is then flagged "unlinked").',
};
const glyphSchema: JsonSchema = { type: ['string', 'null'], enum: [...PIN_GLYPHS, null], description: 'Glyph override; null = the group\'s / the link type\'s.' };

function checkLink(raw: unknown): PinLink | null {
  if (raw === null || raw === undefined) return null;
  const l = validatePinLink(raw);
  if (!l) throw new AutomationError('link must be {type, id} with a known type and a uuid id.');
  return l;
}

function group(ed: Editor, id: string): Layer {
  const l = pinLayer(ed, id);
  if (!l) throw new AutomationError(`"${id}" is not a pin group (a pins layer).`);
  return l;
}

function pinInfo(ed: Editor, p: PinItem) {
  const layer = pinLayer(ed, p.layer);
  const resolved = p.link ? resolvedLink(ed, p.link) : undefined;
  const t = pinTitle(p, resolved);
  return {
    id: p.id,
    group: p.layer,
    x: p.x,
    y: p.y,
    link: p.link ?? null,
    name: t.state === 'ok' ? t.text : null,
    state: t.state,
    glyph: pinGlyph(p, layer),
    glyphOverride: p.glyph ?? null,
    gmOnly: !!p.gmOnly,
  };
}

function groupInfo(ed: Editor, l: Layer) {
  const s = pinGroupStyle(l);
  return { id: l.id, name: l.name, colour: s.colour, glyph: s.glyph, gmOnly: l.gmOnly, visible: l.visible, pins: ed.doc.pins.filter((p) => p.layer === l.id).length };
}

function resolvedInfo(r: ResolvedEntity | undefined, l: PinLink) {
  if (!r) return { ...l, state: 'loading', missing: false, name: null };
  return { type: l.type, id: l.id, state: r.missing ? 'missing' : 'ok', missing: r.missing, name: r.name, subtitle: r.subtitle ?? null, campaignName: r.campaignName ?? null, colour: r.colour ?? null, playerVisible: r.playerVisible };
}

export function registerPinCommands(r: CommandRegistry): void {
  r.register<{ x: number; y: number; link?: unknown; group?: string; glyph?: PinGlyph | null; gmOnly?: boolean }>({
    name: 'pin.add',
    writes: ['pins', 'layers'],
    description:
      'Place an atlas pin at (x, y) world px (the marker\'s tip), like the pin tool (N). `link` points it at an article, NPC, faction, quest, battle map, note or detail map ({type, id}; the pin shows the entity\'s LIVE name - see link.resolve); without one it is flagged unlinked. Goes on `group` (a pins layer), else the active / first visible group, else a new "Pins" group. One undo step. Returns the pin.',
    args: S.obj({ x: S.num('World px.'), y: S.num('World px.'), link: linkSchema, group: S.str('A pin group (pins layer) id.'), glyph: glyphSchema, gmOnly: S.bool('Hidden from players (default false).') }, ['x', 'y']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const link = checkLink(a.link);
      if (a.group) group(ed, a.group);
      const pin = await addPin(ed, { x: a.x, y: a.y, link, glyph: a.glyph ?? null, gmOnly: !!a.gmOnly, layer: a.group });
      if (!pin) throw new AutomationError(ed.vectorEditBlocker('pins', a.group ?? ed.activeLayerId) ?? 'Could not place the pin.');
      return pinInfo(ed, pin);
    },
  });

  r.register<{ id: string; x?: number; y?: number; link?: unknown; group?: string; glyph?: PinGlyph | null; gmOnly?: boolean }>({
    name: 'pin.update',
    description: 'Change a pin: move it (x, y), relink it (`link`, null clears), move it to another `group`, set or clear its glyph override, or its GM-only flag. One undo step. Returns the pin.',
    args: S.obj({ id: S.str('Pin id.'), x: S.num('World px.'), y: S.num('World px.'), link: linkSchema, group: S.str('A pin group id.'), glyph: glyphSchema, gmOnly: S.bool('Hidden from players.') }, ['id']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const p = ed.vectorItem('pins', a.id);
      if (!p) throw new AutomationError(`No pin "${a.id}".`);
      if (a.group) group(ed, a.group);
      const changes: Parameters<typeof updatePin>[2] = {};
      if (a.x !== undefined) changes.x = a.x;
      if (a.y !== undefined) changes.y = a.y;
      if ('link' in a) changes.link = checkLink(a.link);
      if (a.group !== undefined) changes.layer = a.group;
      if ('glyph' in a) changes.glyph = a.glyph ?? null;
      if (a.gmOnly !== undefined) changes.gmOnly = a.gmOnly;
      const next = await updatePin(ed, a.id, changes);
      if (!next) throw new AutomationError(ed.vectorEditBlocker('pins', p.layer) ?? 'Could not update the pin.');
      return pinInfo(ed, next);
    },
  });

  r.register<{ ids: string[] }>({
    name: 'pin.remove',
    description: 'Delete pins by id (unknown ids are ignored). One undo step. Returns { removed, remaining }.',
    args: S.obj({ ids: S.arr(S.str(), 'Pin ids.', { minItems: 1, maxItems: 10000 }) }, ['ids']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const removed = await deletePins(ed, a.ids);
      return { removed, remaining: ed.doc.pins.length };
    },
  });

  r.register<{ group?: string }>({
    name: 'pin.list',
    writes: [],
    description: 'Every pin (optionally in one group) with its link, live name and state ("ok", "missing" = the entity was deleted, "unlinked", "loading"), glyph and GM-only flag, plus the pin groups. Returns { total, pins, groups }.',
    args: S.obj({ group: S.str('A pin group id.') }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (a.group) group(ed, a.group);
      const pins = ed.doc.pins.filter((p) => !a.group || p.layer === a.group).map((p) => pinInfo(ed, p));
      return { total: pins.length, pins, groups: pinGroups(ed).map((l) => groupInfo(ed, l)) };
    },
  });

  r.register<{ name: string; colour?: string; glyph?: PinGlyph; gmOnly?: boolean }>({
    name: 'pinGroup.add',
    writes: ['pins', 'layers'],
    description: 'Add a pin group (a "pins" layer: its colour and glyph style every pin in it; GM-only hides the whole group from players) and make it active. Suggested: Cities, Dungeons, Quests, GM notes (GM-only). One undo step. Returns the group.',
    args: S.obj({ name: S.str('Group name.', { minLength: 1, maxLength: 80 }), colour: S.str('"#rrggbb".'), glyph: S.oneOf([...PIN_GLYPHS], 'The group\'s glyph ("pin" = by link type).'), gmOnly: S.bool('GM-only group (default false).') }, ['name']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (a.colour !== undefined && !HEX.test(a.colour)) throw new AutomationError(`colour must be "#rrggbb", got "${a.colour}".`);
      const id = await addPinGroup(ed, a);
      return groupInfo(ed, group(ed, id));
    },
  });

  r.register<{ id: string; name?: string; colour?: string; glyph?: PinGlyph; gmOnly?: boolean; visible?: boolean }>({
    name: 'pinGroup.update',
    description: 'Change a pin group: name, colour, glyph, GM-only, visible. One undo step. Returns the group. (Delete a group with layer commands; its pins go with it.)',
    args: S.obj({ id: S.str('Pin group id.'), name: S.str('Group name.', { minLength: 1, maxLength: 80 }), colour: S.str('"#rrggbb".'), glyph: S.oneOf([...PIN_GLYPHS]), gmOnly: S.bool('GM-only group.'), visible: S.bool('Shown in the editor.') }, ['id']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      group(ed, a.id);
      if (a.colour !== undefined && !HEX.test(a.colour)) throw new AutomationError(`colour must be "#rrggbb", got "${a.colour}".`);
      const l = await updatePinGroup(ed, a.id, a);
      return groupInfo(ed, l ?? group(ed, a.id));
    },
  });

  r.register<{ id: string; factionId: string | null; gmOnly?: boolean }>({
    name: 'territory.linkFaction',
    writes: ['territories'],
    description:
      'Link a territory to a faction (any campaign of this world; it then draws in the faction\'s colour while keeping its own border style and opacity), or clear the link with factionId null. gmOnly marks a secret faction: players see the shape but neither the link nor the name. One undo step. Returns { id, factionId, gmOnly, colour }.',
    args: S.obj({ id: S.str('Territory id.'), factionId: { type: ['string', 'null'], description: 'A faction uuid, or null to clear.' }, gmOnly: S.bool('Secret faction.') }, ['id', 'factionId']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (!ed.vectorItem('regions', a.id)) throw new AutomationError(`No territory "${a.id}".`);
      if (a.factionId && !validatePinLink({ type: 'faction', id: a.factionId })) throw new AutomationError('factionId must be a uuid.');
      const next = await linkTerritoryFaction(ed, a.id, a.factionId, a.gmOnly);
      if (!next) throw new AutomationError(ed.vectorEditBlocker('regions', ed.vectorItem('regions', a.id)!.layer) ?? 'Could not link the faction.');
      return { id: next.id, factionId: next.factionId ?? null, gmOnly: !!next.gmOnly, colour: editorTerritoryColour(ed, next) };
    },
  });

  r.register<{ links?: Array<{ type: string; id: string }>; refresh?: boolean; timeoutMs?: number }>({
    name: 'link.resolve',
    description:
      'Resolve links to their LIVE names (and missing flags: the entity was deleted) through the editor\'s resolver - by default every link the map references (pins, territory factions, detail maps). refresh: drop the cache first (names changed elsewhere). Waits for the answers (up to timeoutMs, default 5000). Returns { links: [{type, id, state, missing, name, ...}] }.',
    args: S.obj({ links: S.arr(linkSchema, 'Links to resolve; default: the document\'s.', { maxItems: 500 }), refresh: S.bool('Re-fetch instead of using the cache.'), timeoutMs: S.int('Max wait.', { minimum: 0, maximum: 30000 }) }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const resolver = editorLinkResolver(ed);
      if (!resolver) throw new AutomationError('No link resolver: open the map from a world (atlas maps only).');
      const links = a.links?.length ? a.links.map((l) => checkLink(l)!).filter(Boolean) : null;
      if (a.refresh) refreshEditorLinks(ed, links ? links.map(linkKey) : undefined);
      const want = links ?? collectLinks(ed.doc);
      resolver.request(want);
      const deadline = Date.now() + (a.timeoutMs ?? 5000);
      while (want.some((l) => !resolver.get(l)) && Date.now() < deadline) await new Promise((res) => setTimeout(res, 25));
      return { links: want.map((l) => resolvedInfo(resolver.get(l), l)) };
    },
  });
}

