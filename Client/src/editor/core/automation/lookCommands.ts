/** Phase 2 automation: themes and the map's look (coast style, water style, outline, vignette,
 * grading). Each command is the same call the Look panel makes (editor/core/theme/lookActions),
 * so one undo step each and the same journal. The `look.set` schema is generated from
 * LOOK_FIELDS, so a new look setting is automatable the moment it exists. Pure. */
import { BUILTIN_THEMES, LOOK_FIELDS, LOOK_KEYS, effectiveThemeId, getTheme, resetLook, resolveLook, setLook, setTheme, themeSwatches, type LookKey, type LookOverrides } from '../theme';
import type { Editor } from '../Editor';
import { AutomationError, type CommandRegistry } from './registry';
import { S, type JsonSchema } from './schema';

function fieldSchema(key: LookKey): JsonSchema {
  const f = LOOK_FIELDS[key];
  switch (f.kind) {
    case 'number':
      return (f.int ? S.int : S.num)(`${f.label} (${f.min}..${f.max}).`, { minimum: f.min, maximum: f.max });
    case 'colour':
      return S.str(`${f.label}: "#rrggbb"${f.alpha ? ' or "#rrggbbaa"' : ''}.`, { minLength: 4, maxLength: 9 });
    case 'enum':
      return S.oneOf(f.values, `${f.label}.`);
    case 'stops':
      return S.arr(S.str('"#rrggbb"'), `${f.label}: 2-4 colours, dark to light, spread evenly over brightness.`, { minItems: 2, maxItems: 4 });
  }
}

export const LOOK_ARGS_SCHEMA: JsonSchema = S.obj(Object.fromEntries(LOOK_KEYS.map((k) => [k, fieldSchema(k)])));

function current(ed: Editor) {
  const doc = ed.doc;
  return { themeId: effectiveThemeId(doc.themeId, doc.mode), overrides: doc.themeOverrides, look: resolveLook(doc.themeId, doc.themeOverrides, doc.mode) };
}

async function guard<T>(p: () => Promise<T>): Promise<T> {
  try {
    return await p();
  } catch (e) {
    if (e instanceof AutomationError) throw e;
    throw new AutomationError(e instanceof Error ? e.message : String(e));
  }
}

export function registerLookCommands(r: CommandRegistry): void {
  r.register<Record<string, never>>({
    name: 'theme.list',
    writes: [],
    description: 'The built-in themes (id, name, coast style, swatches: water, land, coast, outline) and which one the open map uses.',
    args: S.obj({}),
    needsEditor: false,
    run: (ctx) => {
      const ed = ctx.host.editor();
      return {
        current: ed ? current(ed).themeId : null,
        themes: BUILTIN_THEMES.map((t) => ({ id: t.id, name: t.name, coastStyle: resolveLook(t.id, {}).coastStyle, waterTexture: t.waterTexture, groundTexture: t.groundTexture, swatches: themeSwatches(t) })),
      };
    },
  });

  r.register<{ themeId: string; keepOverrides?: boolean }>({
    name: 'theme.set',
    writes: ['look'],
    description: 'Apply a theme to the open map (one undo step). By default its values replace every look override; keepOverrides keeps them on top.',
    args: S.obj({ themeId: S.oneOf(BUILTIN_THEMES.map((t) => t.id), 'Theme id (theme.list).'), keepOverrides: S.bool('Keep the current look overrides (default false).') }, ['themeId']),
    run: async (ctx, a) => {
      if (!getTheme(a.themeId)) throw new AutomationError(`No theme "${a.themeId}".`);
      const ed = ctx.editor();
      await guard(() => setTheme(ed, a.themeId, a.keepOverrides));
      return current(ed);
    },
  });

  r.register<LookOverrides>({
    name: 'look.set',
    writes: ['look'],
    description:
      'Override parts of the theme for the open map (one undo step): coast style (none/solid/glow/ring/ripple/hatch/dashes), coastal FX distance, coast/glow/outline colours, outline width and blend, water texture/HSV/stain/seed (randomise = a new waterSeed), ground texture and colour, vignette, colour grading (gradeAmount + gradeStops), paper. Returns the resolved look.',
    args: LOOK_ARGS_SCHEMA,
    run: async (ctx, a) => {
      if (!Object.keys(a).length) throw new AutomationError('look.set needs at least one setting.');
      const ed = ctx.editor();
      await guard(() => setLook(ed, a));
      return current(ed);
    },
  });

  r.register<{ keys?: LookKey[] }>({
    name: 'look.reset',
    writes: ['look'],
    description: "Drop look overrides so the theme's values show again: all of them, or only `keys` (one undo step).",
    args: S.obj({ keys: S.arr(S.oneOf(LOOK_KEYS), 'Settings to reset (default all).', { minItems: 1 }) }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      await guard(() => resetLook(ed, a.keys));
      return current(ed);
    },
  });
}
