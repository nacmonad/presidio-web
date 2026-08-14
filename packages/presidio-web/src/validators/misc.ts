/** Philippines, Poland, Sweden and Thailand identifier checksums. */

import { sanitizeValue, type ValidationResult } from '../types.js';
import { weightedSum } from '../checksums.js';

const DEFAULT_PAIRS: [string, string][] = [['-', ''], [' ', '']];

function pairsFrom(config: Record<string, unknown>): [string, string][] {
  return (config.replacement_pairs as [string, string][]) ?? DEFAULT_PAIRS;
}

/** Philippines TIN — 9 or 12 digits, weighted mod 11 against the 9th digit. */
export function isValidPhTin(text: string, config: Record<string, unknown>): boolean {
  const value = sanitizeValue(text, pairsFrom(config));
  if (!/^\d+$/.test(value)) return false;
  if (value.length !== 9 && value.length !== 12) return false;

  const weights = [9, 8, 7, 6, 5, 4, 3, 2];
  const total = weightedSum([...value.slice(0, 8)].map(Number), weights);
  return total % 11 === Number(value[8]);
}

/** PESEL — 11 digits, weighted mod 10 with the complement reduced mod 10. */
export function validatePlPesel(text: string): ValidationResult {
  if (text.length !== 11 || !/^\d+$/.test(text)) return false;
  const weights = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3];
  const total = weightedSum([...text.slice(0, 10)].map(Number), weights);
  return (10 - (total % 10)) % 10 === Number(text[10]);
}

/**
 * Swedish Luhn variant: the check digit is excluded from the doubling pass and added
 * separately, rather than folded in as in the standard formulation. Not interchangeable
 * with `luhn()` -- the digit parity differs.
 */
function seLuhn(digits: string): boolean {
  const list = [...digits].map(Number);
  const checksum = list[list.length - 1];
  let sum = 0;
  const body = list.slice(0, -1).reverse();
  for (let i = 0; i < body.length; i++) {
    let d = body[i];
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return (sum + checksum) % 10 === 0;
}

/** Last 10 digits, which is what both Swedish validators operate on. */
function seNumericPart(text: string): string {
  const digits = text.replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

/** Personnummer — date component (samordningsnummer adds 60 to the day) plus Luhn. */
export function validateSePersonnummer(text: string): ValidationResult {
  const num = seNumericPart(text);
  if (num.length !== 10) return false;

  const month = Number(num.slice(2, 4));
  let day = Number(num.slice(4, 6));
  if (day >= 61) day -= 60; // samordningsnummer
  if (!(month >= 1 && month <= 12 && day >= 1 && day <= 31)) return false;

  return seLuhn(num);
}

/** Organisationsnummer — third digit >= 2 distinguishes it from a personnummer. */
export function validateSeOrganisationsnummer(text: string): ValidationResult {
  const num = seNumericPart(text);
  if (num.length !== 10) return false;
  if (Number(num[2]) < 2) return false;
  return seLuhn(num);
}

/**
 * Thai national ID — 13 digits, weights 13..2 mod 11.
 *
 * Note the check digit is *not* simply (11 - x) % 10 despite the docstring: Presidio
 * computes `1 - x` when x <= 1 and `11 - x` otherwise. For x = 0 that gives 1, where
 * (11 - 0) % 10 would give 1 too, but for x = 1 it gives 0 versus 10 % 10 = 0. Kept
 * in the original form so the two implementations cannot drift on an edge case.
 */
export function validateThTnin(text: string, config: Record<string, unknown>): ValidationResult {
  const value = sanitizeValue(text, pairsFrom(config));
  if (value.length !== 13) return false;
  if (!/^\d+$/.test(value)) return false;

  const weights = [13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2];
  const total = weightedSum([...value.slice(0, 12)].map(Number), weights);
  const x = total % 11;
  const expected = x <= 1 ? 1 - x : 11 - x;
  return expected === Number(value[12]);
}
