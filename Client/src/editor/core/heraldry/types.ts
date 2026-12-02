/** Plan 12 S7 (F8): heraldry and flags with real heraldic rules - the CONTRACT.
 *
 * Arms are DATA (a small JSON object kept in `doc.people`), drawn on demand as SVG by `render.ts`
 * (`armsSvg`, `flagSvg`) and described in proper blazon by `blazon.ts`. Generation (`generate.ts`,
 * `armsFor`) is pure and seeded (integer hashes only) and always obeys the rule of tincture: never
 * metal on metal or colour on colour (furs go on either). A town's arms DIFFERENCE its kingdom's
 * (same tinctures, plus a bordure / canton / chief / label), so a realm reads as a family.
 *
 * The module imports nothing from the editor, React or Pixi: the Atlas page, the editor and the
 * tests all use it. */

/** Metals: or (gold), argent (silver). Colours: gules, azure, vert, purpure, sable. Furs: ermine. */
export type Tincture = 'or' | 'argent' | 'gules' | 'azure' | 'vert' | 'purpure' | 'sable' | 'ermine';
export const METALS: readonly Tincture[] = ['or', 'argent'];
export const COLOURS: readonly Tincture[] = ['gules', 'azure', 'vert', 'purpure', 'sable'];
export const FURS: readonly Tincture[] = ['ermine'];

/** How the field is divided (two tinctures except 'plain'). */
export type Division = 'plain' | 'per-pale' | 'per-fess' | 'per-bend' | 'per-bend-sinister' | 'per-chevron' | 'per-saltire' | 'quarterly' | 'paly' | 'barry' | 'bendy' | 'chequy' | 'gyronny';

/** Honourable ordinaries and sub-ordinaries laid on the field. */
export type Ordinary = 'chief' | 'fess' | 'pale' | 'bend' | 'bend-sinister' | 'chevron' | 'cross' | 'saltire' | 'pile' | 'bordure' | 'canton' | 'label';

export type ChargeKind =
  | 'lion'
  | 'eagle'
  | 'stag'
  | 'boar'
  | 'bear'
  | 'wolf'
  | 'horse'
  | 'griffin'
  | 'dragon'
  | 'fish'
  | 'mullet'
  | 'crescent'
  | 'sun'
  | 'fleur-de-lis'
  | 'cross-pattee'
  | 'roundel'
  | 'lozenge'
  | 'tower'
  | 'key'
  | 'crown'
  | 'sword'
  | 'hammer'
  | 'anchor'
  | 'ship'
  | 'tree'
  | 'wheat-sheaf'
  | 'grapes'
  | 'wheel'
  | 'bell'
  | 'axe';

/** Where a group of charges sits: 1 = in the centre; 2 = in pale / fess; 3 = two and one. */
export type ChargeCount = 1 | 2 | 3;

export interface Arms {
  field: { division: Division; tinctures: [Tincture] | [Tincture, Tincture] };
  ordinary?: { kind: Ordinary; tincture: Tincture };
  charge?: { kind: ChargeKind; tincture: Tincture; count: ChargeCount };
  /** A mark of difference laid over everything (a town differencing its realm's arms), so the realm's
   * own ordinary survives: "... within a bordure Gules", "..., a canton Ermine". Optional - absent on
   * a realm's own arms. */
  mark?: { kind: MarkKind; tincture: Tincture };
}

/** Marks of difference (`Arms.mark`). */
export type MarkKind = 'bordure' | 'canton' | 'chief' | 'label';

/* Counterchange needs no field: on a DIVIDED field an ordinary, charge or mark whose tincture is one of
 * the two field tinctures is drawn and blazoned "counterchanged" (each half takes the other's
 * tincture) - it could never be legal otherwise, since it would vanish into that half. The stored
 * tincture is then the one it shows over the FIRST field tincture's half (i.e. tinctures[1]). */

export interface ArmsOptions {
  seed: number;
  /** Charges that suit the place, best first (a port: anchor, ship, fish; a mine town: hammer, tower...).
   * The generator usually (not always) picks from these. */
  motifs?: ChargeKind[];
  /** Tinctures to prefer (a kingdom's colour mapped to its nearest tincture). */
  prefer?: Tincture[];
  /** Difference these arms (a town of a kingdom): keep the parent's field and charge tinctures and add
   * a mark of difference (bordure, canton, chief or label), or change the charge. */
  parent?: Arms;
}

/** Shield shapes for `armsSvg`. */
export type ShieldShape = 'heater' | 'french' | 'round' | 'lozenge';

/** Display colours (a muted, painted palette - not pure RGB). */
export type TinctureHex = Record<Tincture, string>;
