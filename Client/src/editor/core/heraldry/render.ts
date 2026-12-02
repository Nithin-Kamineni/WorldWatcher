/** Plan 12 S7 (F8): arms and flags as SVG strings.
 *
 * The shield is drawn in a 100 x 120 frame (fess point at (50, 54)), clipped to its shape; the field,
 * the ordinary, the charges and a mark of difference are laid in that order, then a painted finish
 * (soft highlight, edge shade, ink outline). Charges come from `charges.ts`, fitted into the slots
 * `chargeSlots` gives them. Every id is prefixed, so a page can hold hundreds of shields.
 *
 * A flag (`flagSvg`) is drawn in a 150 x 100 frame from the same arms: a divided field becomes a
 * bicolour / quartered / striped flag, an ordinary its flag form (a fess a triband, a cross a Nordic
 * cross), and a plain field with a charge a banner of arms or a tricolour with the charge on it. */
import type { Arms, ChargeKind, Ordinary, ShieldShape, Tincture, TinctureHex } from './types';
import { CHARGE_ART, type ChargeArt } from './charges';
import { CHARGE_INFO } from './chargeInfo';
import { chargeOnOrdinary, isCounterchanged, markOnOrdinary } from './rules';
import { hash32 } from './generate';

/** The painted palette: muted, slightly warm, readable on light and dark UI. */
export const TINCTURE_HEX: TinctureHex = {
  or: '#d6a72c',
  argent: '#eeebe3',
  gules: '#b0281f',
  azure: '#24508f',
  vert: '#2f6d3c',
  purpure: '#6b3f7c',
  sable: '#252322',
  ermine: '#f1ede3',
};

/** Deep shades for doors, windows, eyes and jewels on a charge of each tincture. */
const DARK_HEX: Record<Tincture, string> = {
  or: '#6e4a0c',
  argent: '#55524b',
  gules: '#4a0d09',
  azure: '#0c2246',
  vert: '#0f2d16',
  purpure: '#2c1234',
  sable: '#8a8580',
  ermine: '#3a3733',
};

/** Interior line colour on a charge of each tincture. */
const DETAIL_HEX: Record<Tincture, string> = {
  or: 'rgba(84,52,6,0.72)',
  argent: 'rgba(70,64,56,0.62)',
  gules: 'rgba(40,6,4,0.6)',
  azure: 'rgba(4,16,40,0.62)',
  vert: 'rgba(4,22,8,0.62)',
  purpure: 'rgba(24,6,30,0.6)',
  sable: 'rgba(255,250,240,0.42)',
  ermine: 'rgba(60,56,50,0.6)',
};

const INK = '#2a1f16';
const FX = 50;
const FY = 54;

const f = (n: number): string => (Math.round(n * 100) / 100).toString();

// ------------------------------------------------------------------------------ shields

const SHIELD_PATH: Record<ShieldShape, string> = {
  heater: 'M0 0H100V50C100 82 79 105 50 120C21 105 0 82 0 50Z',
  french: 'M0 0H100V94C100 106 92 110 80 110H62C55 110 51 113 50 119C49 113 45 110 38 110H20C8 110 0 106 0 94Z',
  round: 'M0 0H100V68A50 50 0 0 1 0 68Z',
  lozenge: 'M50 0L100 60L50 120L0 60Z',
};

/** Default id prefix: a hash of the arms, so equal arms share a prefix but differ from others. */
export function armsIdPrefix(a: Arms, salt = 0): string {
  const s = JSON.stringify(a);
  let h = hash32(salt, s.length);
  for (let i = 0; i < s.length; i++) h = hash32(h, s.charCodeAt(i));
  return `hz${h.toString(36)}`;
}

const sanitizeId = (p: string): string => p.replace(/[^A-Za-z0-9_-]/g, '') || 'hz';

// ------------------------------------------------------------------------------ paint context

interface Ctx {
  p: string;
  arms: Arms;
  defs: string[];
  /** id of the clip covering the field's SECOND tincture (divided fields only). */
  regionB?: string;
  erm: Map<string, string>;
  n: number;
}

const ERMINE_SPOT =
  'M0 -1.2C0.9 1 1.6 3.2 2.1 5L0.55 4.1L0 5.6L-0.55 4.1L-2.1 5C-1.6 3.2 -0.9 1 0 -1.2Z' +
  'M-0.75 -2.6A0.75 0.75 0 1 0 0.75 -2.6A0.75 0.75 0 1 0 -0.75 -2.6Z' +
  'M-2.25 -1.4A0.72 0.72 0 1 0 -0.81 -1.4A0.72 0.72 0 1 0 -2.25 -1.4Z' +
  'M0.81 -1.4A0.72 0.72 0 1 0 2.25 -1.4A0.72 0.72 0 1 0 0.81 -1.4Z';

