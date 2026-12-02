/** Plan 12 S7 (F8): the charge drawings, each in a 100 x 100 box, beasts facing dexter (the
 * viewer's left) as heraldry draws them.
 *
 * A charge is a list of PARTS drawn in order:
 * - `body`   filled with the tincture and outlined in dark ink;
 * - `line`   a stroke in the tincture with an ink outline (tails, antlers, oars, masts) - put it
 *            BEFORE the body it grows out of, so the body hides the join;
 * - `dark`   filled with a deep shade of the tincture (doors, windows, eyes, jewels);
 * - `detail` thin interior ink lines (mane, feathers, masonry), drawn last over everything.
 * `renderCharge` (render.ts) fits each drawing to its box from the coordinates, so drawings need
 * not be centred by hand. */
import type { ChargeKind } from './types';

export interface ChargePart {
  kind: 'body' | 'line' | 'dark' | 'detail';
  d: string;
  /** Stroke width for `line` parts (charge units). */
  w?: number;
  evenodd?: boolean;
}

export interface ChargeArt {
  parts: ChargePart[];
  /** Explicit bounds [x0, y0, x1, y1] when the path uses arcs (auto-fit reads coordinate pairs). */
  box?: [number, number, number, number];
}

const body = (d: string, evenodd = false): ChargePart => ({ kind: 'body', d, evenodd });
const line = (d: string, w: number): ChargePart => ({ kind: 'line', d, w });
const dark = (d: string): ChargePart => ({ kind: 'dark', d });
const detail = (d: string): ChargePart => ({ kind: 'detail', d });

const f = (n: number): string => (Math.round(n * 100) / 100).toString();

function circle(cx: number, cy: number, r: number): string {
  return `M${f(cx - r)} ${f(cy)}A${f(r)} ${f(r)} 0 1 0 ${f(cx + r)} ${f(cy)}A${f(r)} ${f(r)} 0 1 0 ${f(cx - r)} ${f(cy)}Z`;
}

function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const a = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

/** A star of `n` points (angle 0 = up). */
function star(cx: number, cy: number, ro: number, ri: number, n: number): string {
  const pts: string[] = [];
  for (let i = 0; i < n * 2; i++) {
    const [x, y] = polar(cx, cy, i % 2 ? ri : ro, (i * 180) / n);
    pts.push(`${f(x)} ${f(y)}`);
  }
  return `M${pts.join('L')}Z`;
}

/** Rotate a flat list of points about (cx, cy). */
function rot(pts: number[], cx: number, cy: number, deg: number): number[] {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const out: number[] = [];
  for (let i = 0; i < pts.length; i += 2) {
    const dx = pts[i] - cx;
    const dy = pts[i + 1] - cy;
    out.push(cx + dx * c - dy * s, cy + dx * s + dy * c);
  }
  return out;
}

// ------------------------------------------------------------------------------ geometric

function mulletArt(): ChargeArt {
  const d = star(50, 53, 50, 20, 5);
  const ridges: string[] = [];
  for (let i = 0; i < 10; i++) {
    const [x, y] = polar(50, 53, i % 2 ? 20 : 50, i * 36);
    ridges.push(`M50 53L${f(x)} ${f(y)}`);
  }
  return { parts: [body(d), detail(ridges.join(''))] };
}

function crossPatteeArt(): ChargeArt {
  // one arm (pointing up), rotated four times about the centre; the ends are gently concave
  const arm = [42, 43, 40, 30, 31, 16, 27, 6, 50, 11, 73, 6, 69, 16, 60, 30, 58, 43];
  let d = '';
  for (let k = 0; k < 4; k++) {
    const p = rot(arm, 50, 50, k * 90);
    d += `${k === 0 ? 'M' : 'L'}${f(p[0])} ${f(p[1])}C${f(p[2])} ${f(p[3])} ${f(p[4])} ${f(p[5])} ${f(p[6])} ${f(p[7])}Q${f(p[8])} ${f(p[9])} ${f(p[10])} ${f(p[11])}C${f(p[12])} ${f(p[13])} ${f(p[14])} ${f(p[15])} ${f(p[16])} ${f(p[17])}`;
  }
  return { parts: [body(d + 'Z')] };
}

