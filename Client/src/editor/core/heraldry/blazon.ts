/** Plan 12 S7 (F8): English blazon for `Arms`.
 *
 * "Azure, a fess Or between three mullets Argent", "Per pale Gules and Or, a lion rampant
 * counterchanged", "Gules, on a bend Argent three mullets Azure", "Or, a lion rampant Gules within
 * a bordure Sable". Tinctures are capitalised the way heralds write them; roundels take their own
 * names by tincture (bezant, plate, torteau, hurt, pomme, golpe, pellet). */
import type { Arms, ChargeKind, Division, Ordinary, Tincture } from './types';
import { CHARGE_INFO, ROUNDEL_NAMES } from './chargeInfo';
import { chargeOnOrdinary, isCounterchanged, obeysTinctureRule } from './rules';

export { obeysTinctureRule };

const TINCTURE_NAME: Record<Tincture, string> = { or: 'Or', argent: 'Argent', gules: 'Gules', azure: 'Azure', vert: 'Vert', purpure: 'Purpure', sable: 'Sable', ermine: 'Ermine' };

export const tinctureName = (t: Tincture): string => TINCTURE_NAME[t];

const DIVISION_NAME: Record<Exclude<Division, 'plain'>, string> = {
  'per-pale': 'Per pale',
  'per-fess': 'Per fess',
  'per-bend': 'Per bend',
  'per-bend-sinister': 'Per bend sinister',
  'per-chevron': 'Per chevron',
  'per-saltire': 'Per saltire',
  quarterly: 'Quarterly',
  paly: 'Paly of six',
  barry: 'Barry of six',
  bendy: 'Bendy of six',
  chequy: 'Chequy',
  gyronny: 'Gyronny of eight',
};

const ORDINARY_NAME: Record<Ordinary, string> = {
  chief: 'chief',
  fess: 'fess',
  pale: 'pale',
  bend: 'bend',
  'bend-sinister': 'bend sinister',
  chevron: 'chevron',
  cross: 'cross',
  saltire: 'saltire',
  pile: 'pile',
  bordure: 'bordure',
  canton: 'canton',
  label: 'label of three points',
};

const NUMBER = ['', 'a', 'two', 'three'];

function article(word: string): string {
  return /^[aeiou]/i.test(word) ? 'an' : 'a';
}

/** "a fess Or" / "a chevron counterchanged". */
function ordinaryPhrase(a: Arms, kind: Ordinary, t: Tincture): string {
  const name = ORDINARY_NAME[kind];
  return `${article(name)} ${name} ${isCounterchanged(a, t) ? 'counterchanged' : TINCTURE_NAME[t]}`;
}

/** "three mullets Argent", "a lion rampant counterchanged", "two keys in saltire Or", "three bezants". */
export function chargePhrase(a: Arms, kind: ChargeKind, t: Tincture, count: number, arranged = true): string {
  const info = CHARGE_INFO[kind];
  const cc = isCounterchanged(a, t);
  const tin = cc ? 'counterchanged' : TINCTURE_NAME[t];
  if (kind === 'roundel' && !cc) {
    const names = ROUNDEL_NAMES[t];
    if (names) return count === 1 ? `${article(names[0])} ${names[0]}` : `${NUMBER[count]} ${names[1]}`;
  }
  const noun = count === 1 ? info.one : info.many;
  const lead = count === 1 ? article(noun) : NUMBER[count];
  const parts = [lead, noun];
  if (count === 2 && arranged) {
    if (info.pair !== 'saltire' && info.posture) parts.push(info.posture);
    parts.push(`in ${info.pair}`);
  } else if (info.posture) parts.push(info.posture);
  parts.push(tin);
  return parts.join(' ');
}

/** The arms in English blazon. */
export function blazon(a: Arms): string {
  const [t0, t1] = a.field.tinctures;
  const field = a.field.division === 'plain' || !t1 ? TINCTURE_NAME[t0] : `${DIVISION_NAME[a.field.division]} ${TINCTURE_NAME[t0]} and ${TINCTURE_NAME[t1]}`;
  const o = a.ordinary;
  const c = a.charge;
  // two charges are "in pale / fess / saltire" only when they stand alone; "between two" needs no more
  const alone = !o || o.kind === 'chief' || o.kind === 'bordure' || o.kind === 'canton' || o.kind === 'label';
  const charges = c ? chargePhrase(a, c.kind, c.tincture, c.count, alone) : '';
  let body = '';
  if (o && c) {
    const ord = ordinaryPhrase(a, o.kind, o.tincture);
    if (chargeOnOrdinary(a)) {
      body = `on ${ord} ${charges}`;
    } else {
      switch (o.kind) {
        case 'chief':
        case 'canton':
        case 'label':
          body = `${charges}, ${ord}`;
          break;
        case 'bordure':
          body = `${charges} within ${ord}`;
          break;
        default:
          body = `${ord} between ${charges}`;
      }
    }
  } else if (o) body = ordinaryPhrase(a, o.kind, o.tincture);
  else if (c) body = charges;
  let out = body ? `${field}, ${body}` : field;
  const m = a.mark;
  if (m) {
    const mark = ordinaryPhrase(a, m.kind, m.tincture);
    if (m.kind === 'label' && a.ordinary?.kind === 'chief') out += `, ${mark.replace(/^an? /, 'on the chief a ')}`;
    else if (m.kind === 'bordure' && body && a.ordinary?.kind !== 'chief' && a.ordinary?.kind !== 'canton') out += ` within ${mark}`;
    else out += `, ${mark}`;
  }
  return out;
}