/** The fill for a tincture; ermine is a pattern, sized in shield units whatever the local scale. */
function paint(ctx: Ctx, t: Tincture, localScale = 1): string {
  if (t !== 'ermine') return TINCTURE_HEX[t];
  const key = localScale.toFixed(4);
  let id = ctx.erm.get(key);
  if (!id) {
    id = `${ctx.p}-erm${ctx.erm.size}`;
    ctx.erm.set(key, id);
    const tf = localScale === 1 ? '' : ` patternTransform="scale(${f(1 / localScale)})"`;
    ctx.defs.push(
      `<pattern id="${id}" patternUnits="userSpaceOnUse" width="14" height="18"${tf}>` +
        `<rect width="14" height="18" fill="${TINCTURE_HEX.ermine}"/>` +
        `<path d="${ERMINE_SPOT}" transform="translate(3.5 4.5) scale(1.15)" fill="#1c1a18"/>` +
        `<path d="${ERMINE_SPOT}" transform="translate(10.5 13.5) scale(1.15)" fill="#1c1a18"/>` +
        `</pattern>`,
    );
  }
  return `url(#${id})`;
}

/** Draw an element in its tincture, or counterchanged across a divided field. */
function painted(ctx: Ctx, t: Tincture, draw: (t: Tincture) => string): string {
  if (!isCounterchanged(ctx.arms, t) || !ctx.regionB) return draw(t);
  const [a, b] = ctx.arms.field.tinctures as [Tincture, Tincture];
  return `${draw(b)}<g clip-path="url(#${ctx.regionB})">${draw(a)}</g>`;
}

function pathEl(d: string, fill: string, extra = ''): string {
  return `<path d="${d}" fill="${fill}"${extra}/>`;
}

// ------------------------------------------------------------------------------ field

function poly(pts: number[]): string {
  let d = '';
  for (let i = 0; i < pts.length; i += 2) d += `${i ? 'L' : 'M'}${f(pts[i])} ${f(pts[i + 1])}`;
  return d + 'Z';
}
const rect = (x0: number, y0: number, x1: number, y1: number): string => `M${f(x0)} ${f(y0)}H${f(x1)}V${f(y1)}H${f(x0)}Z`;

/** The second tincture's region of a divided shield (shield frame). */
function shieldRegionB(division: Arms['field']['division']): string {
  switch (division) {
    case 'per-pale':
      return rect(50, -5, 105, 125);
    case 'per-fess':
      return rect(-5, FY, 105, 125);
    case 'per-bend':
      return poly([-10, FY - 60, 130, FY + 80, -10, FY + 80]);
    case 'per-bend-sinister':
      return poly([110, FY - 60, -30, FY + 80, 110, FY + 80]);
    case 'per-chevron':
      return poly([-20, 104, 50, 34, 120, 104, 120, 130, -20, 130]);
    case 'per-saltire':
      return poly([-10, FY - 60, FX, FY, -10, FY + 60]) + poly([110, FY - 60, FX, FY, 110, FY + 60]);
    case 'quarterly':
      return rect(50, -5, 105, FY) + rect(-5, FY, 50, 125);
    case 'paly': {
      let d = '';
      for (let k = 1; k < 6; k += 2) d += rect((k * 100) / 6, -5, ((k + 1) * 100) / 6, 125);
      return d;
    }
    case 'barry': {
      let d = '';
      for (let k = 1; k < 6; k += 2) d += rect(-5, k * 20, 105, (k + 1) * 20 + (k === 5 ? 5 : 0));
      return d;
    }
    case 'bendy': {
      // six strips between lines y = x + c, c over [-100, 120]
      let d = '';
      const step = 220 / 6;
      for (let k = 1; k < 6; k += 2) {
        const c0 = -100 + k * step;
        const c1 = c0 + step;
        d += poly([-30, -30 + c0, 150, 150 + c0, 150, 150 + c1, -30, -30 + c1]);
      }
      return d;
    }
    case 'chequy': {
      let d = '';
      const s = 100 / 6;
      for (let j = 0; j < 8; j++) for (let i = 0; i < 6; i++) if ((i + j) % 2) d += rect(i * s, j * s, (i + 1) * s, (j + 1) * s);
      return d;
    }
    case 'gyronny':
      return gyrons(FX, FY, 200);
    default:
      return '';
  }
}

