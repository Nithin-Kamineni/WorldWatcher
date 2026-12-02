/** Draws the handout's "here be dragons" marks (F7) onto a 2D canvas (browser only). The places
 * come from `makeHandout(...).dragons`: each mark is centred on (x, y) in output px, its text
 * `size` px tall, rotated by `angle`. A small hand-drawn sea serpent (humps over a wavy water
 * line) sits to the left of the words; the whole group is centred on the mark. */
import type { DragonMark } from '../core/handout/handout';
import { DISPLAY_FONT } from '../../theme/editorTokens';

export const HANDOUT_DRAGON_TEXT = 'Here be dragons';
const DEFAULT_INK = '#4a3a28';

export function drawHandoutMarks(ctx: CanvasRenderingContext2D, dragons: DragonMark[], opts: { font?: string; ink?: string } = {}): void {
  const family = opts.font ?? DISPLAY_FONT ?? 'Georgia, serif';
  const ink = opts.ink ?? DEFAULT_INK;
  for (const d of dragons) {
    const s = d.size;
    ctx.save();
    ctx.translate(d.x, d.y);
    ctx.rotate(d.angle);
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = ink;
    ctx.strokeStyle = ink;
    ctx.font = `italic ${s.toFixed(1)}px ${family}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const textW = ctx.measureText(HANDOUT_DRAGON_TEXT).width;
    const glyphW = s * 2.3;
    const gap = s * 0.45;
    const left = -(glyphW + gap + textW) / 2;
    drawSerpent(ctx, left, 0, s);
    ctx.fillText(HANDOUT_DRAGON_TEXT, left + glyphW + gap, 0);
    ctx.restore();
  }
}

/** A sea serpent about 2.3 s wide, its water line at y + 0.45 s: head, two humps, a tail flick. */
function drawSerpent(ctx: CanvasRenderingContext2D, x: number, y: number, s: number): void {
  const X = (u: number) => x + u * s;
  const Y = (v: number) => y + v * s;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // the body: head rising on the left, two humps, a tail curling up
  ctx.lineWidth = Math.max(1, s * 0.11);
  ctx.beginPath();
  ctx.moveTo(X(0.05), Y(0.45));
  ctx.bezierCurveTo(X(0.05), Y(-0.1), X(0.2), Y(-0.55), X(0.45), Y(-0.45)); // neck
  ctx.bezierCurveTo(X(0.6), Y(-0.4), X(0.62), Y(-0.2), X(0.5), Y(-0.18)); // snout under
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(X(0.75), Y(0.45));
  ctx.bezierCurveTo(X(0.8), Y(-0.25), X(1.2), Y(-0.25), X(1.25), Y(0.45)); // hump 1
  ctx.moveTo(X(1.45), Y(0.45));
  ctx.bezierCurveTo(X(1.5), Y(-0.05), X(1.8), Y(-0.05), X(1.85), Y(0.45)); // hump 2
  ctx.moveTo(X(2.0), Y(0.45));
  ctx.bezierCurveTo(X(2.1), Y(0.2), X(2.3), Y(0.1), X(2.25), Y(-0.15)); // tail
  ctx.bezierCurveTo(X(2.22), Y(-0.25), X(2.12), Y(-0.2), X(2.15), Y(-0.1)); // tail curl
  ctx.stroke();

  // eye and a little fin on the first hump
  ctx.beginPath();
  ctx.arc(X(0.38), Y(-0.36), Math.max(0.6, s * 0.045), 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = Math.max(0.8, s * 0.07);
  ctx.beginPath();
  ctx.moveTo(X(0.92), Y(-0.05));
  ctx.lineTo(X(1.0), Y(-0.28));
  ctx.lineTo(X(1.08), Y(-0.06));
  ctx.stroke();

  // the water: a wavy line under it all, and a shorter ripple below
  ctx.lineWidth = Math.max(0.8, s * 0.06);
  ctx.beginPath();
  ctx.moveTo(X(-0.15), Y(0.5));
  for (let i = 0; i < 6; i++) {
    const u0 = -0.15 + i * 0.42;
    ctx.quadraticCurveTo(X(u0 + 0.105), Y(0.38), X(u0 + 0.21), Y(0.5));
    ctx.quadraticCurveTo(X(u0 + 0.315), Y(0.62), X(u0 + 0.42), Y(0.5));
  }
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(X(0.5), Y(0.72));
  ctx.quadraticCurveTo(X(0.7), Y(0.64), X(0.9), Y(0.72));
  ctx.quadraticCurveTo(X(1.1), Y(0.8), X(1.3), Y(0.72));
  ctx.stroke();
}