function sunArt(): ChargeArt {
  // sixteen rays, straight and wavy by turns, round a face
  let rays = '';
  for (let i = 0; i < 16; i++) {
    const deg = i * 22.5;
    if (i % 2 === 0) {
      const [x1, y1] = polar(50, 50, 25, deg - 8);
      const [x2, y2] = polar(50, 50, 49, deg);
      const [x3, y3] = polar(50, 50, 25, deg + 8);
      rays += `M${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}L${f(x3)} ${f(y3)}Z`;
    } else {
      const [x1, y1] = polar(50, 50, 25, deg - 6);
      const [c1x, c1y] = polar(50, 50, 33, deg + 7);
      const [c2x, c2y] = polar(50, 50, 39, deg - 9);
      const [tx, ty] = polar(50, 50, 46, deg + 2);
      const [c3x, c3y] = polar(50, 50, 38, deg - 3);
      const [c4x, c4y] = polar(50, 50, 32, deg + 12);
      const [x3, y3] = polar(50, 50, 25, deg + 6);
      rays += `M${f(x1)} ${f(y1)}C${f(c1x)} ${f(c1y)} ${f(c2x)} ${f(c2y)} ${f(tx)} ${f(ty)}C${f(c3x)} ${f(c3y)} ${f(c4x)} ${f(c4y)} ${f(x3)} ${f(y3)}Z`;
    }
  }
  const face =
    'M41 45C43 43.5 45 43.5 47 45M53 45C55 43.5 57 43.5 59 45' + // brows / eyes
    'M50 46C49.5 50 49 52 50.5 54' + // nose
    'M44 58C47 61 53 61 56 58'; // mouth
  return { parts: [body(rays), body(circle(50, 50, 26)), detail(face + 'M42.5 47.5h3M54.5 47.5h3')], box: [1, 1, 99, 99] };
}

function crescentArt(): ChargeArt {
  return { parts: [body('M17 32A40 40 0 1 0 83 32A34 34 0 1 1 17 32Z'), detail('M24 62C32 76 50 82 66 76')], box: [10, 26, 90, 98] };
}

function roundelArt(): ChargeArt {
  return { parts: [body(circle(50, 50, 46))], box: [4, 4, 96, 96] };
}

function lozengeArt(): ChargeArt {
  return { parts: [body('M50 3L84 50L50 97L16 50Z')] };
}

function wheelArt(): ChargeArt {
  let spokes = '';
  for (let i = 0; i < 8; i++) {
    const p = rot([47.5, 50, 52.5, 50, 52.5, 10, 47.5, 10], 50, 50, i * 45);
    spokes += `M${f(p[0])} ${f(p[1])}L${f(p[2])} ${f(p[3])}L${f(p[4])} ${f(p[5])}L${f(p[6])} ${f(p[7])}Z`;
  }
  const rim = `${circle(50, 50, 46)}${circle(50, 50, 37)}`;
  return {
    parts: [body(spokes), body(rim, true), body(circle(50, 50, 11)), detail(`${circle(50, 50, 5)}${circle(50, 50, 41.5)}`)],
    box: [4, 4, 96, 96],
  };
}

// ------------------------------------------------------------------------------ objects

const FLEUR: ChargeArt = {
  parts: [
    body('M42 68C40 76 34 82 25 83C29 89 38 89 44 83C46 87 48 91 50 95C52 91 54 87 56 83C62 89 71 89 75 83C66 82 60 76 58 68Z'),
    body('M56 59C57 46 65 33 77 31C88 29 96 37 95 47C94 56 87 61 80 59C86 55 88 47 83 42C76 37 67 47 64 60Z'),
    body('M44 59C43 46 35 33 23 31C12 29 4 37 5 47C6 56 13 61 20 59C14 55 12 47 17 42C24 37 33 47 36 60Z'),
    body('M50 3C59 13 65 27 63 40C62 48 58 54 57 60L43 60C42 54 38 48 37 40C35 27 41 13 50 3Z'),
    body('M31 58H69C71 58 72 59.5 72 61.5V66.5C72 68.5 71 70 69 70H31C29 70 28 68.5 28 66.5V61.5C28 59.5 29 58 31 58Z'),
    detail('M50 10C48 24 48 40 50 56M78 38C73 39 70 44 69 51M22 38C27 39 30 44 31 51M33 64H67'),
  ],
};

