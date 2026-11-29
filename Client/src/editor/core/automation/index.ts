/** The automation bridge's editor side (Plan/04 §2.3). `createAutomationRegistry()` is the one
 * registry the renderer host serves; a later phase adds its commands in `registerEditorCommands`
 * or its own `register*Commands(registry)` called from here. */
import { registerAssetCommands } from './assetCommands';
import { registerColourPaintCommands } from './colourPaintCommands';
import { registerEditorCommands } from './editorCommands';
import { registerFreshwaterCommands } from './freshwaterCommands';
import { registerLandmassCommands } from './landmassCommands';
import { registerLookCommands } from './lookCommands';
import { registerObjectCommands } from './objectCommands';
import { CommandRegistry } from './registry';
import { registerRiverCommands } from './riverCommands';
import { registerScatterCommands } from './scatterCommands';
import { registerSelectionCommands } from './selectionCommands';
import { registerTerrainCommands } from './terrainCommands';
import { registerTexturePaintCommands } from './texturePaintCommands';

export { CommandRegistry, AutomationError, NO_EDITOR } from './registry';
export type { AutomationCommand, AutomationContext, AutomationHost, BatchResult, CommandCall, CommandResult, CreateProjectInput, ExportOutcome, ExportProgressInfo, NavigateTarget, ProjectRow } from './registry';
export { DOCUMENT_KEYS, queryDocument } from './query';
export { S, validate, type JsonSchema } from './schema';

/** Bump when a command's arguments or results change incompatibly. */
export const AUTOMATION_API_VERSION = 1;

export function createAutomationRegistry(): CommandRegistry {
  const registry = new CommandRegistry();
  registerEditorCommands(registry);
  registerLandmassCommands(registry);
  registerLookCommands(registry);
  registerTerrainCommands(registry);
  registerFreshwaterCommands(registry);
  registerRiverCommands(registry);
  registerColourPaintCommands(registry);
  registerTexturePaintCommands(registry);
  registerSelectionCommands(registry);
  registerAssetCommands(registry);
  registerScatterCommands(registry);
  registerObjectCommands(registry);
  return registry;
}
