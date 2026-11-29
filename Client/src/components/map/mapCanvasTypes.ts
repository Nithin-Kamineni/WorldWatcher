import type { MutableRefObject, RefObject } from 'react';
import type { PlacedToken } from '../../types/token';
import type { AoEShape } from '../../types/shape';
import type { GridType } from '../../types/map';
import type { DoorSegment, FogState, WallSegment } from '../../types/fog';
import type { FloorLighting } from '../../types/lighting';
import type { MapToolMode } from '../../types/tool';
import type { BackgroundFit } from '../../utils/mapFit';
import type { StagePoint } from '../../utils/tokenDrag';

/** The part of the canvas's view transform callers may drive (zoom buttons, Reset View): the
 * same calls the Konva Stage used to answer, so MapPage / the Play Map pane did not change when
 * the canvas moved to Pixi. PixiMapCanvas fills `stageRef` with one. */
export interface MapStageHandle {
  scaleX(): number;
  x(): number;
  y(): number;
  width(): number;
  height(): number;
  scale(s: { x: number; y: number }): void;
  position(p: { x: number; y: number }): void;
  batchDraw(): void;
}

export interface MapCanvasProps {
  stageRef: RefObject<MapStageHandle | null>;
  /** Filled with a getter for the stored-space point at the centre of the current view - the
   * tap-to-place path (checklist F6.3), since HTML5 drag-and-drop never fires from touch. */
  viewCenterRef?: MutableRefObject<(() => StagePoint | null) | null>;
  backgroundImageSrc: string;
  tokens: PlacedToken[];
  onTokenMove: (id: string, x: number, y: number) => void;
  onTokenContextMenu: (token: PlacedToken, clientX: number, clientY: number) => void;
  onTokenStatsRequest: (token: PlacedToken) => void;
  onTokenSelect: (token: PlacedToken, additive: boolean) => void;
  selectedTokenIds: string[];
  onClearSelection: () => void;
  gridEnabled: boolean;
  gridSize: number;
  gridColor: string;
  gridThickness: number;
  gridType: GridType;
  shapes: AoEShape[];
  activeTool: MapToolMode;
  shapeColor: string;
  markerWidth: number;
  onShapeComplete: (shape: AoEShape) => void;
  onEraseShape: (shapeId: string) => void;
  /** The template picked up with the Select tool, if any - see the overlay's handles (map/render/overlay.ts). */
  selectedShapeId?: string | null;
  onSelectShape?: (shapeId: string | null) => void;
  /** A template was moved or resized (one call per drag). */
  onShapeChange?: (shape: AoEShape) => void;
  /** Snap template drafts to the grid: origin on an intersection, size in whole squares. Alt
   * while drawing draws freely. */
  snapShapes?: boolean;
  onDropToken: (tokenDefId: string, point: StagePoint) => void;
  onDropEncounterCreature?: (entryId: string, point: StagePoint) => void;
  onDropFavoriteCreature?: (creatureId: string, point: StagePoint) => void;
  flippedHorizontal?: boolean;
  flippedVertical?: boolean;
  rotation?: number;
  /** Bump to re-frame the authored canvas in the current viewport, discarding whatever the
   * DM has panned/zoomed to. Reset View uses it. It no longer recomputes the background fit
   * - that is a pure function of the authored size now, so there is nothing to reset. */
  fitResetEpoch?: number;
  // --- fog of war ---
  fog: FogState;
  walls: WallSegment[];
  doors: DoorSegment[];
  /** Line-of-sight polygons, flat [x,y,...] in image space, one per seeing token. */
  visionPolygons: number[][];
  showWalls: boolean;
  playerPreview: boolean;
  fogBrushRadius: number;
  /** Fires once per completed brush stroke, with every point the pointer
   * visited in image space - see PixiMapCanvas's fog brush. */
  onFogPaint: (imagePoints: StagePoint[], radius: number, reveal: boolean) => void;
  onWallComplete: (imagePoints: number[]) => void;
  onEraseWall: (wallId: string) => void;
  /** A door segment finished with the door tool, [x1,y1,x2,y2] in image space (FOG6). */
  onDoorComplete: (imagePoints: number[]) => void;
  onToggleDoor: (doorId: string) => void;
  onEraseDoor: (doorId: string) => void;
  /** Reports the background fit upward; MapPage needs it to run line-of-sight and to
   * place auto-detected walls. */
  onFitChange: (fit: BackgroundFit | null) => void;
  /** The canvas size this floor's tokens/shapes were authored against - see
   * MapFloor.authoredStage. Undefined on a floor that predates it. */
  authoredStage?: { width: number; height: number; fitScale?: number };
  /** Fired once for a floor that has no authored size yet, with the size to adopt. */
  onAuthoredStageResolved: (size: { width: number; height: number }) => void;
  /** Right-click on the map itself (not on a token), in viewport px - opens the map menu. */
  onCanvasContextMenu: (clientX: number, clientY: number) => void;
  /**
   * The player view (FOG5): nothing is editable, draggable, droppable or zoomable, walls and
   * doors are never drawn, tokens lose their DM-only badges, and a floor with no authored size
   * is never migrated (that write belongs to the DM's page). Everything that decides WHERE
   * things land - the authored-size fit and the Stage transform - is shared unchanged, which
   * is the whole reason the player view reuses this component instead of drawing its own.
   */
  readOnly?: boolean;
  /** Phase 7: the floor's lights + ambient darkness (map/render/lights.ts). The player view passes
   * the `playerFloor`-filtered value (GM-only lights dropped). Omitted = unlit. */
  lighting?: FloorLighting;
  /** The DM's "Lighting" toggle; default true. */
  lightingEnabled?: boolean;
}