const TOWER: ChargeArt = {
  parts: [
    body('M28 94L31 42L24 40V21H32V29H38V21H46V29H54V21H62V29H68V21H76V40L69 42L72 94Z'),
    dark('M42 94V78C42 71 58 71 58 78V94Z'),
    dark('M47.5 50H52.5V62H47.5Z'),
    detail('M24 40H76M31 52H47M53 52H69M30.6 64H69.4M30.3 76H41M59 76H69.7M30 87H41M59 87H70M40 40V52M60 40V52M36 52V64M64 52V64M44 64V71M56 64V71M36 76V87M64 76V87'),
  ],
};

const KEY: ChargeArt = {
  parts: [
    body('M46 33H54V70H71V77H64V81H71V90H54V95H46Z'),
    body(`${circle(50, 21, 16)}${circle(50, 21, 7.5)}`, true),
    detail('M46 40H54M46 44H54M54 77H60M54 86H60'),
  ],
  box: [34, 5, 71, 95],
};

const CROWN: ChargeArt = {
  parts: [
    body('M19 78L16 42L31 58L35 31L44 54L50 22L56 54L65 31L69 58L84 42L81 78Z'),
    body(circle(16, 40, 4.5)),
    body(circle(35, 29, 4.5)),
    body(circle(50, 19, 5)),
    body(circle(65, 29, 4.5)),
    body(circle(84, 40, 4.5)),
    body('M17 72H83C85 72 86 73.5 86 75.5V84.5C86 86.5 85 88 83 88H17C15 88 14 86.5 14 84.5V75.5C14 73.5 15 72 17 72Z'),
    dark('M50 76L54 80L50 84L46 80Z'),
    dark(circle(31, 80, 3)),
    dark(circle(69, 80, 3)),
    detail('M19 66C38 63 62 63 81 66'),
  ],
  box: [11, 14, 89, 88],
};

const SWORD: ChargeArt = {
  parts: [
    body('M50 3L55.5 14V64H44.5V14Z'),
    body('M47 66H53V85H47Z'),
    body('M24 61C34 65 66 65 76 61L78 66C66 70 34 70 22 66Z'),
    body(circle(50, 90, 5.5)),
    detail('M50 12V61M47 70H53M47 74H53M47 78H53M47 82H53'),
  ],
  box: [22, 3, 78, 96],
};

const HAMMER: ChargeArt = {
  parts: [
    body('M46 30H54L55.5 91C55.5 95 44.5 95 44.5 91Z'),
    body('M20 11H30V14H58L80 18V27L58 31H30V34H20Z'),
    detail('M50 38C49.5 55 50.5 70 50 88M30 14V31M58 14V31'),
  ],
};

const ANCHOR: ChargeArt = {
  parts: [
    body('M47 14H53V86H47Z'),
    body('M50 90C35 90 21 82 15 67L8 71L12 55L26 59L20 63C26 74 37 81 50 81C63 81 74 74 80 63L74 59L88 55L92 71L85 67C79 82 65 90 50 90Z'),
    body('M28 21H72C74 21 75 22.5 75 24V25C75 26.5 74 28 72 28H28C26 28 25 26.5 25 25V24C25 22.5 26 21 28 21Z'),
    body(`${circle(50, 9, 7)}${circle(50, 9, 3.5)}`, true),
  ],
  box: [8, 2, 92, 90],
};

const SHIP: ChargeArt = {
  parts: [
    line('M27 72L17 92M39 74L31 94M51 74L45 94M63 74L59 94M75 72L73 92', 2.4),
    line('M50 62V9', 3),
    body('M50 4L70 8L61 10L70 13L50 14Z'),
    body('M25 17C38 15 62 15 75 17C78 29 78 41 73 53C61 51 39 51 27 53C22 41 22 29 25 17Z'),
    line('M22 17H78', 2.6),
    body('M5 46C8 51 10 56 14 60H86C90 56 92 51 95 46C97 56 93 68 82 76H18C7 68 3 56 5 46Z'),
    detail('M38 18C36.5 30 36.5 41 38 51M62 18C63.5 30 63.5 41 62 51M24.5 35H75.5M10 66H90M15 71H85'),
    dark(`${circle(24, 64, 1.8)}${circle(34, 64, 1.8)}${circle(44, 64, 1.8)}${circle(56, 64, 1.8)}${circle(66, 64, 1.8)}${circle(76, 64, 1.8)}`),
  ],
  box: [3, 4, 97, 95],
};

