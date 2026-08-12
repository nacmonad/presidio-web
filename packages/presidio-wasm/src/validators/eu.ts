/** Spanish, Finnish, Italian and UK identifier checksums. */

import { sanitizeValue, type ValidationResult } from '../types.js';
import { digitSum } from '../checksums.js';

const DEFAULT_PAIRS: [string, string][] = [['-', ''], [' ', '']];

function pairsFrom(config: Record<string, unknown>, fallback = DEFAULT_PAIRS): [string, string][] {
  return (config.replacement_pairs as [string, string][]) ?? fallback;
}

/** The DNI/NIE check letter table, indexed by number mod 23. */
const ES_LETTERS = 'TRWAGMYFPDXBNJZSQVHLCKE';

/** NIE — foreigner ID: X/Y/Z prefix mapped to 0/1/2, then mod 23. */
export function validateEsNie(text: string, config: Record<string, unknown>): ValidationResult {
  const value = sanitizeValue(text, pairsFrom(config)).toUpperCase();
  const letter = value[value.length - 1];

  if (!/^\d+$/.test(value.slice(1, -1)) || !'XYZ'.includes(value[0])) return false;
  if (value.length < 8 || value.length > 9) return false;

  const number = Number(String('XYZ'.indexOf(value[0])) + value.slice(1, -1));
  return letter === ES_LETTERS[number % 23];
}

/** NIF/DNI — digits mod 23 selects the check letter. */
export function validateEsNif(text: string, config: Record<string, unknown>): ValidationResult {
  const value = sanitizeValue(text, pairsFrom(config)).toUpperCase();
  const letter = value[value.length - 1];
  const number = Number(value.replace(/\D/g, ''));
  return letter === ES_LETTERS[number % 23];
}

/**
 * Finnish henkilötunnus — DDMMYY + century separator + individual number + control.
 *
 * The separator encodes the century, and it matters: without it "290200+" (29 Feb
 * 1800) validates as a date because 2-digit-year parsing assumes the 2000s, and 1800
 * was not a leap year while 2000 was.
 */
export function validateFiPersonalIdentityCode(text: string): ValidationResult {
  if (text.length !== 11) return false;

  const datePart = text.slice(0, 6);
  const centuryBySeparator: Record<string, number> = {
    '+': 1800,
    '-': 1900, Y: 1900, X: 1900, W: 1900, V: 1900, U: 1900,
    A: 2000, B: 2000, C: 2000, D: 2000, E: 2000, F: 2000,
  };
  const century = centuryBySeparator[text[6]] ?? 2000;

  const day = Number(datePart.slice(0, 2));
  const month = Number(datePart.slice(2, 4));
  const year = century + Number(datePart.slice(4, 6));

  // Mirror datetime()'s rejection of impossible dates, leap years included.
  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return false;

  const individual = text.slice(7, 10);
  // The control character is defined uppercase but the pattern matches
  // case-insensitively, so a lowercase one must still compare equal.
  const control = text[text.length - 1].toUpperCase();
  const valid = '0123456789ABCDEFHJKLMNPRSTUVWXY';
  return valid[Number(datePart + individual) % 31] === control;
}

const IT_ODD: Record<string, number> = {
  '0': 1, '1': 0, '2': 5, '3': 7, '4': 9, '5': 13, '6': 15, '7': 17, '8': 19, '9': 21,
  A: 1, B: 0, C: 5, D: 7, E: 9, F: 13, G: 15, H: 17, I: 19, J: 21, K: 2, L: 4, M: 18,
  N: 20, O: 11, P: 3, Q: 6, R: 8, S: 12, T: 14, U: 16, V: 10, W: 22, X: 25, Y: 24, Z: 23,
};

function itEvenValue(ch: string): number {
  if (ch >= '0' && ch <= '9') return ch.charCodeAt(0) - 48;
  return ch.charCodeAt(0) - 65;
}

/**
 * Italian codice fiscale.
 *
 * Tri-state: a matching check character returns true, a mismatch returns `null` rather
 * than false — the recognizer declines to delete a plausibly-formatted code.
 */
export function validateItFiscalCode(text: string): ValidationResult {
  const value = text.toUpperCase();
  const control = value[value.length - 1];
  const body = value.slice(0, -1);

  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    // Positions are 1-based in the spec, so even indices here are the "odd" positions.
    if (i % 2 === 0) {
      const v = IT_ODD[ch];
      if (v === undefined) return null;
      sum += v;
    } else {
      sum += itEvenValue(ch);
    }
  }
  const expected = String.fromCharCode(65 + (sum % 26));
  return expected === control ? true : null;
}

/** Italian VAT code — 11 digits, Luhn-style over alternating positions. */
export function validateItVatCode(text: string, config: Record<string, unknown>): ValidationResult {
  const value = sanitizeValue(text, pairsFrom(config, [['-', ''], [' ', ''], ['_', '']]));
  if (value === '00000000000') return false;

  let x = 0;
  let y = 0;
  for (let i = 0; i < 5; i++) {
    x += Number(value[2 * i]);
    y += digitSum(Number(value[2 * i + 1]) * 2);
  }
  const check = (10 - ((x + y) % 10)) % 10;
  return check === Number(value[10]);
}

/** NHS number — weights 10..1 descending, sum divisible by 11. */
export function validateNhs(text: string, config: Record<string, unknown>): ValidationResult {
  const value = sanitizeValue(text, pairsFrom(config));
  let total = 0;
  for (let i = 0; i < value.length && i < 11; i++) {
    total += Number(value[i]) * (10 - i);
  }
  return total % 11 === 0;
}
