/** The Atlas viewer must stay LIGHT (ED8, Plan/10 §4.9): its lazy chunk may use only the pure
 * editor modules listed below - never the editor itself (Editor, renderers, tools, workers, the
 * editor page). This walks AtlasViewer's static and dynamic imports (type-only imports are erased
 * by the compiler, so they don't count) and fails on anything else under `src/editor/` or on the
 * editor's React side. The built chunk is checked too, by e2e/tests/flows/atlas-globe.spec.ts. */
import { beforeAll, describe, expect, it } from 'vitest';

// Node-only: the app tsconfig has no node types, so reach node through untyped imports (as
// propsSheet.test.ts does).
type NodeMods = {
  existsSync(p: string): boolean;
  readFileSync(p: string, enc: 'utf8'): string;
  dirname(p: string): string;
  join(...p: string[]): string;
  relative(a: string, b: string): string;
  resolve(...p: string[]): string;
  fileURLToPath(u: string): string;
};
const nodeSpec = (s: string) => s;

/** Editor-side modules the viewer may import (pure, no Pixi editor scene, no React editor UI). */
const ALLOWED_EDITOR = [
  /^editor\/core\/atlas\/[^/]+\.ts$/,
  /^editor\/core\/document\/(pins|vector|rasterIds)\.ts$/,
  /^editor\/core\/vector\/polygon\.ts$/,
  /^editor\/core\/globe\/globeMath\.ts$/,
];
/** The app shell (in the entry chunk every page loads already) is not walked: what it pulls in is
 * not the viewer's weight. (`api/resources/mapProjects.ts` names `ConflictError` from Editor.ts,
 * which the bundler tree-shakes to that one class.) */
const SHELL = /^(api|store|routes|theme|types|utils|hooks|desktop)\//;
const FORBIDDEN = [/^components\/editor\//, /^pages\/EditorPage/, /^editor\/(render|tools|io|workers)\//, /^editor\/core\/Editor\.ts$/];

function walk(N: NodeMods, src: string, entry: string): string[] {
  const rel = (f: string) => N.relative(src, f).split('\\').join('/');
  const resolveImport = (from: string, imp: string): string | null => {
    const base = N.resolve(N.dirname(from), imp);
    for (const c of [base, `${base}.ts`, `${base}.tsx`, N.join(base, 'index.ts'), N.join(base, 'index.tsx')]) if (N.existsSync(c) && /\.(ts|tsx)$/.test(c)) return c;
    return null;
  };
  const runtimeImports = (file: string): string[] => {
    const text = N.readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
    const out: string[] = [];
    const re = /(?:^|\n)\s*(import|export)\s+(type\s+)?(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (m[2]) continue; // `import type` / `export type`: erased
      const imp = m[3] ?? m[4];
      if (imp?.startsWith('.')) out.push(imp);
    }
    return out;
  };
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    if (SHELL.test(rel(f))) continue;
    for (const imp of runtimeImports(f)) {
      const r = resolveImport(f, imp);
      if (r && !seen.has(r)) stack.push(r);
    }
  }
  return [...seen].map(rel);
}

describe('Atlas viewer chunk', () => {
  let files: string[] = [];
  beforeAll(async () => {
    const [fs, path, url] = await Promise.all([
      import(/* @vite-ignore */ nodeSpec('node:fs')),
      import(/* @vite-ignore */ nodeSpec('node:path')),
      import(/* @vite-ignore */ nodeSpec('node:url')),
    ]);
    const N: NodeMods = { existsSync: fs.existsSync, readFileSync: fs.readFileSync, dirname: path.dirname, join: path.join, relative: path.relative, resolve: path.resolve, fileURLToPath: url.fileURLToPath };
    const src = N.resolve(N.dirname(N.fileURLToPath(import.meta.url)), '../..');
    files = walk(N, src, N.join(src, 'components/atlas/AtlasViewer.tsx'));
  });

  it('walks a real graph', () => {
    expect(files).toContain('components/atlas/render/AtlasScene.ts');
    expect(files).toContain('components/atlas/render/AtlasGlobe.ts');
    expect(files).toContain('engine/shaders/globe.ts');
    expect(files).toContain('editor/core/globe/globeMath.ts');
  });

  it('never pulls in the editor', () => {
    const bad = files.filter((f) => FORBIDDEN.some((re) => re.test(f)) || (f.startsWith('editor/') && !ALLOWED_EDITOR.some((re) => re.test(f))));
    expect(bad).toEqual([]);
  });
});
