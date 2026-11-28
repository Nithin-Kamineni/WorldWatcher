import { useMemo, useState } from 'react';
import { Layer, Group, Line, Circle, Wedge, Rect, RegularPolygon, Text } from 'react-konva';
import type { KonvaEventObject } from 'konva/lib/Node';
import type { AoEShape } from '../../types/shape';
import { AOE_SHAPE_OPACITY, CONE_ANGLE_DEGREES, DEFAULT_MARKER_WIDTH, STROKE_SHAPE_OPACITY, THIN_LINE_WIDTH } from '../../types/shape';
import type { GridType } from '../../types/map';
import type { StagePoint } from '../../utils/tokenDrag';
import type { GridBounds } from '../../utils/mapFit';
import { isTargetableShape, resizeHandlePoint, resizeShapeTo, shapeSizeFeet, snapToIntersection } from '../../utils/aoeGeometry';

/** Grab handle on a placed template, in stage px. */
const HANDLE_RADIUS = 9;
const LABEL_WIDTH = 140;

interface MapOverlayLayerProps {
  /** The area to rule, in the Group's LOCAL (pre-rotation) space - see gridBoundsFor. */
  gridBounds: GridBounds;
  gridEnabled: boolean;
  gridSize: number;
  gridColor: string;
  gridThickness: number;
  gridType: GridType;
  shapes: AoEShape[];
  draftShape: AoEShape | null;
  eraserActive: boolean;
  onEraseShape: (shapeId: string) => void;
  rulerLine: { start: StagePoint; end: StagePoint } | null;
  /** Select tool: templates get a grab handle - drag it to move, click it to select. Only the
   * handle listens, so a token under a Fireball can still be clicked. */
  shapesSelectable: boolean;
  selectedShapeId: string | null;
  onSelectShape: (shapeId: string) => void;
  /** A move or resize finished - one call per drag, never per frame. */
  onShapeChange: (shape: AoEShape) => void;
  /** Snap template origins to grid intersections and sizes to whole squares. */
  snapShapes: boolean;
  flipPivot: StagePoint;
  flippedHorizontal?: boolean;
  flippedVertical?: boolean;
  rotation?: number;
}

function renderShape(shape: AoEShape, interactive: boolean, onErase?: (id: string) => void) {
  const handleClick = (e: KonvaEventObject<MouseEvent | TouchEvent>) => {
    if (!interactive || !onErase) return;
    e.cancelBubble = true;
    onErase(shape.id);
  };

  switch (shape.type) {
    case 'circle':
      return (
        <Circle
          key={shape.id}
          x={shape.x}
          y={shape.y}
          radius={shape.radius}
          fill={shape.color}
          opacity={AOE_SHAPE_OPACITY}
          listening={interactive}
          onClick={handleClick}
          onTap={handleClick}
        />
      );
    case 'cone':
      return (
        <Wedge
          key={shape.id}
          x={shape.x}
          y={shape.y}
          radius={shape.radius}
          angle={CONE_ANGLE_DEGREES}
          rotation={shape.rotation}
          fill={shape.color}
          opacity={AOE_SHAPE_OPACITY}
          listening={interactive}
          onClick={handleClick}
          onTap={handleClick}
        />
      );
    case 'square':
    case 'rectangle':
      return (
        <Rect
          key={shape.id}
          x={shape.x}
          y={shape.y}
          width={shape.width ?? 0}
          height={shape.height ?? 0}
          fill={shape.color}
          opacity={AOE_SHAPE_OPACITY}
          listening={interactive}
          onClick={handleClick}
          onTap={handleClick}
        />
      );
    case 'line':
    case 'thin-line':
    case 'freehand': {
      const strokeWidth =
        shape.strokeWidth ?? (shape.type === 'thin-line' ? THIN_LINE_WIDTH : DEFAULT_MARKER_WIDTH);
      return (
        <Line
          key={shape.id}
          x={shape.x}
          y={shape.y}
          points={shape.points ?? []}
          stroke={shape.color}
          strokeWidth={strokeWidth}
          opacity={STROKE_SHAPE_OPACITY}
          lineCap="round"
          lineJoin="round"
          hitStrokeWidth={Math.max(20, strokeWidth)}
          listening={interactive}
          onClick={handleClick}
          onTap={handleClick}
        />
      );
    }
    default:
      return null;
  }
}

/** A size readout in feet beside a template, kept the right way round on a flipped floor. */
function FeetLabel({ at, text, flippedHorizontal, flippedVertical }: { at: StagePoint; text: string; flippedHorizontal?: boolean; flippedVertical?: boolean }) {
  if (!text) return null;
  return (
    <Group x={at.x} y={at.y} scaleX={flippedHorizontal ? -1 : 1} scaleY={flippedVertical ? -1 : 1} listening={false}>
      <Text
        y={-28}
        width={LABEL_WIDTH}
        offsetX={LABEL_WIDTH / 2}
        align="center"
        text={text}
        fontSize={14}
        fontStyle="bold"
        fill="#ffffff"
        stroke="#000000"
        strokeWidth={0.5}
        fillAfterStrokeEnabled
      />
    </Group>
  );
}

