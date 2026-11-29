/** Phase 8 automation: publishing an atlas map and choosing the world's hero map - the same code
 * paths as the editor's Publish button (editor/io/publisher.ts via AutomationHost.publishProject)
 * and the Atlas page's "Make hero". Progress arrives as `publish.progress` events. */
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

export function registerPublishCommands(r: CommandRegistry): void {
  r.register<{ wait?: boolean; force?: boolean }>({
    name: 'project.publish',
    description:
      'Save, then publish the open ATLAS map: the GM render (rendered_asset_id) and - when any layer is GM-only - a player render without those layers (player_asset_id); otherwise both point at one render. Renders only what changed since the last publish (pins never need one: they are live). `wait` (default true) waits for the server to finish the PNG + tiles; false returns once uploaded. Progress: `publish.progress` events.',
    args: S.obj({
      wait: S.bool('Wait for the server to finish encoding (default true).'),
      force: S.bool('Render even if nothing changed (default false).'),
    }),
    barrier: true,
    run: async (ctx, args) => {
      const ed = ctx.editor();
      if (ed.doc.mode !== 'atlas') throw new AutomationError('Only atlas maps are published (battlemaps use project.export).');
      if (!ctx.host.publishProject) throw new AutomationError('This host cannot publish.');
      await ed.idle();
      return ctx.host.publishProject(ed, { wait: args.wait !== false, force: !!args.force }, (p) =>
        ctx.host.emit?.('publish.progress', { projectId: ed.projectId, ...p }),
      );
    },
  });

  r.register<{ worldId?: string; projectId?: string | null }>({
    name: 'atlas.setHero',
    description:
      "Choose the world's hero atlas map (shown big on the Atlas page). Defaults: the open editor's world and map. projectId null = automatic (the most recently edited top-level atlas map).",
    args: S.obj({
      worldId: S.str('World id (default: the open map\'s world).'),
      projectId: { type: ['string', 'null'], description: 'An atlas map project id of that world; null = automatic.' },
    }),
    needsEditor: false,
    run: async (ctx, args) => {
      if (!ctx.host.setAtlasHero) throw new AutomationError('This host cannot set the hero map.');
      const ed = ctx.host.editor();
      const projectId = args.projectId === undefined ? (ed?.projectId ?? null) : args.projectId;
      if (args.projectId === undefined && !ed) throw new AutomationError('Pass projectId (no map is open).');
      if (ed && args.projectId === undefined && ed.doc.mode !== 'atlas') throw new AutomationError('The open map is not an atlas map.');
      return ctx.host.setAtlasHero(args.worldId ?? null, projectId);
    },
  });
}
