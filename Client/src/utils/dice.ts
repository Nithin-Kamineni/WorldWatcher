export function rollDie(sides: number): number {
  return 1 + Math.floor(Math.random() * sides);
}

export function rollDice(count: number, sides: number): number[] {
  return Array.from({ length: count }, () => rollDie(sides));
}

/** Parses/rolls a simple dice expression: "2d4", "d100", "1d10", "d12 + d8",
 * "1d6 + 3" (a flat modifier term with no "d" is added as a constant). Used
 * for 5etools-style random-table dice expressions, which aren't always a
 * single NdM term. Unparseable terms are ignored. */
export function rollExpression(expression: string): { total: number; rolls: number[]; expression: string } {
  const rolls: number[] = [];
  let total = 0;
  const terms = expression.split('+').map((t) => t.trim());
  for (const term of terms) {
    const diceMatch = term.match(/^(\d*)d(\d+)$/i);
    if (diceMatch) {
      const count = diceMatch[1] ? parseInt(diceMatch[1], 10) : 1;
      const sides = parseInt(diceMatch[2], 10);
      const termRolls = rollDice(count, sides);
      rolls.push(...termRolls);
      total += termRolls.reduce((sum, r) => sum + r, 0);
      continue;
    }
    const flat = parseInt(term, 10);
    if (Number.isFinite(flat)) total += flat;
  }
  return { total, rolls, expression };
}

// ---- Dice notation (the dice panel's notation box and chat's `/r`) -------------------------
//
// Everything below is additive: `rollExpression` above keeps its lenient random-table
// behaviour (unparseable terms ignored), while `parseDiceNotation` is strict - a typo in the
// notation box must say "that is not dice", not silently roll something else.

/** One `NdS` term of a parsed notation. */
export interface DiceTerm {
  count: number;
  sides: number;
}

export interface ParsedDiceNotation {
  /** In the order typed. Never empty - a notation with no dice in it is not a roll. */
  terms: DiceTerm[];
  /** The sum of every flat `+N` / `-N` term. */
  modifier: number;
  /** Normalised spelling: `8d6`, `1d20+5`, `2d6+1d8-1`. */
  canonical: string;
}

/** Hard caps so a stray `1000d1000` cannot hang the 3D table or flood a chat message. */
export const MAX_DICE_PER_ROLL = 100;
export const MAX_DIE_SIDES = 1000;

/** Parses `8d6`, `d20`, `1d20 + 5`, `2d6+1d8-1`, `4D6`. Returns null for anything that is not
 * a well-formed dice expression, including subtracted dice (`1d20-1d4`), which no table rolls
 * and which the 3D dice cannot throw. Spaces around `+`/`-` are fine. */
export function parseDiceNotation(text: string): ParsedDiceNotation | null {
  // Spaces are allowed around the signs only: "2d6 3" is a typo, not "2d63".
  const compact = text.trim().replace(/\s*([+-])\s*/g, '$1').toLowerCase();
  if (!compact || /\s/.test(compact)) return null;
  // Split into signed terms: "+2d6", "-1", ... The first term may omit its sign.
  const termPattern = /([+-]?)(\d*d\d+|\d+)/gy;
  const terms: DiceTerm[] = [];
  let modifier = 0;
  let consumed = 0;
  let match: RegExpExecArray | null;
  while ((match = termPattern.exec(compact)) !== null) {
    const [whole, sign, body] = match;
    if (match.index !== consumed) return null;
    if (!sign && consumed > 0) return null; // "d6d8": two terms with no sign between them
    consumed += whole.length;
    if (body.includes('d')) {
      if (sign === '-') return null;
      const [countText, sidesText] = body.split('d');
      const count = countText ? parseInt(countText, 10) : 1;
      const sides = parseInt(sidesText, 10);
      if (count < 1 || sides < 2 || sides > MAX_DIE_SIDES) return null;
      terms.push({ count, sides });
    } else {
      const flat = parseInt(body, 10);
      modifier += sign === '-' ? -flat : flat;
    }
  }
  if (consumed !== compact.length || terms.length === 0) return null;
  if (terms.reduce((sum, t) => sum + t.count, 0) > MAX_DICE_PER_ROLL) return null;
  return { terms, modifier, canonical: formatDiceNotation(terms, modifier) };
}

/** `[{2,6},{1,8}]`, -1 -> `2d6+1d8-1`. */
export function formatDiceNotation(terms: DiceTerm[], modifier = 0): string {
  const dice = terms.map((t) => `${t.count}d${t.sides}`).join('+');
  return modifier > 0 ? `${dice}+${modifier}` : modifier < 0 ? `${dice}${modifier}` : dice;
}

/** The notation(s) dice-box can throw for a parsed roll, or null when a die in it has no 3D
 * model (`physicalSides` is the set the table can throw). dice-box parses ONE `NdS±M` group
 * per string, so a multi-term roll goes as an array, with the whole modifier on the first. */
export function toPhysicalNotation(parsed: ParsedDiceNotation, physicalSides: readonly number[]): string[] | null {
  if (parsed.terms.some((t) => !physicalSides.includes(t.sides))) return null;
  return parsed.terms.map((t, i) => formatDiceNotation([t], i === 0 ? parsed.modifier : 0));
}

export interface DiceRollOutcome {
  /** One entry per term, faces in the order rolled. */
  rolls: { sides: number; values: number[] }[];
  modifier: number;
  total: number;
}

/** Rolls a parsed notation with a plain random number generator (`rng` returns [0, 1)).
 * Only for a roll that is NOT shown as 3D dice - a die with no 3D model (d100, d3), or no
 * WebGL - so nothing ever animates over a number decided here. */
export function rollParsedNotation(parsed: ParsedDiceNotation, rng: () => number = Math.random): DiceRollOutcome {
  const rolls = parsed.terms.map((t) => ({
    sides: t.sides,
    values: Array.from({ length: t.count }, () => 1 + Math.floor(rng() * t.sides)),
  }));
  const total = rolls.reduce((sum, r) => sum + r.values.reduce((a, b) => a + b, 0), 0) + parsed.modifier;
  return { rolls, modifier: parsed.modifier, total };
}

export interface RollCommand {
  notation: ParsedDiceNotation;
  /** Whatever followed the dice - `/r 1d20+5 to hit` -> "to hit". Empty when none. */
  label: string;
}

/** Recognises a chat roll command: `/r 2d6+3`, `/roll d20 + 5 stealth`. Returns null for any
 * other message (so ordinary text containing "/r" is never eaten), and null for `/r` followed
 * by something that is not dice - the caller posts that as an ordinary message. */
export function parseRollCommand(text: string): RollCommand | null {
  const m = text.trim().match(/^\/r(?:oll)?\s+(.+)$/i);
  if (!m) return null;
  const rest = m[1].trim();
  // The notation is the longest leading run that parses; the remainder is the label. Dice
  // notation never contains letters other than "d", so the first word with any is the label.
  const tokens = rest.split(/\s+/);
  for (let take = tokens.length; take >= 1; take--) {
    const notation = parseDiceNotation(tokens.slice(0, take).join(''));
    if (notation) return { notation, label: tokens.slice(take).join(' ') };
  }
  return null;
}