function treeArt(): ChargeArt {
  // a lobed crown: arcs bulging outward round an ellipse
  const n = 12;
  const cx = 50;
  const cy = 36;
  const rx = 40;
  const ry = 31;
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const a = ((i / n) * 360 - 90 + 15) * (Math.PI / 180);
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 1; i <= n; i++) {
    const [x, y] = pts[i % n];
    const [px, py] = pts[i - 1];
    const r = Math.hypot(x - px, y - py) * 0.62;
    d += `A${f(r)} ${f(r)} 0 0 1 ${f(x)} ${f(y)}`;
  }
  const inner: string[] = [];
  const leaf = (x: number, y: number) => inner.push(`M${f(x - 5)} ${f(y)}A6 6 0 0 1 ${f(x + 5)} ${f(y)}`);
  leaf(36, 24);
  leaf(56, 20);
  leaf(68, 34);
  leaf(30, 40);
  leaf(48, 36);
  leaf(60, 48);
  leaf(40, 50);
  return {
    parts: [
      body('M45 56C46 66 46 76 44 83C38 87 29 90 19 92L24 95C33 93 41 91 46 88L47.5 96H52.5L54 88C59 91 67 93 76 95L81 92C71 90 62 87 56 83C54 76 54 66 55 56Z'),
      body(d + 'Z'),
      detail(inner.join('') + 'M50 66C49.5 72 49.5 78 50 84M47 60C47.5 64 47.5 68 47 72'),
    ],
    box: [6, 2, 94, 96],
  };
}

function garbArt(): ChargeArt {
  const ears: ChargePart[] = [];
  const stalks: string[] = [];
  const grains: string[] = [];
  const angles = [-44, -29, -14, 0, 14, 29, 44];
  for (const deg of angles) {
    const len = deg === 0 ? 30 : 27 - Math.abs(deg) / 10;
    const [bx, by] = polar(50, 62, 22, deg);
    const [tx, ty] = polar(50, 62, 22 + len, deg);
    stalks.push(`M50 62L${f(bx)} ${f(by)}`);
    // an ear: a pointed oval from base to tip
    const [l1x, l1y] = polar(bx, by, 5.5, deg - 90);
    const [r1x, r1y] = polar(bx, by, 5.5, deg + 90);
    const [mx, my] = polar(50, 62, 22 + len * 0.45, deg);
    const [l2x, l2y] = polar(mx, my, 6, deg - 90);
    const [r2x, r2y] = polar(mx, my, 6, deg + 90);
    ears.push(body(`M${f(bx)} ${f(by)}C${f(l1x)} ${f(l1y)} ${f(l2x)} ${f(l2y)} ${f(tx)} ${f(ty)}C${f(r2x)} ${f(r2y)} ${f(r1x)} ${f(r1y)} ${f(bx)} ${f(by)}Z`));
    for (let k = 1; k <= 3; k++) {
      const [gx, gy] = polar(50, 62, 22 + (len * k) / 4.2, deg);
      const [ax, ay] = polar(gx, gy, 4, deg - 135);
      const [cx2, cy2] = polar(gx, gy, 4, deg + 135);
      grains.push(`M${f(ax)} ${f(ay)}L${f(gx)} ${f(gy)}L${f(cx2)} ${f(cy2)}`);
    }
  }
  return {
    parts: [
      line(stalks.join(''), 2),
      ...ears,
      body('M43 66L57 66L68 95H32Z'),
      body('M38 58H62C63.5 58 64 59 64 60.5V66.5C64 68 63.5 69 62 69H38C36.5 69 36 68 36 66.5V60.5C36 59 36.5 58 38 58Z'),
      detail(grains.join('') + 'M45 70L38 94M48.5 70L46 94M51.5 70L54 94M55 70L62 94'),
    ],
  };
}

