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
  time: number;
  button: number;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
}

export type ToolCursor = 'brush' | 'grab' | 'zoom' | 'default';

export interface ToolOptionsSpec {
  size?: { min: number; max: number; step: number; default: number };
  hardness?: { default: number };
  strength?: { default: number };
}

export interface Tool {
  id: string;
  label: string;
  /** Single key as shown in tooltips ("B", "Shift+B"). */
  hotkey: string;
  group: ToolGroupId;
  /** One line for the tooltip (U6). */
  hint: string;
  cursor: ToolCursor;
  /** Layer kinds the tool edits. Picking the tool selects a matching layer (Plan/06 §1). */
  layerKinds?: LayerKind[];
  options?: ToolOptionsSpec;
  /** Which modes show it. Default: both. */
  modes?: Array<'atlas' | 'battlemap'>;
  onDown?(editor: Editor, s: PointerSample): void;
  onMove?(editor: Editor, s: PointerSample): void;
  onUp?(editor: Editor, s: PointerSample): void;
  /** Pointer left / tool switched mid-gesture: finish cleanly. */
  onCancel?(editor: Editor): void;
}

export interface ToolOptionValues {
  size: number;
  hardness: number;
  strength: number;
}