/**
 * One placed template that can be picked up (report.md: "move or resize a placed AoE,
 * impossible -> 1"). The body never listens; the centre handle drags the whole Group, and Konva
 * moves the node itself, so nothing is written until the drop. The resize handle keeps its
 * live preview in this component's own state - it re-renders this shape, not the map page.
 */
function SelectableShape({
  shape,
  selected,
  gridSize,
  snap,
  onSelect,
  onChange,
  flippedHorizontal,
  flippedVertical,
}: {
  shape: AoEShape;
  selected: boolean;
  gridSize: number;
  snap: boolean;
  onSelect: (id: string) => void;
  onChange: (shape: AoEShape) => void;
  flippedHorizontal?: boolean;
  flippedVertical?: boolean;
}) {
  const [resizeDraft, setResizeDraft] = useState<AoEShape | null>(null);
  const shown = resizeDraft ?? shape;
  const handle = resizeHandlePoint(shown);
  const select = (e: KonvaEventObject<MouseEvent | TouchEvent>) => {
    e.cancelBubble = true;
    onSelect(shape.id);
  };

  return (
    <>
      <Group
        draggable
        onDragStart={() => onSelect(shape.id)}
        onDragEnd={(e) => {
          const dx = e.target.x();
          const dy = e.target.y();
          e.target.position({ x: 0, y: 0 });
          const moved = { x: shape.x + dx, y: shape.y + dy };
          onChange({ ...shape, ...(snap ? snapToIntersection(moved, gridSize) : moved) });
        }}
      >
        {renderShape(shown, false)}
        <Circle
          x={shown.x}
          y={shown.y}
          radius={HANDLE_RADIUS}
          fill={selected ? '#29b6f6' : '#ffffff'}
          stroke="#000000"
          strokeWidth={1.5}
          opacity={0.9}
          // Fill + stroke + opacity would otherwise route every draw through the Stage's
          // buffer canvas, which throws while the Stage is 0-sized (MP21). The overlap the
          // buffer hides is a 1.5px ring on a 9px dot - not worth a second canvas pass.
          perfectDrawEnabled={false}
          onClick={select}
          onTap={select}
          onMouseEnter={(e) => {
            const container = e.target.getStage()?.container();
            if (container) container.style.cursor = 'move';
          }}
          onMouseLeave={(e) => {
            const container = e.target.getStage()?.container();
            if (container) container.style.cursor = '';
          }}
        />
        {selected && (
          <FeetLabel
            at={{ x: shown.x, y: shown.y }}
            text={shapeSizeFeet(shown, gridSize)}
            flippedHorizontal={flippedHorizontal}
            flippedVertical={flippedVertical}
          />
        )}
      </Group>
      {selected && (
        <Circle
          x={handle.x}
          y={handle.y}
          radius={HANDLE_RADIUS * 0.8}
          fill="#ffffff"
          stroke="#29b6f6"
          strokeWidth={2}
          draggable
          onDragMove={(e) => setResizeDraft(resizeShapeTo(shape, { x: e.target.x(), y: e.target.y() }, gridSize, snap))}
          onDragEnd={(e) => {
            const next = resizeShapeTo(shape, { x: e.target.x(), y: e.target.y() }, gridSize, snap);
            setResizeDraft(null);
            // Put the node on the snapped handle even when the snap lands where it started.
            e.target.position(resizeHandlePoint(next));
            onChange(next);
          }}
        />
      )}
    </>
  );
}

/* Both builders keep the lattice ANCHORED AT THE ORIGIN and only widen how far it runs, so
   extending the bounds never shifts a single line - every token already standing on a square
   stays on that square. They used to start at 0 and stop at the canvas size, which is fine
   unrotated but at 90/270 the canvas rectangle, turned about its centre, only covers a
   centre band of the (now tall) visual area and of the rotated image. */
function buildSquareGridLines(bounds: GridBounds, gridSize: number) {
  if (gridSize <= 0) return [];
  const lines: { points: number[]; key: string }[] = [];
  const startX = Math.floor(bounds.minX / gridSize) * gridSize;
  const startY = Math.floor(bounds.minY / gridSize) * gridSize;
  for (let x = startX; x <= bounds.maxX; x += gridSize) {
    lines.push({ key: `v-${x}`, points: [x, bounds.minY, x, bounds.maxY] });
  }
  for (let y = startY; y <= bounds.maxY; y += gridSize) {
    lines.push({ key: `h-${y}`, points: [bounds.minX, y, bounds.maxX, y] });
  }
  return lines;
}

