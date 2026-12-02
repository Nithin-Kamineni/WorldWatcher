/** A contact sheet of the heraldry, for LOOKING at it (Plan 12 S7, F8).
 *
 * Opt-in: `$env:HERALDRY_SHEET='C:\some\dir'; npx vitest run heraldry.sheet` writes `sheet.html`:
 * every charge on a plain field, every division, every ordinary, 40 random arms, 12 towns
 * differencing one kingdom, and their flags - each captioned with its blazon, on a light and a dark
 * band. Open it in a browser. */
import { describe, it } from 'vitest';
import { armsFor, armsSvg, blazon, flagSvg, motifsFor, type Arms, type ChargeKind, type Division, type Ordinary, type ShieldShape, type Tincture } from './index';
import { CHARGE_ART } from './charges';

const ENV: Record<string, string | undefined> = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const OUT = ENV.HERALDRY_SHEET;

type NodeMods = { mkdirSync(p: string, o: object): void; writeFileSync(p: string, b: string): void; join(...p: string[]): string };
async function nodeMods(): Promise<NodeMods> {
  const spec = (s: string) => s;
  const [fs, path] = await Promise.all([import(/* @vite-ignore */ spec('node:fs')), import(/* @vite-ignore */ spec('node:path'))]);
  return { mkdirSync: fs.mkdirSync, writeFileSync: fs.writeFileSync, join: path.join };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

let uid = 0;
interface Cell {
  arms: Arms;
  label?: string;
  flag?: boolean;
  shape?: ShieldShape;
}

function cellHtml(c: Cell, size: number): string {
  const id = `s${uid++}`;
  const art = c.flag ? flagSvg(c.arms, { width: size * 1.25, idPrefix: id }) : armsSvg(c.arms, { size, shape: c.shape, idPrefix: id });
  return `<figure style="width:${Math.max(150, Math.round(size * (c.flag ? 1.25 : 1)) + 24)}px">${art}<figcaption>${c.label ? `<b>${esc(c.label)}</b><br>` : ''}${esc(blazon(c.arms))}</figcaption></figure>`;
}

function section(title: string, cells: Cell[], size = 110): string {
  const band = (cls: string) => `<div class="band ${cls}">${cells.map((c) => cellHtml(c, size)).join('')}</div>`;
  return `<h2>${esc(title)}</h2>${band('light')}${band('dark')}`;
}

const PAIRS: Array<[Tincture, Tincture]> = [
  ['azure', 'or'],
  ['gules', 'argent'],
  ['or', 'sable'],
  ['argent', 'gules'],
  ['vert', 'or'],
  ['sable', 'argent'],
  ['purpure', 'or'],
  ['ermine', 'gules'],
  ['or', 'azure'],
  ['gules', 'or'],
];

describe.skipIf(!OUT)('heraldry contact sheet', () => {
  it('writes sheet.html', async () => {
    const { mkdirSync, writeFileSync, join } = await nodeMods();
    mkdirSync(OUT as string, { recursive: true });
    const kinds = Object.keys(CHARGE_ART) as ChargeKind[];
    const charges: Cell[] = kinds.map((kind, i) => {
      const [field, t] = PAIRS[i % PAIRS.length];
      return { arms: { field: { division: 'plain', tinctures: [field] }, charge: { kind, tincture: t, count: 1 } }, label: kind };
    });
    const bigCharges = section("Charges (large)", charges, 200);
    const divisions: Division[] = ['per-pale', 'per-fess', 'per-bend', 'per-bend-sinister', 'per-chevron', 'per-saltire', 'quarterly', 'paly', 'barry', 'bendy', 'chequy', 'gyronny'];
    const divCells: Cell[] = divisions.map((division, i) => {
      const [x, y] = i % 2 ? (['or', 'gules'] as const) : (['azure', 'argent'] as const);
      const a: Arms = { field: { division, tinctures: [x, y] } };
      if (i < 7) a.charge = { kind: (['lion', 'eagle', 'mullet', 'fleur-de-lis', 'mullet', 'cross-pattee', 'lion'] as ChargeKind[])[i], tincture: y, count: division === 'per-chevron' ? 3 : 1 };
      return { arms: a, label: division };
    });
    divCells.push({ arms: { field: { division: 'per-pale', tinctures: ['ermine', 'gules'] } }, label: 'per pale ermine' });
    const ordinaries: Ordinary[] = ['chief', 'fess', 'pale', 'bend', 'bend-sinister', 'chevron', 'cross', 'saltire', 'pile', 'bordure', 'canton', 'label'];
    const ordCells: Cell[] = ordinaries.map((kind, i) => {
      const [field, t] = PAIRS[i % PAIRS.length];
      return { arms: { field: { division: 'plain', tinctures: [field] }, ordinary: { kind, tincture: t } }, label: kind };
    });
    const ordCharged: Cell[] = [
      { arms: { field: { division: 'plain', tinctures: ['azure'] }, ordinary: { kind: 'fess', tincture: 'or' }, charge: { kind: 'mullet', tincture: 'argent', count: 3 } } },
      { arms: { field: { division: 'plain', tinctures: ['gules'] }, ordinary: { kind: 'chevron', tincture: 'argent' }, charge: { kind: 'boar', tincture: 'or', count: 3 } } },
      { arms: { field: { division: 'plain', tinctures: ['or'] }, ordinary: { kind: 'chief', tincture: 'azure' }, charge: { kind: 'lion', tincture: 'gules', count: 1 } } },
      { arms: { field: { division: 'plain', tinctures: ['argent'] }, ordinary: { kind: 'bend', tincture: 'sable' }, charge: { kind: 'mullet', tincture: 'or', count: 3 } } },
      { arms: { field: { division: 'plain', tinctures: ['vert'] }, ordinary: { kind: 'bordure', tincture: 'or' }, charge: { kind: 'stag', tincture: 'argent', count: 1 } } },
      { arms: { field: { division: 'plain', tinctures: ['sable'] }, ordinary: { kind: 'cross', tincture: 'or' }, charge: { kind: 'roundel', tincture: 'gules', count: 1 } } },
      { arms: { field: { division: 'plain', tinctures: ['azure'] }, ordinary: { kind: 'pale', tincture: 'argent' }, charge: { kind: 'key', tincture: 'or', count: 2 } } },
      { arms: { field: { division: 'plain', tinctures: ['gules'] }, charge: { kind: 'sword', tincture: 'argent', count: 2 } } },
      { arms: { field: { division: 'plain', tinctures: ['azure'] }, charge: { kind: 'fish', tincture: 'argent', count: 2 } } },
      { arms: { field: { division: 'per-pale', tinctures: ['or', 'azure'] }, ordinary: { kind: 'chevron', tincture: 'azure' } } },
      { arms: { field: { division: 'plain', tinctures: ['or'] }, charge: { kind: 'eagle', tincture: 'sable', count: 1 } }, shape: 'french' },
      { arms: { field: { division: 'plain', tinctures: ['azure'] }, charge: { kind: 'fleur-de-lis', tincture: 'or', count: 3 } }, shape: 'round' },
      { arms: { field: { division: 'plain', tinctures: ['gules'] }, charge: { kind: 'tower', tincture: 'argent', count: 1 } }, shape: 'lozenge' },
    ];
    const random: Cell[] = [];
    for (let s = 1; s <= 40; s++) random.push({ arms: armsFor({ seed: s * 7919 }), label: `seed ${s * 7919}` });
    const kingdom = armsFor({ seed: 4242, motifs: motifsFor({ tier: 'capital' }), prefer: ['azure'] });
    const places: Array<Parameters<typeof motifsFor>[0]> = [
      { reason: 'harbour', port: true, export: 'fish' },
      { reason: 'mine', export: 'iron' },
      { reason: 'farmland', export: 'grain' },
      { reason: 'holy' },
      { reason: 'pass' },
      { export: 'wine' },
      { export: 'timber' },
      { reason: 'ford' },
      { reason: 'crossroads' },
      { export: 'salt', port: true },
      { reason: 'lake' },
      { export: 'gold' },
    ];
    const towns: Cell[] = [{ arms: kingdom, label: 'the kingdom' }];
    places.forEach((pl, i) => towns.push({ arms: armsFor({ seed: 900 + i, parent: kingdom, motifs: motifsFor(pl), prefer: ['azure'] }), label: Object.values(pl).join(' / ') }));
    const kingdom2 = armsFor({ seed: 77, prefer: ['gules'] });
    const towns2: Cell[] = [{ arms: kingdom2, label: 'second kingdom' }];
    places.forEach((pl, i) => towns2.push({ arms: armsFor({ seed: 300 + i, parent: kingdom2, motifs: motifsFor(pl) }), label: Object.values(pl).join(' / ') }));
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Heraldry sheet</title><style>
body{margin:0;font-family:Georgia,serif;background:#888}
h2{margin:0;padding:10px 16px;background:#333;color:#eee;font:600 15px system-ui}
.band{display:flex;flex-wrap:wrap;gap:14px;padding:14px}
.light{background:#f3efe6;color:#2a2520}.dark{background:#1d1f23;color:#ddd}
figure{margin:0;width:150px;display:flex;flex-direction:column;align-items:center}
figcaption{font-size:11px;line-height:1.25;text-align:center;margin-top:4px}
</style></head><body>
${bigCharges}
${section('Every charge', charges)}
${section('Divisions', divCells)}
${section('Ordinaries', ordCells)}
${section('Ordinaries with charges, two-charge arrangements, shapes', ordCharged)}
${section('40 random arms', random)}
${section('12 towns differencing one kingdom', towns)}
${section('A second kingdom and its towns', towns2)}
${section('Flags of the random arms', random.slice(0, 24).map((c) => ({ ...c, flag: true })))}
${section('Flags of the towns', towns.map((c) => ({ ...c, flag: true })))}
${section('Flags of divisions and ordinaries', [...divCells, ...ordCells, ...ordCharged.slice(0, 7)].map((c) => ({ ...c, flag: true })))}
</body></html>`;
    writeFileSync(join(OUT as string, 'sheet.html'), html);
  });
});