/** Gyronny of eight: the odd gyrons, starting from the one dexter of the line in chief. */
function gyrons(cx: number, cy: number, r: number): string {
  const dirs: Array<[number, number]> = [
    [0, -1],
    [1, -1],
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
  ];
  let d = '';
  for (let k = 1; k < 8; k += 2) {
    const [ax, ay] = dirs[k];
    const [bx, by] = dirs[(k + 1) % 8];
    d += poly([cx, cy, cx + ax * r, cy + ay * r, cx + bx * r, cy + by * r]);
  }
  return d;
}

// ------------------------------------------------------------------------------ ordinaries

const BORDURE = 10;

function saltireShape(cx: number, cy: number, half: number, reach: number): string {
  const d = half * Math.SQRT2;
  // band A: y - x = cy - cx (+-d); band B: y + x = cy + cx (+-d)
  const a0 = cy - cx;
  const b0 = cy + cx;
  const L = cx - reach;
  const R = cx + reach;
  return poly([
    L, L + a0 - d,
    cx, cy - d,
    R, b0 - R - d,
    R, b0 - R + d,
    cx + d, cy,
    R, R + a0 - d,
    R, R + a0 + d,
    cx, cy + d,
    L, b0 - L + d,
    L, b0 - L - d,
    cx - d, cy,
    L, L + a0 + d,
  ]);
}

/** Ordinary geometry in the shield frame (bordure is drawn as a stroke, see `drawOrdinary`). */
function ordinaryPath(kind: Ordinary): string {
  switch (kind) {
    case 'chief':
      return rect(-5, -5, 105, 33);
    case 'fess':
      return rect(-5, 41, 105, 67);
    case 'pale':
      return rect(37, -5, 63, 125);
    case 'bend':
      return poly([-20, -20 + 4 - 18.4, 140, 140 + 4 - 18.4, 140, 140 + 4 + 18.4, -20, -20 + 4 + 18.4]);
    case 'bend-sinister':
      return poly([120, -20 + 4 - 18.4, -40, 140 + 4 - 18.4, -40, 140 + 4 + 18.4, 120, -20 + 4 + 18.4]);
    case 'chevron':
      return poly([-20, 100, 50, 30, 120, 100, 120, 134, 50, 64, -20, 134]);
    case 'cross':
      return 'M38 -5H62V42H105V66H62V125H38V66H-5V42H38Z';
    case 'saltire':
      return saltireShape(FX, FY, 11, 90);
    case 'pile':
      return poly([24, -5, 76, -5, 50, 102]);
    case 'canton':
      return rect(-5, -5, 36, 36);
    case 'label':
      return 'M10 11H90V16.5H79.5L82 36H67L69.5 16.5H57.5L60 36H40L42.5 16.5H30.5L33 36H18L20.5 16.5H10Z';
    default:
      return '';
  }
}

function drawOrdinary(ctx: Ctx, kind: NonNullable<Arms['ordinary']>['kind'], t: Tincture, shield: string): string {
  if (kind === 'bordure') {
    return painted(
      ctx,
      t,
      (tt) =>
        `<path d="${shield}" fill="none" stroke="${INK}" stroke-width="${2 * BORDURE + 1.6}"/>` +
        `<path d="${shield}" fill="none" stroke="${paint(ctx, tt)}" stroke-width="${2 * BORDURE}"/>`,
    );
  }
  const d = ordinaryPath(kind);
  return painted(ctx, t, (tt) => pathEl(d, paint(ctx, tt), ` stroke="${INK}" stroke-width="0.9" stroke-linejoin="round"`));
}

// ------------------------------------------------------------------------------ charges

interface Slot {
  x: number;
  y: number;
  s: number;
  /** two crossed charges (in saltire) */
  crossed?: boolean;
}

type Arr = Array<[number, number]>;
const slots = (pts: Arr, s: number): Slot[] => pts.map(([x, y]) => ({ x, y, s }));

