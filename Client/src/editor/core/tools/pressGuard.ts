/** A reason the canvas refuses tool presses right now (Plan/11 UI9, §5.8): while the map chat
 * applies a plan, a stroke would join its history group, so `render/CanvasInput.ts` asks here
 * before a left press reaches the tool and shows the reason instead. Panning and zooming still
 * work. UI state per editor; no React, no Pixi. */

const guards = new WeakMap<object, string>();

export function pressGuard(editor: object): string | null {
  return guards.get(editor) ?? null;
}

/** Set (or with null, clear) the guard. */
export function setPressGuard(editor: object, reason: string | null): void {
  if (reason) guards.set(editor, reason);
  else guards.delete(editor);
}
