/** Plan 12 S13: draw one floor of a generated battle layout on a 2D canvas - the New map preview
 * and the Generate dialog's preview. A schematic, not the art: flat material colours, walls,
 * doors (secret in violet), lights as glows, props as dots, room names, the grid. */
import type { BattleLayout } from '../../../editor/core/worldgen/battle/types';
import { groundFlat } from '../newmap/groundColours';

const PROP_COLOUR: Array<[RegExp, string]> = [
  [/^tree|^bush|^shrub|^fern/, '#3f5f2c'],
  [/^rock|^rubble/, '#9a958a'],
  [/^mushroom/, '#5fc9b4'],
  [/^bones/, '#e6dfcc'],
  [/^ship-wheel|^anchor|^bar|^market/, '#6b4a2a'],
];
const propColour = (id: string) => PROP_COLOUR.find(([re]) => re.test(id))?.[1] ?? '#8c8473';

const LIGHT_RGB: Record<string, string> = { fungus: '127,224,200', magic: '143,182,255', campfire: '255,150,70' };

/** Draws floor `floorIndex` of `layout` into `canvas`, `cell` canvas px per square. */
export function drawBattleLayout(canvas: HTMLCanvasElement, layout: BattleLayout, floorIndex: number, cell: number): void {
  const W = layout.mapW;
  const H = layout.mapH;
  canvas.width = Math.max(1, Math.round(W * cell));
  canvas.height = Math.max(1, Math.round(H * cell));
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const floor = layout.floors[Math.max(0, Math.min(layout.floors.length - 1, floorIndex))];
  ctx.fillStyle = layout.ground ? (layout.ground.material ? groundFlat(layout.ground.material) : layout.ground.colour) : '#24211d';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!floor) return;
  const P = (v: number) => v * cell;

  const areas = floor.areas.map((a, i) => ({ a, i })).sort((p, q) => (p.a.z ?? 0) - (q.a.z ?? 0) || p.i - q.i);
  for (const { a } of areas) {
    ctx.globalAlpha = a.opacity ?? 1;
    ctx.fillStyle = a.material ? groundFlat(a.material) : a.colour;
    ctx.beginPath();
    if (a.shape === 'polygon' && a.points && a.points.length >= 6) {
      ctx.moveTo(P(a.points[0]), P(a.points[1]));
      for (let k = 2; k < a.points.length; k += 2) ctx.lineTo(P(a.points[k]), P(a.points[k + 1]));
      ctx.closePath();
    } else if (a.shape === 'ellipse') {
      const w = a.w ?? 0;
      const h = a.h ?? 0;
      ctx.ellipse(P((a.x ?? 0) + w / 2), P((a.y ?? 0) + h / 2), Math.max(0.5, P(w / 2)), Math.max(0.5, P(h / 2)), 0, 0, Math.PI * 2);
    } else {
      ctx.rect(P(a.x ?? 0), P(a.y ?? 0), P(a.w ?? 0), P(a.h ?? 0));
    }
    ctx.fill();
    if (a.border) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = a.border.colour;
      ctx.lineWidth = Math.max(1, P(a.border.widthSq));
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;

  for (const p of floor.paths) {
    if (p.points.length < 4) continue;
    ctx.strokeStyle = p.style === 'stream' ? groundFlat('water') : p.style === 'road' ? '#8a6f4e' : p.colour;
    ctx.lineWidth = Math.max(1, P(p.widthSq));
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash(p.style === 'dashed' || p.style === 'dotted' ? [cell * 0.4, cell * 0.3] : []);
    ctx.beginPath();
    ctx.moveTo(P(p.points[0]), P(p.points[1]));
    for (let k = 2; k < p.points.length; k += 2) ctx.lineTo(P(p.points[k]), P(p.points[k + 1]));
    if (p.closed) ctx.closePath();
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // the grid
  if (cell >= 5) {
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= W; x++) {
      ctx.moveTo(Math.round(x * cell) + 0.5, 0);
      ctx.lineTo(Math.round(x * cell) + 0.5, canvas.height);
    }
    for (let y = 0; y <= H; y++) {
      ctx.moveTo(0, Math.round(y * cell) + 0.5);
      ctx.lineTo(canvas.width, Math.round(y * cell) + 0.5);
    }
    ctx.stroke();
  }

  for (const pr of floor.props) {
    ctx.fillStyle = propColour(pr.prop);
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.arc(P(pr.x), P(pr.y), Math.max(1.5, P(pr.sizeSq) * 0.4), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  for (const l of floor.lights) {
    const x = P(l.x);
    const y = P(l.y);
    const r = cell * (l.kind === 'candle' || l.kind === 'fungus' ? 1.6 : 3);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const rgb = LIGHT_RGB[l.kind] ?? '255,210,120';
    g.addColorStop(0, `rgba(${rgb},0.55)`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  ctx.strokeStyle = '#efe7d6';
  ctx.lineWidth = Math.max(2, cell / 5);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const w of floor.walls) {
    if (w.length < 4) continue;
    ctx.beginPath();
    ctx.moveTo(P(w[0]), P(w[1]));
    for (let k = 2; k < w.length; k += 2) ctx.lineTo(P(w[k]), P(w[k + 1]));
    ctx.stroke();
  }
  for (const d of floor.doors) {
    ctx.strokeStyle = d.secret ? '#b48ad6' : '#e0a040';
    ctx.lineWidth = Math.max(2, cell / 3);
    ctx.beginPath();
    ctx.moveTo(P(d.points[0]), P(d.points[1]));
    ctx.lineTo(P(d.points[2]), P(d.points[3]));
    ctx.stroke();
  }

  if (cell >= 6) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const l of floor.labels) {
      const size = Math.max(8, Math.round(cell * (l.size === 'small' ? 0.55 : 0.5)));
      ctx.font = `${l.size === 'small' ? 600 : 500} ${size}px Georgia, serif`;
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(20,16,12,0.75)';
      ctx.strokeText(l.text, P(l.x), P(l.y));
      ctx.fillStyle = '#f3ead2';
      ctx.fillText(l.text, P(l.x), P(l.y));
    }
  }
  for (const n of floor.notes) {
    if (n.kind !== 'trap' && n.kind !== 'treasure') continue;
    ctx.fillStyle = n.kind === 'trap' ? '#d24b3a' : '#e8c34a';
    const s = Math.max(3, cell * 0.35);
    ctx.beginPath();
    ctx.moveTo(P(n.x), P(n.y) - s);
    ctx.lineTo(P(n.x) + s, P(n.y) + s * 0.8);
    ctx.lineTo(P(n.x) - s, P(n.y) + s * 0.8);
    ctx.closePath();
    ctx.fill();
  }
}