/** Where the charges go, in the shield frame. */
export function chargeSlots(a: Arms, shape: ShieldShape = 'heater'): Slot[] {
  const c = a.charge;
  if (!c) return [];
  const n = c.count;
  const o = a.ordinary?.kind;
  const pair = CHARGE_INFO[c.kind].pair;
  let out: Slot[];
  if (chargeOnOrdinary(a)) {
    switch (o) {
      case 'fess':
        out = slots([[50, 54]], 22);
        break;
      case 'pale':
        out = n === 1 ? slots([[50, 54]], 22) : slots([[50, 20], [50, 54], [50, 88]], 20);
        break;
      case 'bend':
        out = n === 1 ? slots([[50, 54]], 21) : slots([[26, 30], [50, 54], [74, 78]], 18);
        break;
      case 'bend-sinister':
        out = n === 1 ? slots([[50, 54]], 21) : slots([[74, 30], [50, 54], [26, 78]], 18);
        break;
      case 'cross':
        out = slots([[50, 54]], 20);
        break;
      case 'saltire':
        out = slots([[50, 54]], 18);
        break;
      default: // pile
        out = slots([[50, 30]], 26);
    }
  } else {
    const chief = o === 'chief' || a.mark?.kind === 'chief';
    const bordure = o === 'bordure' || (!o && a.mark?.kind === 'bordure');
    if (o === 'fess') out = n === 3 ? slots([[27, 21], [73, 21], [50, 89]], 26) : slots([[50, 21], [50, 89]], 26);
    else if (o === 'chevron') out = slots([[24, 23], [76, 23], [50, 90]], 26);
    else if (o === 'pale') out = slots([[19, 54], [81, 54]], 26);
    else if (o === 'bend') out = slots([[76, 25], [25, 84]], 28);
    else if (o === 'bend-sinister') out = slots([[24, 25], [75, 84]], 28);
    else if (chief) {
      if (n === 1) out = slots([[50, 73]], 50);
      else if (n === 3) out = slots([[29, 53], [71, 53], [50, 92]], 28);
      else if (pair === 'pale') out = slots([[50, 52], [50, 91]], 30);
      else if (pair === 'fess') out = slots([[30, 68], [70, 68]], 34);
      else out = [{ x: 50, y: 72, s: 56, crossed: true }];
    } else if (bordure) {
      if (n === 1) out = slots([[50, 55]], 54);
      else if (n === 3) out = slots([[31, 35], [69, 35], [50, 81]], 29);
      else if (pair === 'pale') out = slots([[50, 33], [50, 79]], 32);
      else if (pair === 'fess') out = slots([[31, 54], [69, 54]], 33);
      else out = [{ x: 50, y: 56, s: 58, crossed: true }];
    } else {
      if (n === 1) out = slots([[50, 55]], 68);
      else if (n === 3) out = slots([[28, 32], [72, 32], [50, 84]], 34);
      else if (pair === 'pale') out = slots([[50, 30], [50, 80]], 38);
      else if (pair === 'fess') out = slots([[29, 52], [71, 52]], 38);
      else out = [{ x: 50, y: 54, s: 70, crossed: true }];
    }
  }
  if (shape === 'lozenge') out = out.map((s) => ({ ...s, x: 50 + (s.x - 50) * 0.72, y: 60 + (s.y - 60) * 0.72, s: s.s * 0.7 }));
  return out;
}

/** Bounds of a drawing from its body / line coordinates (cached per kind). */
const boxCache = new Map<ChargeKind, [number, number, number, number]>();

function pathBounds(d: string, acc: [number, number, number, number], pad: number): void {
  const re = /([MLCQSTHVAZmlcqsthvaz])|(-?\d*\.?\d+(?:e-?\d+)?)/g;
  let cmd = 'M';
  let nums: number[] = [];
  let cx = 0;
  let cy = 0;
  const add = (x: number, y: number) => {
    acc[0] = Math.min(acc[0], x - pad);
    acc[1] = Math.min(acc[1], y - pad);
    acc[2] = Math.max(acc[2], x + pad);
    acc[3] = Math.max(acc[3], y + pad);
  };
  const flush = () => {
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const per = C === 'H' || C === 'V' ? 1 : C === 'A' ? 7 : C === 'C' ? 6 : C === 'Q' || C === 'S' ? 4 : C === 'Z' ? 0 : 2;
    if (!per) return;
    for (let i = 0; i + per <= nums.length; i += per) {
      const g = nums.slice(i, i + per);
      if (C === 'H') cx = rel ? cx + g[0] : g[0];
      else if (C === 'V') cy = rel ? cy + g[0] : g[0];
      else {
        if (C !== 'A') for (let k = 0; k + 1 < per - 2; k += 2) add(rel ? cx + g[k] : g[k], rel ? cy + g[k + 1] : g[k + 1]);
        cx = rel ? cx + g[per - 2] : g[per - 2];
        cy = rel ? cy + g[per - 1] : g[per - 1];
      }
      add(cx, cy);
    }
    nums = [];
  };
  let m: RegExpExecArray | null;
  while ((m = re.exec(d))) {
    if (m[1]) {
      flush();
      cmd = m[1];
    } else nums.push(parseFloat(m[2]));
  }
  flush();
}

