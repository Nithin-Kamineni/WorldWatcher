/** F9: the automatic legend. View / read only - nothing here writes the document (`writes: []`).
 * Not in the map chat's vocabulary. */
import { editorLegend, type LegendScope } from '../legend/legendEditor';
import { AutomationError, type AutomationContext, type AutomationHost, type CommandRegistry } from './registry';
import { S } from './schema';

/** What the editor page supplies (rendererHost.ts): the card's switch and scope in the UI store. */
export interface LegendHost {
  legendState?(): { visible: boolean; scope: LegendScope };
  setLegend?(visible: boolean, scope?: LegendScope): void;
}

const host = (ctx: AutomationContext) => ctx.host as AutomationHost & LegendHost;

export function registerLegendCommands(r: CommandRegistry): void {
  r.register<{ scope?: LegendScope; player?: boolean }>({
    name: 'legend.get',
    writes: [],
    title: 'Legend',
    description:
      "The map's automatic legend (F9): sections (territories, borders, routes, water, places, symbols, areas, battle, other) of entries {id, label, swatch, count} for what is actually drawn - visible layers, the map view's hiding, pin tiers. scope 'screen' (default: the card's own scope) lists only what is in the current view, 'map' the whole map. player = a player copy (GM-only layers, pins and secret territory names dropped). Read-only.",
    args: S.obj({
      scope: S.str("'screen' (what is on screen) or 'map' (the whole map).", { enum: ['screen', 'map'] }),
      player: S.bool('A player copy: GM-only content left out.'),
    }),
    run: (ctx, a) => {
      const ed = ctx.editor();
      const scope = a.scope ?? host(ctx).legendState?.().scope ?? 'screen';
      return editorLegend(ed, { scope, viewSize: ctx.host.viewSize(), player: a.player === true });
    },
  });

  r.register<{ visible: boolean; scope?: LegendScope }>({
    name: 'legend.show',
    writes: [],
    title: 'Show the legend',
    description: "Show or hide the legend card on the map (bottom right, above the minimap; remembered on this PC), and optionally what it lists: 'screen' or 'map'.",
    args: S.obj({ visible: S.bool('Show it.'), scope: S.str("'screen' or 'map'.", { enum: ['screen', 'map'] }) }, ['visible']),
    needsEditor: false,
    run: (ctx, a) => {
      const h = host(ctx);
      if (typeof h.setLegend !== 'function') throw new AutomationError('This host cannot show the legend (the editor page provides it).');
      h.setLegend.call(ctx.host, a.visible, a.scope);
      return h.legendState?.call(ctx.host) ?? { visible: a.visible, scope: a.scope ?? 'screen' };
    },
  });
}