function buildHexCenters(bounds: GridBounds, gridSize: number) {
  const hexRadius = gridSize / 2;
  if (hexRadius <= 0) return [];
  const hexWidth = Math.sqrt(3) * hexRadius;
  const hexHeight = 2 * hexRadius;
  const vertSpacing = hexHeight * 0.75;
  const centers: { x: number; y: number; key: string }[] = [];
  // Rows are counted from the origin, not from the first visible row, so the odd-row offset
  // lands on the same rows it always did.
  for (let row = Math.floor((bounds.minY - hexHeight) / vertSpacing); row * vertSpacing - hexHeight < bounds.maxY; row++) {
    const y = row * vertSpacing;
    const xOffset = Math.abs(row % 2) === 1 ? hexWidth / 2 : 0;
    const firstCol = Math.floor((bounds.minX - hexWidth - xOffset) / hexWidth);
    for (let x = xOffset + firstCol * hexWidth; x - hexWidth < bounds.maxX; x += hexWidth) {
      centers.push({ x, y, key: `hex-${row}-${x}` });
    }
  }
  return centers;
}

export function MapOverlayLayer({
  gridBounds,
  gridEnabled,
  gridSize,
  gridColor,
  gridThickness,
  gridType,
  shapes,
  draftShape,
  eraserActive,
  onEraseShape,
  rulerLine,
  shapesSelectable,
  selectedShapeId,
  onSelectShape,
  onShapeChange,
  snapShapes,
  flipPivot,
  flippedHorizontal,
  flippedVertical,
  rotation,
}: MapOverlayLayerProps) {
  // Memoised: a large map is a few hundred Konva nodes, and this layer re-renders with the
  // page on every token move.
  const squareLines = useMemo(
    () => (gridEnabled && gridType === 'square' ? buildSquareGridLines(gridBounds, gridSize) : []),
    [gridEnabled, gridType, gridBounds, gridSize],
  );
  const hexCenters = useMemo(
    () => (gridEnabled && gridType === 'hex' ? buildHexCenters(gridBounds, gridSize) : []),
    [gridEnabled, gridType, gridBounds, gridSize],
  );

  const rulerDx = rulerLine ? rulerLine.end.x - rulerLine.start.x : 0;
  const rulerDy = rulerLine ? rulerLine.end.y - rulerLine.start.y : 0;
  const rulerDistance = Math.hypot(rulerDx, rulerDy);
  const rulerBoxes = gridSize > 0 ? rulerDistance / gridSize : 0;
  const rulerFeet = rulerBoxes * 5;
  const rulerMidX = rulerLine ? (rulerLine.start.x + rulerLine.end.x) / 2 : 0;
  const rulerMidY = rulerLine ? (rulerLine.start.y + rulerLine.end.y) / 2 : 0;

  return (
    <Layer listening={eraserActive || shapesSelectable}>
      <Group
        x={flipPivot.x}
        y={flipPivot.y}
        offsetX={flipPivot.x}
        offsetY={flipPivot.y}
        rotation={rotation ?? 0}
        scaleX={flippedHorizontal ? -1 : 1}
        scaleY={flippedVertical ? -1 : 1}
      >
        {squareLines.map((line) => (
          <Line key={line.key} points={line.points} stroke={gridColor} strokeWidth={gridThickness} listening={false} />
        ))}
        {hexCenters.map((c) => (
          <RegularPolygon
            key={c.key}
            x={c.x}
            y={c.y}
            sides={6}
            radius={gridSize / 2}
            stroke={gridColor}
            strokeWidth={gridThickness}
            listening={false}
          />
        ))}
        {shapes.map((shape) =>
          shapesSelectable && isTargetableShape(shape) ? (
            <SelectableShape
              key={shape.id}
              shape={shape}
              selected={shape.id === selectedShapeId}
              gridSize={gridSize}
              snap={snapShapes}
              onSelect={onSelectShape}
              onChange={onShapeChange}
              flippedHorizontal={flippedHorizontal}
              flippedVertical={flippedVertical}
            />
          ) : (
            renderShape(shape, eraserActive, onEraseShape)
          ),
        )}
      </Group>

      {/* draft preview lives in raw/visual coordinates, matching the cursor exactly regardless of flip/rotation */}
      {draftShape && renderShape(draftShape, false)}
      {draftShape && draftShape.type !== 'freehand' && (
        <FeetLabel at={resizeHandlePoint(draftShape)} text={shapeSizeFeet(draftShape, gridSize)} />
      )}

      {rulerLine && rulerDistance > 2 && (
        <>
          <Line
            points={[rulerLine.start.x, rulerLine.start.y, rulerLine.end.x, rulerLine.end.y]}
            stroke="#ffffff"
            strokeWidth={2}
            dash={[8, 6]}
            listening={false}
          />
          <Circle x={rulerLine.start.x} y={rulerLine.start.y} radius={4} fill="#ffffff" listening={false} />
          <Circle x={rulerLine.end.x} y={rulerLine.end.y} radius={4} fill="#ffffff" listening={false} />
          <Text
            x={rulerMidX}
            y={rulerMidY - 20}
            width={160}
            offsetX={80}
            align="center"
            text={`${rulerBoxes.toFixed(1)} (${rulerFeet.toFixed(1)} feet)`}
            fontSize={14}
            fontStyle="bold"
            fill="#ffffff"
            stroke="#000000"
            strokeWidth={0.5}
            fillAfterStrokeEnabled
            listening={false}
          />
        </>
      )}
    </Layer>
  );
}