function artBox(kind: ChargeKind, art: ChargeArt): [number, number, number, number] {
  const hit = boxCache.get(kind);
  if (hit) return hit;
  let box: [number, number, number, number];
  if (art.box) box = art.box;
  else {
    box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const part of art.parts) if (part.kind === 'body' || part.kind === 'line') pathBounds(part.d, box, part.kind === 'line' ? (part.w ?? 2) / 2 : 0);
  }
  boxCache.set(kind, box);
  return box;
}

/** One charge drawn into a slot, in one tincture. */
function chargeMarkup(ctx: Ctx, kind: ChargeKind, t: Tincture, slot: Slot, rotate = 0, shade = true): string {
  const art = CHARGE_ART[kind];
  const [x0, y0, x1, y1] = artBox(kind, art);
  const k = slot.s / Math.max(x1 - x0, y1 - y0);
  const tf = `translate(${f(slot.x)} ${f(slot.y)})${rotate ? ` rotate(${rotate})` : ''} scale(${f(k)}) translate(${f(-(x0 + x1) / 2)} ${f(-(y0 + y1) / 2)})`;
  const fill = paint(ctx, t, k);
  const ow = f(1.05 / k);
  let shadow = '';
  let s = '';
  for (const part of art.parts) {
    const rule = part.evenodd ? ' fill-rule="evenodd"' : '';
    switch (part.kind) {
      case 'body':
        if (shade) shadow += `<path d="${part.d}"${rule}/>`;
        s += `<path d="${part.d}" fill="${fill}"${rule} stroke="${INK}" stroke-width="${ow}" stroke-linejoin="round"/>`;
        break;
      case 'line': {
        const w = part.w ?? 2;
        if (shade) shadow += `<path d="${part.d}" fill="none" stroke="#000" stroke-width="${f(w + 2.1 / k)}" stroke-linecap="round"/>`;
        s += `<path d="${part.d}" fill="none" stroke="${INK}" stroke-width="${f(w + 2.1 / k)}" stroke-linecap="round" stroke-linejoin="round"/>`;
        s += `<path d="${part.d}" fill="none" stroke="${fill}" stroke-width="${f(w)}" stroke-linecap="round" stroke-linejoin="round"/>`;
        break;
      }
      case 'dark':
        s += `<path d="${part.d}" fill="${DARK_HEX[t]}"/>`;
        break;
      case 'detail':
        s += `<path d="${part.d}" fill="none" stroke="${DETAIL_HEX[t]}" stroke-width="${f(0.72 / k)}" stroke-linecap="round" stroke-linejoin="round"/>`;
        break;
    }
  }
  const shadowG = shadow ? `<g transform="translate(${f(0.9 / k)} ${f(1.1 / k)})" fill="#000" fill-opacity="0.2" stroke-opacity="0.2">${shadow}</g>` : '';
  return `<g transform="${tf}">${shadowG}${s}</g>`;
}

function drawCharges(ctx: Ctx, list: Slot[], kind: ChargeKind, t: Tincture, shade: boolean): string {
  return painted(ctx, t, (tt) =>
    list
      .map((slot) => (slot.crossed ? chargeMarkup(ctx, kind, tt, slot, -38, shade) + chargeMarkup(ctx, kind, tt, slot, 38, shade) : chargeMarkup(ctx, kind, tt, slot, 0, shade)))
      .join(''),
  );
}

// ------------------------------------------------------------------------------ shield SVG

export interface ArmsSvgOptions {
  size: number;
  shape?: ShieldShape;
  idPrefix?: string;
  shade?: boolean;
}