function grapesArt(): ChargeArt {
  // 3-4-3-2-1, drawn top row first so each lower grape overlaps the ones above it
  const rows: Array<[number, number[]]> = [
    [30, [36, 50, 64]],
    [42, [29, 43, 57, 71]],
    [54, [36, 50, 64]],
    [66, [43, 57]],
    [78, [50]],
  ];
  const grapes: ChargePart[] = [];
  const shine: string[] = [];
  for (const [y, xs] of rows)
    for (const x of xs) {
      grapes.push(body(circle(x, y, 8)));
      shine.push(`M${f(x - 4.5)} ${f(y - 1.5)}A5 5 0 0 1 ${f(x - 0.5)} ${f(y - 5)}`);
    }
  return {
    parts: [line('M50 24C50 16 53 10 60 5', 3), body('M52 18C55 8 66 2 78 5C75 9 80 13 77 18C80 21 76 25 71 24C64 26 57 23 52 18Z'), ...grapes, detail(shine.join('') + 'M54 16C62 13 69 11 76 10')],
    box: [21, 2, 79, 86],
  };
}

const BELL: ChargeArt = {
  parts: [
    body(`${circle(50, 10, 6.5)}${circle(50, 10, 3)}`, true),
    body(circle(50, 87, 6)),
    body('M29 36C29 23 39 16 50 16C61 16 71 23 71 36C71 52 73 64 81 73C86 78 85 82 79 82H21C15 82 14 78 19 73C27 64 29 52 29 36Z'),
    detail('M27 66C41 69 59 69 73 66M29.5 40C42 43 58 43 70.5 40M29 46C42 49 58 49 71 46M40 24C36 30 35 40 35 52'),
  ],
  box: [15, 3, 85, 93],
};

const AXE: ChargeArt = {
  parts: [
    body('M52 10H59L57 92C57 96 50 96 50 92Z'),
    body('M60 15L40 18C32 15 24 11 17 7C11 21 11 38 18 51C24 45 32 41 40 39L60 35L70 25Z'),
    detail('M54.5 40C54 56 54.5 72 54 88M40 18C38 25 38 32 40 39M22 14C18 24 18 36 22 44'),
  ],
};

// ------------------------------------------------------------------------------ beasts

const LION_BODY =
  'M14 21C15 16 19 12 25 11L27 5L31 9C34 6 39 5 42 8L47 5L46 11C50 11 53 14 54 17L59 16L56 21C58 24 59 27 58 31L63 32L58 36' +
  'C59 40 58 43 56 45L60 49L55 50C57 55 60 59 63 62C70 63 77 68 78 76C79 82 76 86 73 88C74 91 77 92 79 93L79 96' +
  'L62 96L59 94L57 95L56 92L59 91C62 89 64 87 65 85C64 82 62 80 59 79' +
  'C55 81 49 82 44 83L40 86L38 83L35 84L35 81L32 80L34 77L38 77C43 74 48 71 50 67C47 63 44 59 42 55' +
  'C37 56 31 55 25 53L20 55L19 52L15 52L16 49L13 47L17 45L21 46C27 43 33 43 37 42C36 40 35 39 34 38' +
  'C29 38 24 38 20 38L16 40L15 37L11 37L12 34L9 32L13 30L16 31C21 30 26 30 29 29C28 28 26 27 24 27' +
  'L16 28L21 25L13 23Z';

const LION_TAIL = line('M76 70C86 70 90 62 88 52C86 42 88 32 94 26', 3.4);
const LION_TUFT = body('M91 29C90 23 93 18 98 16C96 20 99 21 102 19C101 24 102 26 103 27C100 30 95 32 91 29Z');

const LION: ChargeArt = {
  parts: [
    LION_TAIL,
    LION_TUFT,
    body(LION_BODY),
    dark('M20 16C21.3 14.8 23.2 14.8 24.4 16C23.2 17 21.3 17 20 16Z'),
    detail('M33 11C36 16 37 22 35 28M40 11C44 17 45 23 43 31M47 18C50 24 50 31 48 38M51 31C53 36 53 41 51 46M42 46C46 50 47 54 46 58M65 66C71 70 73 76 71 82M15.5 22.5C18 21.5 20 21.5 22 22.5'),
  ],
};

