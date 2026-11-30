/** Target T6 (Plan/11 §2.3): no menu, button or status readout in the editor's chrome may write
 * a keyboard shortcut as a literal.
 *
 * Why a source scan rather than a render test: there is no DOM testing in this project (CLAUDE.md
 * - `npm test` is node-only), and the failure this guards against is not a rendering bug anyway.
 * It is a maintenance one: the Map menu said `secondary="#"` for the grid and `secondary="Ctrl+0"`
 * for fit, so remapping either key in the `?` sheet left the menu confidently telling the DM the
 * old one. Every hint now comes from `useEditorKeymap().keyFor(...)` through `<MenuKey>` or
 * `withKey(...)`, and this keeps it that way.
 *
 * Fixed keys that genuinely cannot be remapped (Ctrl+K) live as named constants in
 * `keymap/bindings.ts`; using the constant passes, retyping the chord does not. */
import { describe, expect, it } from 'vitest';

/** The chrome that shows keys, as source text. A new menu or bar belongs in this glob - Vite
 * inlines each match, so the test needs no filesystem and runs in node like every other one. */
const SOURCES = import.meta.glob('./{EditorTopBar,EditorMapMenu,EditorViewMenu,EditorViewCluster,EditorStatusBar,EditorTitleBlock,HistoryPopover,EditorOutputMenu,EditorCanvasChrome,MenuBits}.tsx', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const CHROME_FILES = [
  'EditorTopBar.tsx',
  'EditorMapMenu.tsx',
  'EditorViewMenu.tsx',
  'EditorViewCluster.tsx',
  'EditorStatusBar.tsx',
  'EditorTitleBlock.tsx',
  'HistoryPopover.tsx',
  'EditorOutputMenu.tsx',
  'EditorCanvasChrome.tsx',
  'MenuBits.tsx',
];

/** Line comments, block comments and JSX text are prose - a doc comment may name a key. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** Every single- or double-quoted string literal (template literals included, as a whole). */
function stringLiterals(src: string): string[] {
  return (src.match(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g) ?? []).map((s) => s.slice(1, -1));
}

/** A modifier chord: Ctrl+Z, Alt+G, Ctrl+Shift+E, Ctrl+Alt+S. */
const CHORD = /\b(Ctrl|Cmd|Alt|Shift|Meta)\+[A-Za-z0-9[\]#?=+-]/;

/** A bare key hint standing on its own as an attribute value: secondary="#", secondary="Tab". */
const BARE_HINT = /\b(?:secondary|label|primary)=["'](?:#|\?|Tab|Enter|Esc|Del|Home|End|Space|[A-Z]|F\d{1,2})["']/;

function sourceOf(file: string): string {
  const hit = Object.entries(SOURCES).find(([path]) => path.endsWith(`/${file}`));
  if (!hit) throw new Error(`${file} is on the chrome list but the glob did not match it`);
  return hit[1];
}

describe('editor chrome never hard-codes a key (T6)', () => {
  for (const file of CHROME_FILES) {
    it(`${file} takes its key hints from the keymap`, () => {
      const src = stripComments(sourceOf(file));
      const chords = stringLiterals(src).filter((s) => CHORD.test(s));
      expect(chords, `${file} writes a key chord as a literal; use keys.keyFor(...) / withKey(...) / <MenuKey>`).toEqual([]);
      expect(BARE_HINT.test(src), `${file} writes a bare key hint as an attribute; use <MenuKey k={keys.keyFor(...)} />`).toBe(false);
    });
  }

  it('the list and the glob agree', () => {
    expect(Object.keys(SOURCES).length).toBe(CHROME_FILES.length);
  });
});
