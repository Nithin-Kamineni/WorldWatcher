/** Phase 9 automation for the editor's chrome: hotkeys (P1, remapped exactly like the `?` sheet
 * does - the same pure rules in keymap/keymap.ts), the command palette, the tour, and answering
 * the graphics-consent dialog (ED1ba 7: a navigation that would otherwise wait 90 s on it).
 * None of these change the document, so none records an undo step. The UI state itself lives in
 * the app (useEditorUiStore, the palette, the tour) and comes in through `AutomationHost.ux`. */
import { editorBindings, toolBindingId, type CommandKeys } from '../keymap/bindings';
import { listBindings, resetBinding, setBinding, type BindingMode, type KeymapOverrides } from '../keymap/keymap';
import { AutomationError, type AutomationContext, type CommandRegistry } from './registry';
import { S } from './schema';

export interface UxHost {
  keymap(): KeymapOverrides;
  setKeymap(next: KeymapOverrides): void;
  /** Plan/11 UI6: keys assigned to palette commands (`cmd.<name>` -> what it runs), so hotkey.list
   * shows them and hotkey.set / hotkey.reset treat them like any binding. */
  commandKeys?(): CommandKeys;
  /** Open the command palette (Ctrl+K), optionally with a query typed in. */
  openPalette(query?: string): void;
  /** Start the editor tour; false when no editor is on screen. */
  startTour(): boolean;
  /** Whether the "Use this PC's graphics card?" dialog is waiting for an answer. */
  consentPending(): boolean;
  answerConsent(choice: 'allowed' | 'basic', remember: boolean): void;
}

function ux(ctx: AutomationContext): UxHost {
  const h = ctx.host.ux;
  if (!h) throw new AutomationError('This app build has no UI host for hotkeys / palette / tour.');
  return h;
}

function defsFor(ctx: AutomationContext) {
  return editorBindings(ctx.editor().tools.values(), ctx.host.ux?.commandKeys?.() ?? {});
}

/** How many keys "Reset all hotkeys" would put back (each customised binding, command keys
 * included). */
export function customKeyCount(keymap: Record<string, unknown>): number {
  return Object.keys(keymap).length;
}

/** "wall" and "tool.wall" both name the wall tool's binding. */
function bindingId(defs: ReturnType<typeof editorBindings>, command: string): string {
  if (defs.some((d) => d.id === command)) return command;
  const asTool = toolBindingId(command);
  if (defs.some((d) => d.id === asTool)) return asTool;
  return command;
}