const EAGLE: ChargeArt = {
  parts: [
    body(
      'M55 30C58 28 62 26 66 22C72 16 80 10 92 6L90 14L96 15L90 22L96 25L88 30L94 34L85 38L90 44L80 45L83 52L74 50' +
        'C68 54 62 56 59 60C60 64 60 68 58 71L64 76L70 76L68 79L72 82L66 82L67 86L62 81L58 78' +
        'L60 86L58 94L54 90L52 96L50 91L48 96L46 90L42 94L40 86L42 78L38 81L33 86L34 82L28 82L32 79L30 76L36 76L42 71' +
        'C40 68 40 64 41 60C38 56 32 54 26 50L17 52L20 45L10 44L15 38L6 34L12 30L4 25L10 22L4 15L10 14L8 6' +
        'C20 10 28 16 34 22C38 26 42 28 45 30Z',
    ),
    body('M54 34C55 28 56 22 54 17C52 12 46 10 42 13C39 15 36 16 34 18C33 20 34 23 36 24C37 22 38 21 40 21C41 23 43 24 44 25C44 28 45 31 46 34Z'),
    dark(circle(45, 16.5, 1.4)),
    detail(
      'M66 25L86 15M68 31L88 27M68 37L84 37M66 43L78 46M34 25L14 15M32 31L12 27M32 37L16 37M34 43L22 46' +
        'M47 42L50 46L53 42M46 50L50 54L54 50M47 58L50 62L53 58M46 84L50 88L54 84',
    ),
  ],
};

const STAG: ChargeArt = {
  parts: [
    line('M24 22C24 14 28 8 34 3M25.5 15L19 11M27 10.5L22 4M30.5 7L33 1M21 23C17 16 15 11 11 6M17.5 15L11 15M15 11L9 6', 3),
    body(
      'M10 34C11 31 14 28 18 26L26 17L27 25C30 28 33 34 36 40C46 44 62 44 76 43C80 42 84 42 86 44L89 41L88 47' +
        'C88 52 86 58 84 62C83 68 84 74 85 80L86 94L82 94L81 84C80 78 78 72 77 68' +
        'C76 72 75 78 75 82L74 94L70 94L71 82C71 74 70 68 68 64C58 66 46 66 38 64' +
        'C37 70 37 78 36 84L36 94L32 94L32 84C32 76 31 70 30 66C30 72 28 78 26 84L24 94L20 94L22 84C24 76 24 68 24 60' +
        'C22 54 20 46 19 40C16 39 12 38 10 37Z',
    ),
    dark(circle(17, 30.5, 1.3)),
    detail('M30 46C33 52 33 58 31 63M72 46C76 52 76 58 73 64M11 35.5L15 35.8'),
  ],
};

const BOAR: ChargeArt = {
  parts: [
    body(
      'M6 50C12 46 18 42 24 38L27 30L31 37C36 34 40 30 44 30L47 25L50 30L54 25L57 30L61 26L64 31L68 27L70 32L74 29L76 34' +
        'C82 36 88 40 90 46C92 44 95 44 95 47C94 49 92 48 91 50C92 56 90 62 86 66L86 78L88 82L82 82L81 70' +
        'C78 72 76 72 74 70L74 80L76 84L70 84L69 70C60 72 48 72 40 70L40 80L42 84L36 84L34 70' +
        'C32 72 30 72 28 70L27 76C25 78 22 79 19 80L17 76L21 74C22 72 22 69 22 66C18 64 14 62 10 60L6 57Z',
    ),
    body('M13 57C16 53 19 52 22 53C19 55 17 57 15 60Z'),
    dark(circle(22, 43, 1.4)),
    detail('M6.5 50.5V56.5M30 46C34 52 34 60 31 66M78 46C82 52 82 58 80 64M44 36C52 38 62 38 72 37'),
  ],
};

const BEAR: ChargeArt = {
  parts: [
    body(
      'M6 58C6 55 8 53 11 52C14 51 17 49 20 46C21 42 24 40 27 40C26 36 30 34 32 37C35 36 38 34 42 32C52 26 66 27 76 32' +
        'C84 36 90 42 92 50L95 50L93 54C93 60 91 64 89 67L90 82C90 86 88 88 84 88L76 88L75 84L78 82L77 72' +
        'C75 73 73 73 71 72L71 82C71 86 69 88 65 88L58 88L57 84L60 82L60 72C52 74 44 74 38 72' +
        'L38 82C38 86 36 88 32 88L26 88L25 84L28 82L28 71C26 72 24 71 23 70C21 74 18 77 14 78L10 78L9 75L12 73' +
        'C15 71 17 68 18 64C16 62 13 61 11 61C9 61 7 60 6 58Z',
    ),
    dark(circle(17.5, 48.5, 1.4)),
    dark('M5.6 56.5C6 55 7.6 54.6 8.6 55.6C8 57 6.6 57.4 5.6 56.5Z'),
    detail(
      'M30 46C34 52 35 60 33 68M80 42C85 48 86 58 84 66M28 39.5C29 38.5 30.5 38.5 31 39.5' +
        'M28.5 88V85.5M31.5 88V85.5M60.5 88V85.5M63.5 88V85.5M79.5 88V85.5M82.5 88V85.5M11 78V76M48 31L50 34M56 29L57 32M64 29L64 32',
    ),
  ],
};

