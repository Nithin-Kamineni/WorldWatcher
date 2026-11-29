/** Phase 7 automation: battlemap floors - the same calls as the layers panel's floor switcher
 * (battle/floors.ts), one undo step each (`floor.setActive` is view state, not an edit). */
import { addFloor, listFloors, moveFloor, removeFloor, renameFloor } from '../battle/floors';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const FLOOR_ID = S.str('A floor id (floor.list).');

export function registerFloorCommands(r: CommandRegistry): void {
  const battlemap = (ctx: { editor(): import('../Editor').Editor }) => {
    const ed = ctx.editor();
    if (ed.doc.mode !== 'battlemap') throw new AutomationError('Floors are a battlemap feature.');
    return ed;
  };
  const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof AutomationError) throw e;
      throw new AutomationError(e instanceof Error ? e.message : String(e));
    }
  };

  r.register<Record<string, never>>({
    name: 'floor.list',
    description: "The open battlemap's floors in send order (index 0 = the map's first floor), each with its layer count; `active` = the floor the editor shows and edits.",
    args: S.obj({}),
    run: (ctx) => {
      const ed = battlemap(ctx);
      return { floors: listFloors(ed), activeFloorId: ed.activeFloorId };
    },
  });

  r.register<{ name?: string }>({
    name: 'floor.add',
    description: 'Add a floor after the last one, with its own Walls and Lights layers, and show it (new layers go on the shown floor).',
    args: S.obj({ name: S.str('Floor name (default "Floor N").') }),
    run: (ctx, args) => wrap(async () => {
      const f = await addFloor(battlemap(ctx), args.name);
      return { floorId: f.id, name: f.name };
    }),
  });

  r.register<{ floorId: string; name: string }>({
    name: 'floor.rename',
    description: 'Rename a floor.',
    args: S.obj({ floorId: FLOOR_ID, name: S.str('New name.') }, ['floorId', 'name']),
    run: (ctx, args) => wrap(async () => {
      await renameFloor(battlemap(ctx), args.floorId, args.name);
      return { ok: true };
    }),
  });

  r.register<{ floorId: string; index: number }>({
    name: 'floor.move',
    description: 'Move a floor to a position in the floor list (the campaign map\'s floor order on the next send).',
    args: S.obj({ floorId: FLOOR_ID, index: S.int('New 0-based index.') }, ['floorId', 'index']),
    run: (ctx, args) => wrap(async () => {
      await moveFloor(battlemap(ctx), args.floorId, args.index);
      return { floors: listFloors(ctx.editor()).map((f) => f.id) };
    }),
  });

  r.register<{ floorId: string }>({
    name: 'floor.remove',
    description: 'Delete a floor with its layers and everything on them (one undo step). The last floor cannot be deleted. A campaign map it was sent to keeps its copy.',
    args: S.obj({ floorId: FLOOR_ID }, ['floorId']),
    run: (ctx, args) => wrap(async () => {
      await removeFloor(battlemap(ctx), args.floorId);
      return { floors: listFloors(ctx.editor()).map((f) => f.id), activeFloorId: ctx.editor().activeFloorId };
    }),
  });

  r.register<{ floorId: string }>({
    name: 'floor.setActive',
    description: 'Show (and edit) a floor: the scene draws only its layers and the layers panel lists only them.',
    args: S.obj({ floorId: FLOOR_ID }, ['floorId']),
    run: (ctx, args) => {
      const ed = battlemap(ctx);
      if (!listFloors(ed).some((f) => f.id === args.floorId)) throw new AutomationError(`No floor ${args.floorId}.`);
      ed.setActiveFloor(args.floorId);
      return { activeFloorId: ed.activeFloorId };
    },
  });
}