export function armsSvg(a: Arms, opts: ArmsSvgOptions): string {
  const shape = opts.shape ?? 'heater';
  const shade = opts.shade ?? true;
  const p = sanitizeId(opts.idPrefix ?? armsIdPrefix(a));
  const shield = SHIELD_PATH[shape];
  const ctx: Ctx = { p, arms: a, defs: [], erm: new Map(), n: 0 };
  ctx.defs.push(`<clipPath id="${p}-clip"><path d="${shield}"/></clipPath>`);
  const [t0, t1] = a.field.tinctures;
  let body = `<rect x="-5" y="-5" width="110" height="130" fill="${paint(ctx, t0)}"/>`;
  if (a.field.division !== 'plain' && t1) {
    const rb = shieldRegionB(a.field.division);
    ctx.regionB = `${p}-rb`;
    ctx.defs.push(`<clipPath id="${ctx.regionB}"><path d="${rb}"/></clipPath>`);
    body += `<path d="${rb}" fill="${paint(ctx, t1)}" stroke="${INK}" stroke-width="0.8" stroke-linejoin="round"/>`;
  }
  if (a.ordinary) body += drawOrdinary(ctx, a.ordinary.kind, a.ordinary.tincture, shield);
  if (a.charge) body += drawCharges(ctx, chargeSlots(a, shape), a.charge.kind, a.charge.tincture, shade);
  if (a.mark) body += drawOrdinary(ctx, a.mark.kind, a.mark.tincture, shield);
  let finish = '';
  if (shade) {
    ctx.defs.push(
      `<radialGradient id="${p}-hl" cx="0.3" cy="0.2" r="0.85"><stop offset="0" stop-color="#fff" stop-opacity="0.34"/><stop offset="0.45" stop-color="#fff" stop-opacity="0.08"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>`,
      `<radialGradient id="${p}-vg" cx="0.5" cy="0.42" r="0.72"><stop offset="0.55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#1a0f05" stop-opacity="0.34"/></radialGradient>`,
    );
    finish =
      `<rect x="-5" y="-5" width="110" height="130" fill="url(#${p}-hl)"/>` +
      `<rect x="-5" y="-5" width="110" height="130" fill="url(#${p}-vg)"/>` +
      `<path d="${shield}" fill="none" stroke="#000" stroke-opacity="0.22" stroke-width="4.5"/>` +
      `<path d="${shield}" fill="none" stroke="#fff" stroke-opacity="0.18" stroke-width="1.2" transform="translate(50 54) scale(0.955) translate(-50 -54)"/>`;
  }
  const outline = `<path d="${shield}" fill="none" stroke="${INK}" stroke-width="1.9" stroke-linejoin="round"/>`;
  const w = opts.size;
  const h = (opts.size * 123) / 103;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1.5 -1.5 103 123" width="${f(w)}" height="${f(h)}">` +
    `<defs>${ctx.defs.join('')}</defs>` +
    `<g clip-path="url(#${p}-clip)">${body}${finish}</g>${outline}</svg>`
  );
}

// ------------------------------------------------------------------------------ flags

const FW = 150;
const FH = 100;

function flagRegionB(division: Arms['field']['division']): string {
  switch (division) {
    case 'per-pale':
      return rect(75, -1, 151, 101);
    case 'per-fess':
      return rect(-1, 50, 151, 101);
    case 'per-bend':
      return poly([0, 0, 150, 100, 0, 100]);
    case 'per-bend-sinister':
      return poly([150, 0, 150, 100, 0, 100]);
    case 'per-chevron':
      return poly([-1, -1, 62, 50, -1, 101]);
    case 'per-saltire':
      return poly([-1, -1, 75, 50, -1, 101]) + poly([151, -1, 75, 50, 151, 101]);
    case 'quarterly':
      return rect(75, -1, 151, 50) + rect(-1, 50, 75, 101);
    case 'paly': {
      let d = '';
      for (let k = 1; k < 6; k += 2) d += rect(k * 25, -1, (k + 1) * 25 + (k === 5 ? 1 : 0), 101);
      return d;
    }
    case 'barry': {
      let d = '';
      const s = 100 / 6;
      for (let k = 1; k < 6; k += 2) d += rect(-1, k * s, 151, (k + 1) * s + (k === 5 ? 1 : 0));
      return d;
    }
    case 'bendy': {
      let d = '';
      const step = 250 / 8;
      for (let k = 1; k < 8; k += 2) {
        const c0 = -150 + k * step;
        const c1 = c0 + step;
        d += poly([-10, -10 + c0, 170, 170 + c0, 170, 170 + c1, -10, -10 + c1]);
      }
      return d;
    }
    case 'chequy': {
      let d = '';
      for (let j = 0; j < 4; j++) for (let i = 0; i < 6; i++) if ((i + j) % 2) d += rect(i * 25, j * 25, (i + 1) * 25, (j + 1) * 25);
      return d;
    }
    case 'gyronny':
      return gyrons(75, 50, 200);
    default:
      return '';
  }
}