export function registerUxCommands(r: CommandRegistry): void {
  r.register<{ command: string; key: string; mode?: BindingMode; swap?: boolean }>({
    name: 'hotkey.set',
    title: 'Set a hotkey',
    description:
      'Bind a key to a tool or editor action, like the `?` sheet does. `command` is a binding id from hotkey.list ("tool.wall", "brush.smart", "view.fit") or a tool id ("wall"); `key` a chord ("Shift+W", "Ctrl+Alt+K", "#", "" to unbind); `mode` atlas | battlemap | both (default both - only the modes the binding exists in). One binding per key per mode: a key another binding uses fails with "Shift+W is Edit walls in battlemaps" unless `swap` (the other binding takes this one\'s old key). Browser keys (Ctrl+W/T/N/Tab, F5...) and the keys every tool shares are refused. Persists on this PC; not an undo step.',
    args: S.obj(
      {
        command: S.str('Binding id (hotkey.list) or tool id.', { minLength: 1 }),
        key: S.str('Key chord, e.g. "Shift+W"; "" unbinds.'),
        mode: S.oneOf(['atlas', 'battlemap', 'both'], 'Which map mode (default both).'),
        swap: S.bool('On a clash, give the other binding this one\'s old key (default false: fail).'),
      },
      ['command', 'key'],
    ),
    run: (ctx, a) => {
      const host = ux(ctx);
      const defs = defsFor(ctx);
      const id = bindingId(defs, a.command);
      const res = setBinding(defs, host.keymap(), id, a.key, a.mode ?? 'both', { swap: a.swap });
      if (!res.ok) throw new AutomationError(res.reason === 'clash' ? `${res.message} - pass swap: true to swap, or pick another key.` : res.message, res);
      host.setKeymap(res.overrides);
      const row = listBindings(defs, res.overrides).find((b) => b.id === id)!;
      return { command: id, atlas: row.atlas, battlemap: row.battlemap, swapped: res.swapped.map((c) => ({ command: c.id, label: c.label, mode: c.mode })) };
    },
  });

  r.register<{ command?: string }>({
    name: 'hotkey.reset',
    title: 'Reset all hotkeys',
    description: 'Put one binding (`command`, an id from hotkey.list or a tool id) - or, without it, EVERY binding - back to its default key. Persists on this PC; not an undo step.',
    args: S.obj({ command: S.str('Binding id or tool id (default: all).') }),
    // Plan/11 UI6: resetting EVERY key asks first in the palette (the `?` sheet's Reset all asks
    // too); one binding does not. Never asked over the bridge.
    confirm: (a, _ed, env) => {
      if (a.command) return null;
      const n = customKeyCount(env.keymap?.() ?? {});
      return n ? `This resets ${n} custom key${n === 1 ? '' : 's'} to the defaults, in both map modes.` : null;
    },
    run: (ctx, a) => {
      const host = ux(ctx);
      const defs = defsFor(ctx);
      const id = a.command ? bindingId(defs, a.command) : undefined;
      if (id && !defs.some((d) => d.id === id)) throw new AutomationError(`No tool or command "${a.command}" has a hotkey (see hotkey.list).`);
      host.setKeymap(resetBinding(host.keymap(), id));
      return { reset: id ?? 'all' };
    },
  });

  r.register<{ mode?: 'atlas' | 'battlemap'; customisedOnly?: boolean }>({
    name: 'hotkey.list',
    description:
      'Every remappable binding with its live key per map mode (null = the binding does not exist in that mode, "" = no key): id, label, group, hint, atlas, battlemap, customised. `mode` keeps only bindings of that mode; `customisedOnly` only the changed ones.',
    args: S.obj({ mode: S.oneOf(['atlas', 'battlemap']), customisedOnly: S.bool() }),
    run: (ctx, a) => {
      const rows = listBindings(defsFor(ctx), ux(ctx).keymap());
      return rows.filter((r) => (!a.mode || r[a.mode] !== null) && (!a.customisedOnly || r.customised));
    },
  });

  r.register<{ query?: string }>({
    name: 'palette.open',
    title: 'Open the command palette',
    description: 'Open the command palette (Ctrl+K) with "This page" (the editor\'s tools, actions and commands) first; `query` types into it.',
    args: S.obj({ query: S.str('Text to search for.') }),
    needsEditor: false,
    run: (ctx, a) => {
      ux(ctx).openPalette(a.query);
      return { open: true };
    },
  });

  r.register<Record<string, never>>({
    name: 'tour.start',
    title: 'Take the editor tour',
    description: 'Start the editor tour (the steps for this map mode: pins and territories on an atlas; walls, lights and Send on a battlemap). Esc or Skip ends it.',
    args: S.obj({}),
    run: (ctx) => {
      if (!ux(ctx).startTour()) throw new AutomationError('The editor is not on screen yet.');
      return { started: true };
    },
  });

  r.register<{ choice: 'allowed' | 'basic'; remember?: boolean }>({
    name: 'app.answerConsent',
    title: 'Answer the graphics card question',
    description:
      'Answer the "Use this PC\'s graphics card?" dialog the editor / play map show on first use (a navigation waits on it): allowed = use the GPU with the recommended profile, basic = WebGL2 low profile. `remember` (default true) keeps it on this PC. Returns whether the dialog was waiting.',
    args: S.obj({ choice: S.oneOf(['allowed', 'basic']), remember: S.bool('Remember on this PC (default true).') }, ['choice']),
    needsEditor: false,
    barrier: true,
    run: (ctx, a) => {
      const host = ux(ctx);
      const waiting = host.consentPending();
      host.answerConsent(a.choice, a.remember !== false);
      return { wasWaiting: waiting, choice: a.choice };
    },
  });
}
