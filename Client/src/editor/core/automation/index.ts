/** The automation bridge's editor side (Plan/04 §2.3). `createAutomationRegistry()` is the one
 * registry the renderer host serves; a later phase adds its commands in `registerEditorCommands`
 * or its own `register*Commands(registry)` called from here. */
import { registerAssetCommands } from './assetCommands';
import { registerColourPaintCommands } from './colourPaintCommands';
import { registerEditorCommands } from './editorCommands';
import { registerFreshwaterCommands } from './freshwaterCommands';
import { registerElevationCommands } from './elevationCommands';
import { registerLandmassCommands } from './landmassCommands';
import { registerWorldCommands } from './worldCommands';
import { registerClimateCommands } from './climateCommands';
import { registerVegetationCommands } from './vegetationCommands';
import { registerPeopleCommands } from './peopleCommands';
import { registerMagicCommands } from './magicCommands';
import { registerCityCommands } from './cityCommands';
import { registerBattleGenCommands } from './battleGenCommands';
import { registerCrawlCommands } from './crawlCommands';
import { registerBeyondCommands } from './beyondCommands';
import { registerLookCommands } from './lookCommands';
import { registerObjectCommands } from './objectCommands';
import { registerPathCommands } from './pathCommands';
import { registerPathStyleCommands } from './pathStyleCommands';
import { CommandRegistry } from './registry';
import { registerRegionCommands } from './regionCommands';
import { registerLabelFontCommands } from './labelFontCommands';
import { registerLabelCommands } from './labelCommands';
import { registerRiverCommands } from './riverCommands';
import { registerScatterCommands } from './scatterCommands';
import { registerSelectionCommands } from './selectionCommands';
import { registerShapeCommands } from './shapeCommands';
import { registerOverlayCommands } from './overlayCommands';
import { registerTerrainCommands } from './terrainCommands';
import { registerTexturePaintCommands } from './texturePaintCommands';
import { registerGridCommands } from './gridCommands';
import { registerMeasureCommands } from './measureCommands';
import { registerTraceCommands } from './traceCommands';
import { registerDetailCommands } from './detailCommands';
import { registerParentSyncCommands } from './parentSyncCommands';
import { registerPinCommands } from './pinCommands';
import { registerPublishCommands } from './publishCommands';
import { registerVttCommands } from './vttCommands';
import { registerFloorCommands } from './floorCommands';
import { registerSendCommands } from './sendCommands';
import { registerWallCommands } from './wallCommands';
import { registerLightCommands } from './lightCommands';
import { registerUxCommands } from './uxCommands';
import { registerSoakCommands } from './soakCommands';
import { registerDocopsCommands } from './docopsCommands';
import { registerOutputCommands } from './outputCommands';
import { registerHandoutCommands } from './handoutCommands';
import { registerUnexploredCommands } from './unexploredCommands';
import { registerGlobeCommands } from './globeCommands';
import { registerChatCommands } from './chatCommands';
import { registerLegendCommands } from './legendCommands';

export { CommandRegistry, AutomationError, NO_EDITOR } from './registry';
export type { AutomationCommand, AutomationContext, AutomationHost, BatchResult, CommandCall, CommandResult, CreateProjectInput, ExportOutcome, ExportProgressInfo, NavigateTarget, ProjectRow, PublishOutcomeInfo, VttExportInfo, VttImportInfo } from './registry';
export { DOCUMENT_KEYS, queryDocument } from './query';
export { S, validate, type JsonSchema } from './schema';

/** Bump when a command's arguments or results change incompatibly. */
export const AUTOMATION_API_VERSION = 1;

export function createAutomationRegistry(): CommandRegistry {
  const registry = new CommandRegistry();
  registerEditorCommands(registry);
  registerLandmassCommands(registry);
  registerWorldCommands(registry);
  registerClimateCommands(registry);
  registerVegetationCommands(registry); // Plan 12 S4: world.forests / world.mountains
  registerPeopleCommands(registry); // Plan 12 S6: people.generate / kingdoms.* / settlements.* / roads.* / landmarks.* / cultures.* / people.info; S7: trade.* / religions.* / lairs.* / ruins.* / heraldry.get / town.*
  registerMagicCommands(registry); // Plan 12 S8: magic.generate / magic.remove / magic.info
  registerCityCommands(registry); // Plan 12 S12: city.generate / remove / info / building, interior.generate
  registerBattleGenCommands(registry); // Plan 12 S13: dungeon / cave / wilderness / building / ship .generate, battlemap.remove / info
  registerCrawlCommands(registry); // Plan 12 S13: hexcrawl.terrain, pointcrawl.*, seachart.*
  registerBeyondCommands(registry); // Plan 12 S13: underdark.*, planar.*
  registerLookCommands(registry);
  registerTerrainCommands(registry);
  registerFreshwaterCommands(registry);
  registerElevationCommands(registry);
  registerRiverCommands(registry);
  registerColourPaintCommands(registry);
  registerTexturePaintCommands(registry);
  registerSelectionCommands(registry);
  registerAssetCommands(registry);
  registerScatterCommands(registry);
  registerObjectCommands(registry);
  registerPathStyleCommands(registry);
  registerPathCommands(registry);
  registerShapeCommands(registry);
  registerOverlayCommands(registry);
  registerRegionCommands(registry);
  registerLabelFontCommands(registry);
  registerLabelCommands(registry);
  registerGridCommands(registry);
  registerMeasureCommands(registry);
  registerTraceCommands(registry);
  registerPinCommands(registry); // Phase 8: pins, pin groups, territory factions, link.resolve
  registerPublishCommands(registry); // Phase 8: project.publish, atlas.setHero
  registerDetailCommands(registry); // Phase 8: detail.create / detail.repullTerrain, project.importWonderdraft
  registerParentSyncCommands(registry); // Plan 12 S5: parent.pull / pushPlan / push / setPushUp
  registerVttCommands(registry); // Phase 7: vtt.preview / vtt.export / vtt.import (Universal VTT .dd2vtt)
  registerFloorCommands(registry); // Phase 7: floor.list / add / rename / move / remove / setActive
  registerSendCommands(registry); // Phase 7: project.sendToMap / project.saveToLibrary
  registerWallCommands(registry); // Phase 7: wall.* / door.* / autoWalls.*
  registerLightCommands(registry); // Phase 7: light.* / lights.preview / filter.*
  registerUxCommands(registry); // Phase 9: hotkey.* / palette.open / tour.start / app.answerConsent
  registerSoakCommands(registry); // Phase 9: soak.sample / debug.loseContext
  registerDocopsCommands(registry); // Phase 9: snapshot.* / project.rename|duplicate|saveAsTemplate / template.* / canvas.* / minimap.set
  registerOutputCommands(registry); // Phase 9: print.tiles / theme.* / stamp.fromSelection / brush.*
  registerHandoutCommands(registry); // Plan 12 S11: handout.render / book.make
  registerUnexploredCommands(registry); // Plan/10 GLB1: unexplored.reveal / hide / setStyle / preview / get
  registerGlobeCommands(registry); // Plan/10 GLB5: globe.show / hide / lookAt / pointer / screenshot / options / state
  registerChatCommands(registry); // Plan/11 UI9: land.fromImage / view.screenshot / doc.query (the map chat)
  registerLegendCommands(registry); // F9: legend.get / legend.show
  return registry;
}
