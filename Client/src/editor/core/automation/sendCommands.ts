/** Phase 7 automation: "Send to campaign map" and "Save to library" - the same code paths as the
 * editor's top-bar buttons (editor/io/battlemapSend.ts via AutomationHost.sendToMap /
 * saveToLibrary). Progress arrives as `send.progress` events. A send whose floors were changed on
 * the map page since the last send answers `{status: 'conflict', conflicts}` (nothing written);
 * call again with `choice` or per-floor `choices` - the renders are reused, not redone. */
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const CHOICES = ['replace', 'keep', 'merge'] as const;
type Choice = (typeof CHOICES)[number];

export interface SendToMapArgs {
  campaignId?: string;
  mapId?: string | null;
  newMap?: boolean;
  mapName?: string;
  gridSize?: number;
  choice?: Choice;
  choices?: Record<string, Choice>;
}

export function registerSendCommands(r: CommandRegistry): void {
  r.register<SendToMapArgs>({
    name: 'project.sendToMap',
    description:
      "Save, render every floor of the open BATTLEMAP at full size and send it to a campaign map: image, grid, walls, doors and lights (floor N -> the map floor it was sent to before). Tokens, initiative and explored fog on the map are always kept; a floor deleted in the editor stays on the map. Default target: the project's linked map in the project's campaign, else a new map. If the map page changed a floor's walls/doors/lights since the last send, returns {status:'conflict', conflicts} - call again with `choice` (all floors) or `choices` {editorFloorId: choice}: replace (the editor's), keep (the map's), merge (editor items replace same ids, map-added items stay).",
    args: S.obj({
      campaignId: S.str('Campaign id (default: the project\'s campaign).'),
      mapId: { type: ['string', 'null'], description: 'Target map id; null or omitted = the linked map, else a new one.' },
      newMap: S.bool('Always create a new map (ignores the linked map).'),
      mapName: S.str('Name of a new map (default: the project name).'),
      gridSize: S.int('Play-map px per square (5..50, default 18 or the target map\'s).', { minimum: 5, maximum: 50 }),
      choice: S.oneOf(CHOICES, 'Conflict choice for every floor.'),
      choices: { type: 'object', description: 'Conflict choice per editor floor id.', additionalProperties: S.oneOf(CHOICES) },
    }),
    barrier: true,
    run: async (ctx, args) => {
      const ed = ctx.editor();
      if (ed.doc.mode !== 'battlemap') throw new AutomationError('Only battlemaps are sent to a campaign map.');
      if (!ctx.host.sendToMap) throw new AutomationError('This host cannot send maps.');
      await ed.idle();
      return ctx.host.sendToMap(ed, args, (p) => ctx.host.emit?.('send.progress', { projectId: ed.projectId, ...p }));
    },
  });

  r.register<{ name?: string; description?: string; tags?: string[]; addTags?: string[]; gridSize?: number }>({
    name: 'project.saveToLibrary',
    description:
      "Save, render every floor and save the open BATTLEMAP to the shared map library (campaign-less), with its walls, doors and lights; saving again UPDATES the same library map. `tags` (namespace:value, e.g. env:forest, site:crypt, light:dark) replace the suggested ones (floors / size / light from the document); `addTags` add to them. World-level battlemaps (no campaign) can be saved too.",
    args: S.obj({
      name: S.str('Library name (default: the project name).'),
      description: S.str('Description.'),
      tags: S.arr(S.str(), 'All tags (replaces the suggestions).'),
      addTags: S.arr(S.str(), 'Tags added to the suggestions.'),
      gridSize: S.int('Play-map px per square (5..50, default 18).', { minimum: 5, maximum: 50 }),
    }),
    barrier: true,
    run: async (ctx, args) => {
      const ed = ctx.editor();
      if (ed.doc.mode !== 'battlemap') throw new AutomationError('Only battlemaps are saved to the map library.');
      if (!ctx.host.saveToLibrary) throw new AutomationError('This host cannot save to the library.');
      const bad = [...(args.tags ?? []), ...(args.addTags ?? [])].filter((t) => !/^[a-z0-9_-]+:[^\s:][^:]*$/i.test(t));
      if (bad.length) throw new AutomationError(`Tags must be namespace:value - got ${bad.join(', ')}`);
      await ed.idle();
      return ctx.host.saveToLibrary(ed, args, (p) => ctx.host.emit?.('send.progress', { projectId: ed.projectId, ...p }));
    },
  });
}
