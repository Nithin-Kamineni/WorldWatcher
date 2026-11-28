import { useMemo } from 'react';
import { Layer, Group, Line } from 'react-konva';
import type { KonvaEventObject } from 'konva/lib/Node';
import type { DoorSegment, WallSegment } from '../../types/fog';
import { DOOR_CLOSED_COLOR, DOOR_OPEN_COLOR } from '../../types/fog';
import { imagePointsToStage, type BackgroundFit } from '../../utils/mapFit';
import type { StagePoint } from '../../utils/tokenDrag';

interface MapWallsLayerProps {
  walls: WallSegment[];
  doors: DoorSegment[];
  fit: BackgroundFit;
  /** Walls are DM scaffolding, not map content - they only draw while a wall
   * tool is active or the DM has explicitly asked to see them. */
  visible: boolean;
  /** true while the wall eraser is selected: makes each wall (and door) clickable to erase. */
  interactive: boolean;
  onEraseWall: (wallId: string) => void;
  onEraseDoor: (doorId: string) => void;
  /** true when clicking a door should open/close it (door tool, or Select with walls shown). */
  doorsToggleable: boolean;
  onToggleDoor: (doorId: string) => void;
  /** The wall currently being dragged out, flat [x,y,...] in IMAGE space. */
  draftWall: number[] | null;
  /** The door currently being dragged out, [x1,y1,x2,y2] in IMAGE space. */
  draftDoor: number[] | null;
  flipPivot: StagePoint;
  flippedHorizontal?: boolean;
  flippedVertical?: boolean;
  rotation?: number;
}

export const WALL_COLOR = '#38bdf8';
export const WALL_DRAFT_COLOR = '#f5c542';
const WALL_STROKE_WIDTH = 3;
/** Doors draw heavier than walls so they read as "the thing you can click". */
const DOOR_STROKE_WIDTH = 5;
/** Generous click target - a 3px line is near-impossible to hit on a zoomed-out map. */
const WALL_HIT_WIDTH = 14;

export function MapWallsLayer({
  walls,
  doors,
  fit,
  visible,
  interactive,
  onEraseWall,
  onEraseDoor,
  doorsToggleable,
  onToggleDoor,
  draftWall,
  draftDoor,
  flipPivot,
  flippedHorizontal,
  flippedVertical,
  rotation,
}: MapWallsLayerProps) {
  const stageWalls = useMemo(
    () => walls.map((wall) => ({ id: wall.id, points: imagePointsToStage(wall.points, fit) })),
    [walls, fit],
  );

  const stageDoors = useMemo(
    () => doors.map((door) => ({ id: door.id, open: door.open, points: imagePointsToStage(door.points, fit) })),
    [doors, fit],
  );

  const draftPoints = useMemo(
    () => (draftWall && draftWall.length >= 4 ? imagePointsToStage(draftWall, fit) : null),
    [draftWall, fit],
  );

  const draftDoorPoints = useMemo(
    () => (draftDoor && draftDoor.length >= 4 ? imagePointsToStage(draftDoor, fit) : null),
    [draftDoor, fit],
  );

  if (!visible && !draftPoints && !draftDoorPoints) return <Layer listening={false} />;

  const handleErase = (wallId: string) => (e: KonvaEventObject<MouseEvent | TouchEvent>) => {
    if (!interactive) return;
    e.cancelBubble = true;
    onEraseWall(wallId);
  };

  const doorsListening = interactive || doorsToggleable;

  // A door claims its own press, so the stage underneath does not start a drag or a draft
  // (the door tool would otherwise begin drawing a new door on top of the one clicked).
  // All three: the stage's drafts start on pointerdown (FOG7), its drag on mouse/touchstart.
  const handleDoorDown = (e: KonvaEventObject<MouseEvent | TouchEvent | PointerEvent>) => {
    e.cancelBubble = true;
  };

  const handleDoorClick = (doorId: string) => (e: KonvaEventObject<MouseEvent | TouchEvent>) => {
    e.cancelBubble = true;
    if (interactive) onEraseDoor(doorId);
    else if (doorsToggleable) onToggleDoor(doorId);
  };

  return (
    <Layer listening={interactive || doorsToggleable}>
      <Group
        x={flipPivot.x}
        y={flipPivot.y}
        offsetX={flipPivot.x}
        offsetY={flipPivot.y}
        rotation={rotation ?? 0}
        scaleX={flippedHorizontal ? -1 : 1}
        scaleY={flippedVertical ? -1 : 1}
      >
        {visible &&
          stageWalls.map((wall) => (
            <Line
              key={wall.id}
              points={wall.points}
              stroke={WALL_COLOR}
              strokeWidth={WALL_STROKE_WIDTH}
              hitStrokeWidth={WALL_HIT_WIDTH}
              lineCap="round"
              lineJoin="round"
              opacity={0.9}
              listening={interactive}
              onClick={handleErase(wall.id)}
              onTap={handleErase(wall.id)}
            />
          ))}

        {/* Closed: solid orange, a wall you can open. Open: dashed green, see-through. */}
        {visible &&
          stageDoors.map((door) => (
            <Line
              key={door.id}
              points={door.points}
              stroke={door.open ? DOOR_OPEN_COLOR : DOOR_CLOSED_COLOR}
              strokeWidth={DOOR_STROKE_WIDTH}
              hitStrokeWidth={WALL_HIT_WIDTH}
              dash={door.open ? [8, 6] : undefined}
              lineCap="round"
              opacity={0.95}
              listening={doorsListening}
              onPointerDown={handleDoorDown}
              onMouseDown={handleDoorDown}
              onTouchStart={handleDoorDown}
              onClick={handleDoorClick(door.id)}
              onTap={handleDoorClick(door.id)}
            />
          ))}

        {draftPoints && (
          <Line
            points={draftPoints}
            stroke={WALL_DRAFT_COLOR}
            strokeWidth={WALL_STROKE_WIDTH}
            lineCap="round"
            lineJoin="round"
            listening={false}
          />
        )}

        {draftDoorPoints && (
          <Line
            points={draftDoorPoints}
            stroke={DOOR_CLOSED_COLOR}
            strokeWidth={DOOR_STROKE_WIDTH}
            lineCap="round"
            opacity={0.7}
            listening={false}
          />
        )}
      </Group>
    </Layer>
  );
}