function flagOrdinary(kind: NonNullable<Arms['ordinary']>['kind']): string {
  const band = 10 * Math.sqrt(1 + (100 / 150) ** 2);
  switch (kind) {
    case 'chief':
      return rect(-1, -1, 151, 33.4);
    case 'fess':
      return rect(-1, 33.3, 151, 66.7);
    case 'pale':
      return rect(50, -1, 100, 101);
    case 'cross':
      return 'M40 -1H60V40H151V60H60V101H40V60H-1V40H40Z';
    case 'saltire':
      return poly([-1, -1 - 12, 151, 101 - 12, 151, 101 + 12, -1, -1 + 12]) + poly([151, -1 - 12, -1, 101 - 12, -1, 101 + 12, 151, -1 + 12]);
    case 'bend':
      return poly([-10, -10 * (2 / 3) - band, 160, 160 * (2 / 3) - band, 160, 160 * (2 / 3) + band, -10, -10 * (2 / 3) + band]);
    case 'bend-sinister':
      return poly([-10, 100 + 10 * (2 / 3) - band, 160, 100 - 160 * (2 / 3) - band, 160, 100 - 160 * (2 / 3) + band, -10, 100 + 10 * (2 / 3) + band]);
    case 'chevron':
      return poly([-1, -1, 64, 50, -1, 101, -1, 77, 33, 50, -1, 23]);
    case 'pile':
      return poly([42, -1, 108, -1, 75, 101]);
    case 'canton':
      return rect(-1, -1, 62, 50);
    case 'label':
      return 'M8 7H80V12.5H70L72 28H60L62 12.5H50L52 28H40L42 12.5H30L32 28H20L22 12.5H8Z';
    case 'bordure':
      return `${rect(-1, -1, 151, 101)}${rect(10, 10, 140, 90)}`;
  }
}

/** Where a flag's charges go and how many it shows. */
function flagSlots(a: Arms, recipe: 'banner' | 'tricolour' | 'bicolour'): Slot[] {
  const c = a.charge;
  if (!c) return [];
  const n = c.count;
  const o = a.ordinary?.kind;
  const pair = CHARGE_INFO[c.kind].pair;
  const two = (s: number, cx: number, cy: number, dx: number, dy: number): Slot[] =>
    pair === 'saltire'
      ? [{ x: cx, y: cy, s: s * 1.5, crossed: true }]
      : pair === 'pale'
        ? slots([[cx, cy - dy], [cx, cy + dy]], s)
        : slots([[cx - dx, cy], [cx + dx, cy]], s);
  if (chargeOnOrdinary(a)) {
    switch (o) {
      case 'fess':
        return slots([[75, 50]], 25);
      case 'pale':
        return n === 1 ? slots([[75, 50]], 34) : slots([[75, 19], [75, 50], [75, 81]], 22);
      case 'bend':
        return n === 1 ? slots([[75, 50]], 18) : slots([[36, 24], [75, 50], [114, 76]], 16);
      case 'bend-sinister':
        return n === 1 ? slots([[75, 50]], 18) : slots([[36, 76], [75, 50], [114, 24]], 16);
      case 'cross':
        return slots([[50, 50]], 17);
      case 'saltire':
        return slots([[75, 50]], 18);
      default:
        return slots([[75, 30]], 28);
    }
  }
  const chief = o === 'chief' || a.mark?.kind === 'chief';
  const bordure = o === 'bordure' || (!o && a.mark?.kind === 'bordure');
  if (o === 'fess') return n === 3 ? slots([[45, 17], [105, 17], [75, 83]], 22) : slots([[75, 17], [75, 83]], 22);
  if (o === 'chevron') return n === 3 ? slots([[95, 26], [130, 26], [112, 74]], 26) : slots([[105, 50]], 40);
  if (o === 'pale') return slots([[25, 50], [125, 50]], 32);
  if (o === 'bend') return slots([[112, 26], [38, 74]], 30);
  if (o === 'bend-sinister') return slots([[38, 26], [112, 74]], 30);
  if (o === 'canton') return n === 1 ? slots([[106, 56]], 48) : n === 3 ? slots([[92, 34], [124, 34], [108, 72]], 26) : two(30, 106, 56, 18, 20);
  if (chief) return n === 1 ? slots([[75, 67]], 44) : n === 3 ? slots([[45, 67], [75, 67], [105, 67]], 26) : two(28, 75, 67, 22, 0);
  if (bordure) return n === 1 ? slots([[75, 50]], 54) : n === 3 ? slots([[52, 34], [98, 34], [75, 70]], 28) : two(36, 75, 50, 28, 20);
  if (a.field.division === 'per-chevron') return slots([[22, 50]], 34);
  if (recipe === 'tricolour') return slots([[75, 50]], 40);
  if (recipe === 'bicolour') return slots([[33, 25]], 34);
  if (n === 1) return slots([[75, 50]], 66);
  if (n === 3) return slots([[45, 30], [105, 30], [75, 72]], 34);
  return two(42, 75, 50, 28, 23);
}