const WOLF: ChargeArt = {
  parts: [
    body(
      'M4 44C4 42 6 41 9 40C13 39 17 37 20 35C22 34 24 32 26 30L27 20L31 28L33 22L34 30C38 34 42 38 48 40C58 42 70 42 78 40C80 40 82 41 83 43' +
        'C88 46 94 54 95 64C96 70 92 74 90 72C92 66 88 56 82 52C82 58 80 62 78 66L83 80L85 92L79 92L77 82L72 70' +
        'C70 70 68 70 66 68L71 80L71 92L65 92L63 80L60 68C50 68 40 68 34 66L35 80L35 92L29 92L29 80L28 66' +
        'C26 70 22 74 18 76L15 74L17 72L20 70C22 66 22 60 23 55C21 52 18 49 15 48C11 47 7 46 4 44Z',
    ),
    dark(circle(19, 37.5, 1.3)),
    detail('M5 43.6L13 44.2M28 44C31 50 31 58 29 64M74 44C78 50 78 56 76 62M86 56C89 60 90 64 90 68M14 50L18 54L16 50L20 53'),
  ],
};

const HORSE: ChargeArt = {
  parts: [
    body(
      'M5 33C6 29 9 24 13 20C15 18 17 15 19 12L20 4L24 10C30 11 36 18 41 27C44 33 47 38 52 40C60 42 72 41 82 40C86 40 89 42 90 46' +
        'C95 52 97 64 95 76C94 84 91 90 88 93C89 84 89 74 86 64C86 68 85 70 84 72C84 76 85 80 86 84L87 92L88 96L82 96L82 92L80 84' +
        'C79 80 77 76 75 74L72 84L73 92L74 96L68 96L68 92L67 84C66 78 66 74 66 70C58 72 48 72 40 70' +
        'L38 84L38 92L39 96L33 96L33 92L32 84L31 70C29 72 27 74 25 76L20 82L18 88L13 88L14 84L18 76C20 72 22 68 24 64' +
        'C22 58 22 52 24 48C22 44 21 41 20 38C19 36 17 35 14 36C11 38 8 39 6 38C5 37 4 35 5 33Z',
    ),
    dark(circle(15, 19, 1.3)),
    dark(circle(7.5, 34.5, 0.9)),
    detail('M24 11C29 15 34 21 38 28M27 14C31 19 34 25 37 32M30 17C33 22 36 28 38 34M8 38C11 37 14 36 17 37M91 56C93 66 92 78 89 88M88 60C90 70 90 80 88 88M30 46C33 52 33 60 31 66M78 44C82 50 82 58 80 66M33 92H38M68 92H73M82 92H87'),
  ],
};

const GRIFFIN: ChargeArt = {
  parts: [
    body('M46 40C50 28 58 16 72 6L74 12L80 8L80 16L87 13L85 21L92 20L88 27L94 29L86 33C76 34 64 38 56 46Z'),
    LION_TAIL,
    LION_TUFT,
    body(
      'M6 31C5 25 10 18 18 15C21 13 24 12 26 12L27 5L31 10C34 8 39 8 43 11L45 16L50 16L48 21L53 23L49 27L54 30L50 33L55 36L51 39' +
        'C53 46 54 54 57 62C64 62 72 66 74 74C75 80 72 84 70 87C70 90 72 92 74 93' +
        'L74 96L59 96L56 94L54 95L53 92L56 91C58 89 61 88 62 86C62 82 60 79 58 77' +
        'C54 79 48 81 43 82L39 84L37 82L34 83L34 80L31 79L33 76L37 76C41 74 46 71 49 67C47 62 46 58 46 55' +
        'C40 55 33 53 25 51L20 52L19 49L15 49L16 46L13 44L17 43L20 44C26 42 33 42 38 41C37 39 36 38 35 37' +
        'C30 37 25 37 21 37L17 38L16 35L12 35L13 32L10 30L14 29L17 30C22 30 26 30 29 29C25 28 21 27 17 27C14 27 12 28 10 30C9 31 7 32 6 31Z',
    ),
    dark(circle(25, 17, 1.5)),
    detail('M52 36L74 14M55 40L82 20M58 44L86 28M40 44C43 48 44 52 43 55M60 66C66 70 68 76 66 82M10 25C14 24 18 24 22 25M32 16C36 20 38 26 37 31M40 18C43 23 44 28 42 34'),
  ],
};

