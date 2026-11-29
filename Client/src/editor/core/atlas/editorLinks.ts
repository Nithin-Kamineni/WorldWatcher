/** The editor's atlas context (Phase 8): ONE link resolver per editor page plus the world it
 * searches, kept beside the editor (WeakMap, like the selections) so the pin tool, the pin and
 * territory renderers, the panels and the automation commands all share it without the Editor
 * class knowing about atlas links.
 *
 * `attachEditorLinks` asks for every link the document references on load, then for the links of
 * every pin / territory a vector delta puts (undo, automation and journal replay included), so a
 * renderer finds a link resolved or in flight. Renderers key on `resolver.version`, never on
 * `editor.version`. React hears one `editor.emit()` per landed batch (rare; never per move).
 *
 * Pure TS (no React, no Pixi). */
import { linkKey, type PinItem, type PinLink } from '../document/pins';
import type { RegionItem, VectorCollection, VectorDelta } from '../document/vector';
import type { Editor } from '../Editor';
import { collectLinks, type LinkResolver, type ResolvedEntity } from './links';

export interface EditorAtlasContext {
  worldId: string;
  resolver: LinkResolver;
}

const contexts = new WeakMap<object, EditorAtlasContext>();

export function editorAtlas(editor: object): EditorAtlasContext | null {
  return contexts.get(editor) ?? null;
}

export function editorLinkResolver(editor: object): LinkResolver | null {
  return contexts.get(editor)?.resolver ?? null;
}

/** Links a delta's put items reference (pins' links, territories' factions / detail maps). */
export function deltaLinks(coll: VectorCollection, delta: VectorDelta): PinLink[] {
  if (coll === 'pins') return collectLinks({ pins: delta.put as PinItem[], regions: [] });
  if (coll === 'regions') return collectLinks({ pins: [], regions: delta.put as RegionItem[] });
  return [];
}

/** Install the context; returns the detach. Requests the document's links now and on every
 * pins / regions delta; one `editor.emit()` per landed batch. */
export function attachEditorLinks(editor: Editor, ctx: EditorAtlasContext): () => void {
  contexts.set(editor, ctx);
  const { resolver } = ctx;
  resolver.request(collectLinks(editor.doc));
  const offVector = editor.onVector((coll, delta) => {
    if (coll === null || delta === null) resolver.request(collectLinks(editor.doc));
    else if (coll === 'pins' || coll === 'regions') {
      const links = deltaLinks(coll, delta);
      if (links.length) resolver.request(links);
    }
  });
  const offLanded = resolver.subscribe(() => editor.emit());
  return () => {
    offVector();
    offLanded();
    if (contexts.get(editor) === ctx) contexts.delete(editor);
  };
}

const stale = new WeakMap<object, Map<string, ResolvedEntity>>();

/** The resolved entity for a link, or - while a refresh is in flight after `invalidate` - the last
 * one this editor saw, so a re-resolve never flashes "…" over every pin. Undefined only the very
 * first time a link is asked for. */
export function resolvedLink(editor: object, link: PinLink): ResolvedEntity | undefined {
  const r = editorLinkResolver(editor);
  if (!r) return undefined;
  let m = stale.get(editor);
  if (!m) stale.set(editor, (m = new Map()));
  const k = linkKey(link);
  const got = r.get(link);
  if (got) {
    m.set(k, got);
    return got;
  }
  // No request here: renderers call this on every rebuild, and a failing server would turn that
  // into a retry loop. attachEditorLinks requests on load and on every delta.
  return m.get(k);
}

/** Re-resolve everything the document references (names, colours, missing flags may have changed
 * elsewhere: another tab, the faction page, the API). `keys` limits it to those links. */
export function refreshEditorLinks(editor: Editor, keys?: readonly string[]): void {
  const r = editorLinkResolver(editor);
  if (!r) return;
  r.invalidate(keys);
  r.request(collectLinks(editor.doc));
}
