/** Grid helpers shared by the status bar and (later) snapping. Pure. */

/** "C7": column letter(s) + row number, like a battlemap's printed grid. Columns run A..Z, AA... */
export function cellName(x: number, y: number, px: number): string {
  if (x < 0 || y < 0 || px <= 0) return '-';
  let c = Math.floor(x / px);
  let letters = '';
  do {
    letters = String.fromCharCode(65 + (c % 26)) + letters;
    c = Math.floor(c / 26) - 1;
  } while (c >= 0);
  return `${letters}${Math.floor(y / px) + 1}`;
}
