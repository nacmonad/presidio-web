/** Australian identifier checksums. */

import { sanitizeValue, type ValidationResult } from '../types.js';
import { weightedSum } from '../checksums.js';

/** Digits of the sanitized text, skipping whitespace as Python's `isspace` check does. */
function digits(text: string, pairs?: [string, string][]): number[] {
  const cleaned = pairs ? sanitizeValue(text, pairs) : text;
  return [...cleaned].filter((c) => !/\s/.test(c)).map(Number);
}

const DEFAULT_PAIRS: [string, string][] = [['-', ''], [' ', '']];

function pairsFrom(config: Record<string, unknown>): [string, string][] {
  return (config.replacement_pairs as [string, string][]) ?? DEFAULT_PAIRS;
}

/**
 * ABN — 11 digits, weighted mod 89.
 *
 * The ABR algorithm subtracts 1 from the leading digit. A leading 0 therefore becomes
 * -1, which makes the sum non-zero mod 89 and correctly fails; valid ABNs never start
 * with 0.
 */
export function validateAuAbn(text: string, config: Record<string, unknown>): ValidationResult {
  const list = digits(text, pairsFrom(config));
  if (list.length < 11) return false;
  const weights = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  const adjusted = [...list];
  adjusted[0] = adjusted[0] - 1;
  return weightedSum(adjusted.slice(0, 11), weights) % 89 === 0;
}

/** ACN — 9 digits, weighted mod 10 with the complement reduced mod 10. */
export function validateAuAcn(text: string, config: Record<string, unknown>): ValidationResult {
  const list = digits(text, pairsFrom(config));
  if (list.length < 9) return false;
  const weights = [8, 7, 6, 5, 4, 3, 2, 1];
  const remainder = weightedSum(list.slice(0, 8), weights) % 10;
  // The outer % 10 matters: when the weighted sum is a multiple of 10 the check digit
  // is 0, not 10. Without it every valid ACN with a 0 check digit is rejected.
  const complement = (10 - remainder) % 10;
  return complement === list[list.length - 1];
}

/** Medicare — 10 digits, weighted mod 10 against the 9th digit. */
export function validateAuMedicare(text: string, config: Record<string, unknown>): ValidationResult {
  const list = digits(text, pairsFrom(config));
  if (list.length < 9) return false;
  const weights = [1, 3, 7, 9, 1, 3, 7, 9];
  return weightedSum(list.slice(0, 8), weights) % 10 === list[8];
}

/** TFN — 9 digits, weighted mod 11. */
export function validateAuTfn(text: string, config: Record<string, unknown>): ValidationResult {
  const list = digits(text, pairsFrom(config));
  if (list.length < 9) return false;
  const weights = [1, 4, 3, 7, 5, 8, 6, 9, 10];
  return weightedSum(list.slice(0, 9), weights) % 11 === 0;
}