const DRAGON: ChargeArt = {
  parts: [
    body('M44 44C40 32 42 18 52 4C56 12 62 14 68 12C66 18 68 22 76 22C72 26 72 32 78 36C70 38 60 42 52 46Z'),
    line('M80 58C92 62 98 54 96 44C94 36 86 34 84 40', 3.6),
    body('M83 46C80 42 80 38 84 35C86 38 89 40 88 43Z'),
    body(
      'M6 26C10 22 15 20 20 20L22 14L25 19L30 13L30 21C33 24 34 28 34 32C35 38 38 42 44 44' +
        'L47 40L49 45L54 42L56 47L61 44L63 48L68 46L70 50C76 50 80 52 82 56C83 61 81 65 78 67' +
        'L82 74L88 78L86 80L89 83L83 82L82 84L77 79L72 71C70 71 68 71 66 70L68 78L72 82L70 83L71 86L66 84L62 81L60 71' +
        'C52 72 44 72 38 70L38 78L42 82L40 83L41 86L36 84L32 81L31 69C28 68 24 68 20 68L15 70L14 67L11 66L13 63L17 63' +
        'C21 61 24 58 26 55C26 50 24 44 22 38C20 34 16 32 12 32L8 32L16 28L5 27Z',
    ),
    dark(circle(21, 24, 1.3)),
    detail('M48 41L52 7M50 42L66 14M52 43L74 24M54 44L76 35M38 62C44 65 50 66 56 66M28 44C30 50 30 56 28 60M74 54C77 58 77 62 75 66M26 30C28 34 30 38 34 41'),
  ],
};

const FISH: ChargeArt = {
  parts: [
    body('M50 66L58 75L62 65Z'),
    body(
      'M6 50C14 38 30 32 46 32L50 24L54 30L58 23L62 31L66 25L69 34C74 38 78 42 82 46L96 32C93 40 92 46 91 50C92 54 93 60 96 68L82 54' +
        'C76 60 70 64 62 66C46 70 24 68 12 58C9 56 7 53 6 50Z',
    ),
    dark(circle(16, 46, 2.2)),
    detail('M22 40C26 46 26 54 21 60M27 50C44 51 62 51 80 50M32 56L42 62L38 54M34 42A5 5 0 0 1 42 42M44 42A5 5 0 0 1 52 42M54 42A5 5 0 0 1 62 42M39 47A5 5 0 0 1 47 47M49 47A5 5 0 0 1 57 47M59 47A5 5 0 0 1 67 47M86 46L91 42M86 54L91 58'),
  ],
};

export const CHARGE_ART: Record<ChargeKind, ChargeArt> = {
  lion: LION,
  eagle: EAGLE,
  stag: STAG,
  boar: BOAR,
  bear: BEAR,
  wolf: WOLF,
  horse: HORSE,
  griffin: GRIFFIN,
  dragon: DRAGON,
  fish: FISH,
  mullet: mulletArt(),
  crescent: crescentArt(),
  sun: sunArt(),
  'fleur-de-lis': FLEUR,
  'cross-pattee': crossPatteeArt(),
  roundel: roundelArt(),
  lozenge: lozengeArt(),
  tower: TOWER,
  key: KEY,
  crown: CROWN,
  sword: SWORD,
  hammer: HAMMER,
  anchor: ANCHOR,
  ship: SHIP,
  tree: treeArt(),
  'wheat-sheaf': garbArt(),
  grapes: grapesArt(),
  wheel: wheelArt(),
  bell: BELL,
  axe: AXE,
};
