/** Running registry commands from the editor's chrome (Phase 9 palette; Plan/11 UI6 keys for any
 * command): ONE path for a palette row, its form, its confirm step and a key bound to the command
 * (`cmd.<name>`), so all of them land as one undo step with the same message. */
import type { Editor } from '../../editor/core/Editor';
import { createAutomationRegistry } from '../../editor/core/automation';
import { argsFromForm, commandTitle, describeFrozenArgs, formFields, type FormField } from '../../editor/core/automation/paletteForms';
import { createPickerResolver, itemName } from '../../editor/core/automation/palettePickers';
import type { ConfirmEnv } from '../../editor/core/automation/registry';
import { commandOfBinding, isCommandBinding } from '../../editor/core/keymap/bindings';
import { findLayer } from '../../editor/core/document/createDocument';
import { docFloors } from '../../editor/core/document/battle';
import { BUILTIN_THEMES } from '../../editor/core/theme';
import { useEditorChromeStore } from '../../store/useEditorChromeStore';
import { useEditorUiStore } from '../../store/useEditorUiStore';

/** One registry, built once: the palette reads its schemas and `confirm`s (running goes through
 * the app's runner, `runCommandsInApp`, which may be the bridge's own registry). */
let registry: ReturnType<typeof createAutomationRegistry> | null = null;
let schemaCache: ReturnType<ReturnType<typeof createAutomationRegistry>['schema']> | null = null;
export function paletteRegistry() {
  if (!registry) registry = createAutomationRegistry();
  return registry;
}
export function registrySchema() {
  if (!schemaCache) schemaCache = paletteRegistry().schema();
  return schemaCache;
}
export function commandSchema(name: string) {
  return registrySchema().find((c) => c.name === name);
}

/** What a command's `confirm` may read besides the editor. */
export const confirmEnv: ConfirmEnv = { keymap: () => useEditorUiStore.getState().keymap };

/** React Router's navigate, for the rare command that routes (set by EditorUxHost). */
let navigateRef: (path: string) => void = () => undefined;
export function setPaletteNavigate(fn: (path: string) => void): void {
  navigateRef = fn;
}

/** Run one registry command as one undo step and say so ("Delete label - Ctrl+Z undoes it").
 * Resolves the error message, or null. */
export async function runRegistryCommand(editor: Editor, name: string, args: Record<string, unknown>): Promise<string | null> {
  const { runCommandsInApp } = await import('../../automation/rendererHost');
  try {
    const res = await runCommandsInApp([{ name, args }], { navigate: (p) => navigateRef(p) });
    if (!res.ok) return res.error ?? 'The command failed.';
    const h = editor.history.snapshot();
    editor.notify(res.steps ? `${h.labels[h.cursor - 1] ?? 'Done'} - Ctrl+Z undoes it` : `${commandTitle({ name })} - done`, 'success');
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Run a READ-ONLY registry command for a picker's options (snapshot.list, brush.list,
 * asset.search). No message, no undo step. */
export async function queryRegistry<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { runCommandsInApp } = await import('../../automation/rendererHost');
  const res = await runCommandsInApp([{ name, args }], { navigate: (p) => navigateRef(p), source: 'palette', log: false });
  if (!res.ok) throw new Error(res.error ?? `${name} failed`);
  return res.results[0].result as T;
}

/** The form fields of a registry command (pickers detected by its name). */
export function formFieldsFor(cmd: { name: string; args: Parameters<typeof formFields>[0] }): FormField[] {
  return formFields(cmd.args, cmd.name);
}

/** The command's `confirm` question for these final arguments, or null. */
export function confirmFor(editor: Editor, name: string, args: Record<string, unknown>): string | null {
  return paletteRegistry().confirmFor(name, args, editor, confirmEnv);
}

/** Run a command with final arguments: ask its `confirm` inside the palette first when it has a
 * question, else run. */
export function runOrConfirm(editor: Editor, name: string, args: Record<string, unknown>): void {
  const cmd = commandSchema(name);
  const message = paletteRegistry().confirmFor(name, args, editor, confirmEnv);
  if (message && cmd) {
    useEditorChromeStore.getState().openPaletteForm({ name, title: commandTitle(cmd), description: cmd.description, confirm: { args, message } });
    return;
  }
  void runRegistryCommand(editor, name, args).then((err) => {
    if (err) editor.notify(err, 'error');
  });
}

/** A key bound to a palette command was pressed: resolve its frozen arguments NOW (the selection
 * as it is, the active layer as it is) and run them through the palette's path. False when the
 * binding is not a command key (the caller leaves the key alone). */
export function runCommandBinding(editor: Editor, bindingId: string): boolean {
  if (!isCommandBinding(bindingId)) return false;
  const entry = useEditorUiStore.getState().commandKeys[bindingId];
  const cmd = commandSchema(entry?.name ?? commandOfBinding(bindingId));
  if (!entry || !cmd) return false;
  const fields = formFields(cmd.args, cmd.name);
  const { args, errors } = argsFromForm(cmd.args, fields, entry.args, createPickerResolver(editor));
  const problems = Object.entries(errors);
  if (problems.length) {
    const [field, msg] = problems[0];
    const f = fields.find((x) => x.name === field);
    editor.notify(`${entry.label}: ${f ? `${f.label} - ` : ''}${msg}`, 'warning');
    return true;
  }
  runOrConfirm(editor, cmd.name, args);
  return true;
}

/** Readable names for frozen picker values (a layer's name, a label's text). */
export function frozenValueName(editor: Editor, f: FormField, v: unknown): string {
  const p = f.picker;
  if (typeof v !== 'string') return String(v);
  if (p?.type === 'layer') return findLayer(editor.doc, v)?.name ?? v;
  if (p?.type === 'floor') return docFloors(editor.doc).find((x) => x.id === v)?.name ?? v;
  if (p?.type === 'theme') return BUILTIN_THEMES.find((t) => t.id === v)?.name ?? v;
  if (p?.type === 'item') return itemName(editor, p.item, v);
  return v;
}

export function summarizeFrozen(editor: Editor, name: string, frozen: Record<string, unknown>): string {
  const cmd = commandSchema(name);
  if (!cmd) return '';
  return describeFrozenArgs(formFields(cmd.args, cmd.name), frozen, (f, v) => frozenValueName(editor, f, v));
}