export interface FlagSvgOptions {
  width: number;
  height?: number;
  idPrefix?: string;
}

export function flagSvg(a: Arms, opts: FlagSvgOptions): string {
  const p = sanitizeId(opts.idPrefix ?? armsIdPrefix(a, 1));
  const ctx: Ctx = { p, arms: a, defs: [], erm: new Map(), n: 0 };
  ctx.defs.push(`<clipPath id="${p}-clip"><rect width="${FW}" height="${FH}"/></clipPath>`);
  const [t0, t1] = a.field.tinctures;
  const c = a.charge;
  const plainCharged = a.field.division === 'plain' && !a.ordinary && !!c;
  const pick = hash32(...JSON.stringify(a).split('').map((ch) => ch.charCodeAt(0))) % 10;
  const recipe: 'banner' | 'tricolour' | 'bicolour' = !plainCharged ? 'banner' : pick < 5 ? 'banner' : pick < 8 ? 'tricolour' : 'bicolour';
  let body = `<rect x="-1" y="-1" width="${FW + 2}" height="${FH + 2}" fill="${paint(ctx, t0)}"/>`;
  if (a.field.division !== 'plain' && t1) {
    const rb = flagRegionB(a.field.division);
    ctx.regionB = `${p}-rb`;
    ctx.defs.push(`<clipPath id="${ctx.regionB}"><path d="${rb}"/></clipPath>`);
    body += pathEl(rb, paint(ctx, t1));
  }
  let chargeTincture = c?.tincture;
  if (c && recipe === 'tricolour') {
    body += pathEl(rect(50, -1, 100, 101), paint(ctx, c.tincture));
    chargeTincture = t0;
  } else if (c && recipe === 'bicolour') {
    body += pathEl(rect(-1, 50, 151, 101), paint(ctx, c.tincture));
  }
  const ink = ` stroke="rgba(30,20,10,0.35)" stroke-width="0.5"`;
  if (a.ordinary) {
    const d = flagOrdinary(a.ordinary.kind);
    const rule = a.ordinary.kind === 'bordure' ? ' fill-rule="evenodd"' : '';
    body += painted(ctx, a.ordinary.tincture, (tt) => pathEl(d, paint(ctx, tt), rule + ink));
  }
  if (c && chargeTincture) {
    const list = flagSlots(a, recipe);
    const kind = c.kind;
    body += painted(ctx, chargeTincture, (tt) =>
      list.map((s) => (s.crossed ? chargeMarkup(ctx, kind, tt, s, -38, false) + chargeMarkup(ctx, kind, tt, s, 38, false) : chargeMarkup(ctx, kind, tt, s, 0, false))).join(''),
    );
  }
  if (a.mark) {
    const d = markOnOrdinary(a) ? flagOrdinary('label') : flagOrdinary(a.mark.kind);
    const rule = a.mark.kind === 'bordure' ? ' fill-rule="evenodd"' : '';
    body += painted(ctx, a.mark.tincture, (tt) => pathEl(d, paint(ctx, tt), rule + ink));
  }
  ctx.defs.push(
    `<linearGradient id="${p}-cloth" x1="0" y1="0" x2="1" y2="0.18">` +
      `<stop offset="0" stop-color="#000" stop-opacity="0.16"/>` +
      `<stop offset="0.16" stop-color="#fff" stop-opacity="0.12"/>` +
      `<stop offset="0.38" stop-color="#000" stop-opacity="0.08"/>` +
      `<stop offset="0.62" stop-color="#fff" stop-opacity="0.1"/>` +
      `<stop offset="0.84" stop-color="#000" stop-opacity="0.1"/>` +
      `<stop offset="1" stop-color="#fff" stop-opacity="0.04"/>` +
      `</linearGradient>`,
  );
  const w = opts.width;
  const h = opts.height ?? (opts.width * 2) / 3;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${FW} ${FH}" width="${f(w)}" height="${f(h)}" preserveAspectRatio="none">` +
    `<defs>${ctx.defs.join('')}</defs>` +
    `<g clip-path="url(#${p}-clip)">${body}<rect width="${FW}" height="${FH}" fill="url(#${p}-cloth)"/></g>` +
    `<rect x="0.4" y="0.4" width="${FW - 0.8}" height="${FH - 0.8}" fill="none" stroke="${INK}" stroke-opacity="0.55" stroke-width="0.8"/></svg>`
  );
}
