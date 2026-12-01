/** `GET /automation/document` (Plan/04 §2.3): what an AI client needs to know about the open
 * map to plan its next command. Top-level keys only; `select` picks some of them. Pure. */
import type { Editor } from '../Editor';
import { RASTER_KINDS } from '../document/types';
import type { AutomationHost } from './registry';

export const DOCUMENT_KEYS = [
  'project',
  'mode',
  'canvas',
  'grid',
  'background',
  'theme',
  'layers',
  'activeLayerId',
  'activeTool',
  'tools',
  'toolOptions',
  'camera',
  'view',
  'history',
  'save',
  'counts',
] as const;

export type DocumentKey = (typeof DOCUMENT_KEYS)[number];

function section(editor: Editor, key: DocumentKey, host: AutomationHost): unknown {
  const doc = editor.doc;
  switch (key) {
    case 'project':
      return { id: editor.projectId, name: editor.name, revision: editor.revision };
    case 'mode':
      return doc.mode;
    case 'canvas':
      return { width: doc.canvas.width, height: doc.canvas.height, units: doc.canvas.units };
    case 'grid':
      return doc.canvas.grid;
    case 'background':
      return doc.background;
    case 'theme':
      return { id: doc.themeId, overrides: doc.themeOverrides };
    case 'layers':
      return doc.groups.flatMap((g) =>
        g.layers.map((l, index) => ({
          id: l.id,
          kind: l.kind,
          name: l.name,
          group: g.id,
          index,
          visible: l.visible,
          locked: l.locked,
          opacity: l.opacity,
          blend: l.blend,
          gmOnly: l.gmOnly,
          params: l.params,
          raster: RASTER_KINDS.has(l.kind),
          tiles: RASTER_KINDS.has(l.kind) ? (editor.raster.get(l.id)?.tileCount ?? 0) : undefined,
        })),
      );
    case 'activeLayerId':
      return editor.activeLayerId;
    case 'activeTool':
      return editor.activeToolId;
    case 'tools':
      return [...editor.tools.values()].map((t) => ({ id: t.id, label: t.label, hotkey: t.hotkey, group: t.group, hint: t.hint, layerKinds: t.layerKinds ?? null, options: t.options ?? null }));
    case 'toolOptions':
      return Object.fromEntries([...editor.tools.values()].filter((t) => t.options).map((t) => [t.id, editor.toolOptions(t.id)]));
    case 'camera': {
      const view = host.viewSize();
      const c = editor.camera;
      return {
        x: c.x,
        y: c.y,
        zoom: c.zoom,
        center: view ? c.screenToWorld({ x: view.width / 2, y: view.height / 2 }) : null,
        visibleRect: view ? c.visibleWorldRect(view.width, view.height) : null,
      };
    }
    case 'view':
      return host.viewSize();
    case 'history': {
      const h = editor.history.snapshot();
      return {
        labels: h.labels,
        sources: h.sources,
        cursor: h.cursor,
        canUndo: editor.history.canUndo,
        canRedo: editor.history.canRedo,
        busy: h.busy,
      };
    }
    case 'save':
      return { status: editor.status, dirty: editor.dirty, lastSavedAt: editor.lastSavedAt, lastError: editor.lastError };
    case 'counts':
      return {
        labels: doc.labels.length,
        paths: doc.paths.length,
        regions: doc.regions.length,
        pins: doc.pins.length,
        walls: doc.walls.length,
        doors: doc.doors.length,
        rivers: (doc.rivers ?? []).length,
        objects: Object.values(doc.objects).reduce((s, a) => s + a.length, 0),
      };
  }
}

/** The document query. Unknown `select` keys are an error (a typo should not look like "empty"). */
export function queryDocument(host: AutomationHost, select?: string[]): Record<string, unknown> {
  const extras = host.extras?.() ?? {};
  const known = new Set<string>([...DOCUMENT_KEYS, 'editorOpen', ...Object.keys(extras)]);
  const keys = select && select.length ? select : [...known];
  const bad = keys.filter((k) => !known.has(k));
  if (bad.length) throw new Error(`Unknown document key${bad.length > 1 ? 's' : ''} ${bad.join(', ')}. Known: ${[...known].join(', ')}`);
  const editor = host.editor();
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (k === 'editorOpen') out[k] = !!editor;
    else if (k in extras) out[k] = extras[k];
    else out[k] = editor ? section(editor, k as DocumentKey, host) : null;
  }
  return out;
}
