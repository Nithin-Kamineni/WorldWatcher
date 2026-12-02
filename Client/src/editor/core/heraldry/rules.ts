/** Plan 12 S7 (F8): the rule of tincture and the shared layout facts (which charges sit ON the
 * ordinary). Pure; used by the generator, the blazon and the renderer so all three agree. */
import type { Arms, ChargeKind, Tincture } from './types';

export const isMetal = (t: Tincture): boolean => t === 'or' || t === 'argent';
export const isFur = (t: Tincture): boolean => t === 'ermine';
export const isColour = (t: Tincture): boolean => !isMetal(t) && !isFur(t);

/** The rule of tincture for two tinctures that touch: metal against colour, or a fur against
 * anything but itself. */
export function contrasts(a: Tincture, b: Tincture): boolean {
  if (a === b) return false;
  if (isFur(a) || isFur(b)) return true;
  return isMetal(a) !== isMetal(b);
}

export const isDivided = (a: Arms): boolean => a.field.division !== 'plain' && a.field.tinctures.length === 2;

/** On a divided field, an element whose tincture is one of the field's two is counterchanged. */
export function isCounterchanged(a: Arms, t: Tincture | undefined): boolean {
  if (!t || !isDivided(a)) return false;
  return t === a.field.tinctures[0] || t === a.field.tinctures[1];
}

/** Charges small and compact enough to be laid ON a narrow ordinary (a fess, pale, bend, cross...). */
export const COMPACT_CHARGES: readonly ChargeKind[] = ['mullet', 'crescent', 'roundel', 'lozenge', 'cross-pattee', 'fleur-de-lis', 'sun', 'wheel', 'bell', 'crown'];
export const isCompact = (k: ChargeKind): boolean => COMPACT_CHARGES.includes(k);

/** Whether the charges lie ON the ordinary (else on the field, "between" / below / around it).
 * fess: one charge on it, two or three between; pale / bend: one or three on it, two between;
 * cross / saltire / pile: on it; chief, chevron, bordure, canton, label: on the field. */
export function chargeOnOrdinary(a: Arms): boolean {
  const o = a.ordinary?.kind;
  const n = a.charge?.count;
  if (!o || !n) return false;
  switch (o) {
    case 'fess':
      return n === 1;
    case 'pale':
    case 'bend':
    case 'bend-sinister':
      return n !== 2;
    case 'cross':
    case 'saltire':
    case 'pile':
      return true;
    default:
      return false;
  }
}

/** Whether a mark of difference lies on the ordinary (a label over a chief) rather than the field. */
export const markOnOrdinary = (a: Arms): boolean => a.mark?.kind === 'label' && a.ordinary?.kind === 'chief';

/** The tinctures of whatever an element lies on: the field's (one or two), or an ordinary's. */
function groundOf(a: Arms, onOrdinary: boolean): { tinctures: Tincture[]; field: boolean; counterchanged: boolean } {
  if (onOrdinary && a.ordinary) {
    const cc = isCounterchanged(a, a.ordinary.tincture);
    return { tinctures: cc ? [...a.field.tinctures] : [a.ordinary.tincture], field: false, counterchanged: cc };
  }
  return { tinctures: [...a.field.tinctures], field: true, counterchanged: false };
}

/** May an element of tincture `t` lie on this ground? */
function fits(a: Arms, t: Tincture, ground: ReturnType<typeof groundOf>): boolean {
  if (ground.counterchanged) return ground.tinctures.every((g) => contrasts(g, t)) && !isCounterchanged(a, t);
  if (ground.field && isDivided(a) && isCounterchanged(a, t)) return true;
  return ground.tinctures.every((g) => contrasts(g, t));
}

/** True when the arms obey the rule of tincture everywhere: a divided field is two tinctures that
 * contrast (a metal and a colour, or a fur); an ordinary contrasts with the field (or is
 * counterchanged on a divided one); a charge contrasts with what it lies on; so does a mark. */
export function obeysTinctureRule(a: Arms): boolean {
  const ft = a.field.tinctures;
  if (a.field.division === 'plain') {
    if (ft.length !== 1) return false;
  } else if (ft.length !== 2 || !contrasts(ft[0], ft[1])) return false;
  if (a.ordinary && !fits(a, a.ordinary.tincture, groundOf(a, false))) return false;
  if (a.charge) {
    const on = chargeOnOrdinary(a);
    if (on && a.ordinary && isCounterchanged(a, a.ordinary.tincture)) return false;
    if (!fits(a, a.charge.tincture, groundOf(a, on))) return false;
  }
  if (a.mark && !fits(a, a.mark.tincture, groundOf(a, markOnOrdinary(a)))) return false;
  return true;
}
