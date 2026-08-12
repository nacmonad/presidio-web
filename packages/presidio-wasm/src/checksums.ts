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
