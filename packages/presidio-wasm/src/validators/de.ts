/**
 * German identifier checksums.
 *
 * Several of these are deliberately tri-state. Where an algorithm is not officially
 * published (BSNR, USt-IdNr), Presidio returns `null` rather than `false` so a match
 * keeps its pattern score instead of being deleted on a heuristic.
 */

import { icao9303CheckDigit, iso7064Mod11_10, digitSum, weightedSum } from '../checksums.js';
import type { ValidationResult } from '../types.js';

const isDigits = (s: string): boolean => s.length > 0 && /^\d+$/.test(s);

/**
 * BSNR — 9 digits. No published Prüfziffer algorithm, so this can only reject
 * clearly-invalid input; structurally-valid values return `null` and let context
 * words drive confidence rather than being promoted to 1.0 on a 2-digit prefix.
 */
export function validateDeBsnr(text: string): ValidationResult {
  const value = text.trim();
  if (value.length !== 9 || !isDigits(value)) return false;
  if (value === '000000000') return false;
  return null;
}

/** KVNR — letter + 9 digits, GKV-Spitzenverband checksum (§ 290 SGB V). */
export function validateDeHealthInsurance(text: string): ValidationResult {
  const value = text.toUpperCase().trim();
  if (value.length !== 10) return false;
  if (!/^[A-Z]\d{9}$/.test(value)) return false;

  // Letter expands to two digits (A=01 … Z=26), giving 10 effective digits.
  const letterValue = String(value.charCodeAt(0) - 65 + 1).padStart(2, '0');
  const effective = letterValue + value.slice(1, 9);

  const factors = [1, 2, 1, 2, 1, 2, 1, 2, 1, 2];
  let total = 0;
  for (let i = 0; i < effective.length; i++) {
    total += digitSum(Number(effective[i]) * factors[i]);
  }
  return total % 10 === Number(value[9]);
}

/**
 * nPA identity card — ICAO Doc 9303 check digit.
 *
 * Legacy pre-2010 "T + 8 digits" numbers predate ICAO and carry no check digit, so
 * they return `null` rather than false.
 */
export function validateDeIdCard(text: string): ValidationResult {
  const value = text.toUpperCase().trim();
  if (value.length !== 9) return false;
  if (value[0] === 'T' && isDigits(value.slice(1))) return null;
  if (!/\d/.test(value[value.length - 1])) return false;

  const check = icao9303CheckDigit(value.slice(0, -1));
  if (check === null) return false;
  return check === Number(value[value.length - 1]);
}

/** LANR — 9 digits, KBV Arztnummern-Richtlinie checksum over the first 6. */
export function validateDeLanr(text: string): ValidationResult {
  const value = text.trim();
  if (value.length !== 9 || !isDigits(value)) return false;

  const weights = [4, 9, 4, 9, 4, 9];
  const total = weightedSum([...value.slice(0, 6)].map(Number), weights);
  const expected = (10 - (total % 10)) % 10;
  return Number(value[6]) === expected;
}

/** Passport — ICAO Doc 9303, with visually-ambiguous letters excluded. */
export function validateDePassport(text: string): ValidationResult {
  const value = text.toUpperCase().trim();
  if (value.length !== 9 || !/\d/.test(value[value.length - 1])) return false;

  // ICAO excludes these from travel-document serials. Rejecting outright stops the
  // weighted checksum from accidentally blessing a non-ICAO string.
  const forbidden = new Set('ABDEIOQSU');
  for (const ch of value.slice(0, -1)) if (forbidden.has(ch)) return false;

  const check = icao9303CheckDigit(value.slice(0, -1));
  if (check === null) return false;
  return check === Number(value[value.length - 1]);
}

/** Rentenversicherungsnummer — VKVV § 4 checksum plus birth day/month ranges. */
export function validateDeSocialSecurity(text: string): ValidationResult {
  const value = text.toUpperCase().trim();
  if (value.length !== 12) return false;
  if (!/^\d{8}[A-Z]\d{3}$/.test(value)) return false;

  // Structural invariants of a real RVNR: day 01-31, or 51-81 with the +50
  // Ergänzungsmerkmal; month 01-12. Enforced so an impossible date cannot be
  // promoted to 1.0 by a lucky checksum collision.
  const day = Number(value.slice(2, 4));
  const month = Number(value.slice(4, 6));
  if (!((day >= 1 && day <= 31) || (day >= 51 && day <= 81))) return false;
  if (month < 1 || month > 12) return false;

  const letterValue = String(value.charCodeAt(8) - 65 + 1).padStart(2, '0');
  const effective = value.slice(0, 8) + letterValue + value.slice(9, 11);

  const weights = [2, 1, 2, 5, 7, 1, 2, 1, 2, 1, 2, 1];
  let total = 0;
  for (let i = 0; i < effective.length; i++) {
    total += digitSum(Number(effective[i]) * weights[i]);
  }
  return total % 10 === Number(value[11]);
}

/** Steuer-IdNr — 11 digits, ISO 7064 Mod 11,10 plus the post-2016 repetition rule. */
export function validateDeTaxId(text: string): ValidationResult {
  if (text.length !== 11 || !isDigits(text)) return false;
  if (text[0] === '0') return false;

  // Post-2016 BZSt rule: no digit may appear more than three times in positions 1-10.
  // Also subsumes the pre-2016 all-identical prohibition.
  const counts = new Map<string, number>();
  for (const ch of text.slice(0, 10)) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  for (const n of counts.values()) if (n > 3) return false;

  return iso7064Mod11_10(text.slice(0, 10)) === Number(text[10]);
}

/**
 * USt-IdNr — "DE" + 9 digits.
 *
 * Tri-state on purpose: the check-digit algorithm is community consensus, not
 * published by BZSt, so a checksum failure abstains (`null`) by default and only
 * rejects under `strict_checksum`. This is the case that motivated passing config
 * into validators at all.
 */
export function validateDeVatId(text: string, config: Record<string, unknown>): ValidationResult {
  const normalized = text.toUpperCase().replace(/[\s.\-]/g, '');
  if (normalized.length !== 11 || !normalized.startsWith('DE')) return false;

  const digits = normalized.slice(2);
  if (!isDigits(digits)) return false;

  if (iso7064Mod11_10(digits.slice(0, 8)) === Number(digits[8])) return true;
  return config.strict_checksum === true ? false : null;
}
