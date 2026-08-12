/**
 * Checksum primitives shared across recognizers.
 *
 * Factored because the same handful of algorithms recur: Luhn appears in 7 recognizers
 * (credit card, CA SIN, SE personnummer, SE organisationsnummer, US NPI, US medical
 * license, ZA ID), and weighted-modulus schemes underlie most national ID numbers.
 */

/** Digits of a string, ignoring everything else. */
export function digitsOf(value: string): number[] {
  const out: number[] = [];
  for (const ch of value) {
    const code = ch.charCodeAt(0) - 48;
    if (code >= 0 && code <= 9) out.push(code);
  }
  return out;
}

/**
 * Luhn (mod-10) checksum.
 *
 * Mirrors Presidio's implementation: sum the digits at odd positions from the right,
 * then add the digit-sums of doubled even-position digits.
 */
export function luhn(value: string): boolean {
  const digits = digitsOf(value);
  if (digits.length === 0) return false;

  let checksum = 0;
  // Odd positions counting from the right (the check digit itself is index 0).
  for (let i = digits.length - 1; i >= 0; i -= 2) checksum += digits[i];
  // Even positions, doubled, with the digits of the product summed.
  for (let i = digits.length - 2; i >= 0; i -= 2) {
    const doubled = digits[i] * 2;
    checksum += doubled >= 10 ? Math.floor(doubled / 10) + (doubled % 10) : doubled;
  }
  return checksum % 10 === 0;
}

/**
 * ISO 7064 MOD 97-10, used by IBAN.
 *
 * Computed digit by digit rather than as one big integer: an IBAN expands to a ~30-digit
 * number, well past Number.MAX_SAFE_INTEGER, so the arithmetic would silently lose
 * precision. Python's ints are arbitrary-precision and hide this.
 */
export function mod97(numeric: string): number {
  let remainder = 0;
  for (const ch of numeric) {
    const digit = ch.charCodeAt(0) - 48;
    if (digit < 0 || digit > 9) continue;
    remainder = (remainder * 10 + digit) % 97;
  }
  return remainder;
}

/**
 * Weighted modulus: sum(digit_i * weight_i) % modulus.
 *
 * The backbone of most national ID checksums. Weights are applied left to right and
 * cycle if shorter than the input.
 */
export function weightedSum(digits: number[], weights: number[]): number {
  let total = 0;
  for (let i = 0; i < digits.length; i++) {
    total += digits[i] * weights[i % weights.length];
  }
  return total;
}

/** True when every character is the same, e.g. "0000" or "1111". */
export function allSameDigit(value: string): boolean {
  return value.length > 0 && [...value].every((ch) => ch === value[0]);
}

/**
 * ISO 7064 MOD 11,10. Used by German tax IDs (Steuer-IdNr) and VAT IDs.
 *
 * Returns the expected check digit for the given digit string.
 */
export function iso7064Mod11_10(digits: string): number {
  let product = 10;
  for (const ch of digits) {
    let total = (Number(ch) + product) % 10;
    if (total === 0) total = 10;
    product = (total * 2) % 11;
  }
  const check = 11 - product;
  return check === 10 ? 0 : check;
}

/**
 * ICAO Doc 9303 check digit: weights 7,3,1 repeating, letters A-Z mapped to 10-35.
 * Used by German ID cards and passports.
 *
 * Returns null when a character is neither a digit nor A-Z.
 */
export function icao9303CheckDigit(body: string): number | null {
  const weights = [7, 3, 1];
  let total = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    let value: number;
    if (ch >= '0' && ch <= '9') value = ch.charCodeAt(0) - 48;
    else if (ch >= 'A' && ch <= 'Z') value = ch.charCodeAt(0) - 65 + 10;
    else return null;
    total += value * weights[i % 3];
  }
  return total % 10;
}

/** Sum a number's decimal digits, e.g. 14 -> 5. Used by Luhn-like doubling steps. */
export function digitSum(n: number): number {
  return n >= 10 ? Math.floor(n / 10) + (n % 10) : n;
}

// Verhoeff algorithm tables (dihedral group D5). Used by India's Aadhaar and
// Nigeria's NIN.
const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

/** Verhoeff check: true when the number (including its check digit) is valid. */
export function verhoeff(value: string): boolean {
  let c = 0;
  const reversed = [...value].reverse();
  for (let i = 0; i < reversed.length; i++) {
    const digit = reversed[i].charCodeAt(0) - 48;
    if (digit < 0 || digit > 9) return false;
    c = VERHOEFF_D[c][VERHOEFF_P[i % 8][digit]];
  }
  return c === 0;
}

/** True when the string reads the same forwards and backwards. */
export function isPalindrome(value: string): boolean {
  return value === [...value].reverse().join('');
}
