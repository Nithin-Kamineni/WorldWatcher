/** Tool registry types (Plan/06 §2). A tool turns pointer samples into commands; it never
 * touches React or Pixi. The canvas input layer feeds it world-space samples. */
import type { Editor } from '../Editor';
import type { LayerKind } from '../document/types';

export type ToolGroupId = 'navigate' | 'land' | 'paint' | 'objects' | 'paths' | 'regions' | 'text' | 'overlay' | 'battle' | 'atlas';

export interface PointerSample {
  /** World (image) px. */
  x: number;
  y: number;
  /** Screen px relative to the canvas. */
  sx: number;
  sy: number;
  pressure: number;
  /** 'mouse' | 'pen' | 'touch' (Pointer Events); absent from synthetic samples. Brushes read
   * pressure through `brushPressure` (tools/pressure.ts), never raw. */
  pointerType?: string;
  time: number;
  button: number;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
}

export type ToolCursor = 'brush' | 'grab' | 'zoom' | 'crosshair' | 'default';

/** A tool-specific slider beyond size/hardness/strength (the coast brush's roughness, ...). */
export interface ExtraOptionSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
  hint?: string;
}

export interface ToolOptionsSpec {
  size?: { min: number; max: number; step: number; default: number };
  hardness?: { default: number };
  /** `label` renames the slider (the colour brush calls it "Opacity", like Wonderdraft). */
  strength?: { default: number; label?: string };
  extra?: ExtraOptionSpec[];
}

export interface Tool {
  id: string;
  label: string;
  /** Single key as shown in tooltips ("B", "Shift+B"). */
  hotkey: string;
  /** Phase 7: keys are mode-dependent (decided 2026-11-29) - the key in one map mode when it
   * differs from `hotkey` ('' = none: the tool is rail-only there). Read through `toolHotkey`. */
  hotkeyByMode?: Partial<Record<'atlas' | 'battlemap', string>>;
  group: ToolGroupId;
  /** One line for the tooltip (U6). */
  hint: string;
  cursor: ToolCursor;
  /** Layer kinds the tool edits. Picking the tool selects a matching layer (Plan/06 §1). */
  layerKinds?: LayerKind[];
  options?: ToolOptionsSpec;
  /** Which modes show it. Default: both. */
  modes?: Array<'atlas' | 'battlemap'>;
  /** Plan/10 §4.6: the tool works on the globe view (it gets image px through the globe's input
   * projector). Others are "Flat view only": greyed on the rail, and picking one switches to Flat. */
  globe?: boolean;
  onDown?(editor: Editor, s: PointerSample): void;
  onMove?(editor: Editor, s: PointerSample): void;
  onUp?(editor: Editor, s: PointerSample): void;
  /** Pointer moving with no button down (the lasso's rubber band, the paste ghost). Called per
   * sample - must not notify React. */
  onHover?(editor: Editor, s: PointerSample): void;
  /** The pointer left the canvas with no button down: drop hover-only previews. */
  onLeave?(editor: Editor): void;
  /** A key while this tool is active, before the page's hotkeys. Return true when handled. */
  onKey?(editor: Editor, e: { key: string; shift: boolean; alt: boolean; ctrl: boolean }): boolean;
  /** Pointer left / tool switched mid-gesture: finish cleanly. */
  onCancel?(editor: Editor): void;
  /** Plan/11 UI4 (ED6a 5): this tool has a draft in progress that a DOUBLE-CLICK finishes (path,
   * wall, river, territory, shape, measure). While it is true, double-clicking a label must not
   * steal the click and open it for editing - the rule in `render/CanvasInput.ts` asks here. */
  midDraft?(editor: Editor): boolean;
}

/** The key that picks `tool` on a map of this mode ('' = none). */
export function toolHotkey(tool: Pick<Tool, 'hotkey' | 'hotkeyByMode'>, mode: 'atlas' | 'battlemap'): string {
  return tool.hotkeyByMode?.[mode] ?? tool.hotkey;
}

export interface ToolOptionValues {
  size: number;
  hardness: number;
  strength: number;
  /** Extra sliders (ExtraOptionSpec.key). */
  [key: string]: number;
}
