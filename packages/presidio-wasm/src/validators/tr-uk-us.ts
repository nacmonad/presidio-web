/** Turkish, UK and US identifier checks. */

import { sanitizeValue, type ValidationResult } from '../types.js';
import { luhn } from '../checksums.js';

const DEFAULT_PAIRS: [string, string][] = [['-', ''], [' ', '']];

function pairsFrom(config: Record<string, unknown>): [string, string][] {
  return (config.replacement_pairs as [string, string][]) ?? DEFAULT_PAIRS;
}

/** TCKN — 11 digits, official NVI two-stage checksum. */
export function validateTrNationalId(
  text: string,
  config: Record<string, unknown>,
): ValidationResult {
  const value = sanitizeValue(text, pairsFrom(config));
  if (value.length !== 11 || !/^\d+$/.test(value)) return false;
  if (value[0] === '0') return false;

  const digits = [...value].map(Number);
  let oddSum = 0;
  for (let i = 0; i < 9; i += 2) oddSum += digits[i];
  let evenSum = 0;
  for (let i = 1; i < 8; i += 2) evenSum += digits[i];

  const tenth = (oddSum * 7 - evenSum) % 10;
  if (tenth !== digits[9]) return false;

  const eleventh = digits.slice(0, 10).reduce((a, b) => a + b, 0) % 10;
  return eleventh === digits[10];
}

/**
 * Turkish plate — province code must be 01-81.
 *
 * Tri-state: too-short input returns `null`, not false, so a partial match keeps its
 * pattern score.
 */
export function validateTrLicensePlate(
  text: string,
  config: Record<string, unknown>,
): ValidationResult {
  const value = sanitizeValue(text, pairsFrom(config));
  if (value.length >= 3) {
    const province = value.slice(0, 2);
    if (/^\d+$/.test(province)) {
      const code = Number(province);
      return code >= 1 && code <= 81;
    }
  }
  return null;
}

/**
 * UK driving licence — the DVLA check-digit algorithm is not public, so this can only
 * reject clearly-invalid input. A well-formed licence returns `null`, never `true`.
 */
export function validateUkDrivingLicence(text: string): ValidationResult {
  const value = text.toUpperCase();
  if (value.slice(0, 5) === '99999') return false;
  // Surname field: letters, right-padded with 9s.
  if (!/^[A-Z]+9*$/.test(value.slice(0, 5))) return false;
  return null;
}

/**
 * UK vehicle registration — only the current (2001+) format carries a checkable age
 * identifier. Prefix and suffix formats return `null`.
 */
export function validateUkVehicleRegistration(
  text: string,
  config: Record<string, unknown>,
): ValidationResult {
  const value = sanitizeValue(text, pairsFrom(config));
  if (value.length === 7 && /^[A-Za-z]{2}$/.test(value.slice(0, 2))) {
    const ageId = value.slice(2, 4);
    if (/^\d+$/.test(ageId)) {
      const n = Number(ageId);
      // 02-29 = March registrations, 51-79 = September.
      return (n >= 2 && n <= 29) || (n >= 51 && n <= 79);
    }
  }
  return null;
}

/** NPI — Luhn over the number prefixed with the 80840 issuer identifier. */
export function validateUsNpi(text: string, config: Record<string, unknown>): ValidationResult {
  const value = sanitizeValue(text, pairsFrom(config));
  return luhn('80840' + value);
}

/** NPI invalidation — a body of all-identical digits is not a real NPI. */
export function invalidateUsNpi(text: string, config: Record<string, unknown>): ValidationResult {
  const value = sanitizeValue(text, pairsFrom(config));
  if (!value) return false;
  const body = value.length > 1 ? value.slice(0, -1) : value;
  return body.length > 0 && new Set(body).size === 1;
}

/**
 * US medical licence (DEA number).
 *
 * Presidio calls this `__luhn_checksum`, but it is not Luhn -- it is the DEA scheme:
 * skip the two-letter registrant prefix by *position* (`sanitized_value[2:]`, not by
 * stripping non-digits), then require
 *
 *     2 * (2nd + 4th + 6th digit) + (1st + 3rd + 5th) - check == 0 (mod 10)
 *
 * Routing this through the shared `luhn()` helper fails on every DEA number with a
 * letter prefix, because `luhn()` strips letters instead of skipping two characters,
 * which shifts every digit's parity.
 */
export function validateMedicalLicense(
  text: string,
  config: Record<string, unknown>,
): ValidationResult {
  const value = sanitizeValue(text, pairsFrom(config));
  const body = value.slice(2);
  if (body.length < 2 || !/^\d+$/.test(body)) return false;

  const digits = [...body].map(Number);
  const check = digits.pop() as number;

  let evenSum = 0;
  for (let i = digits.length - 1; i >= 0; i -= 2) evenSum += digits[i];
  let oddSum = 0;
  for (let i = digits.length - 2; i >= 0; i -= 2) oddSum += digits[i];

  return (-check + 2 * evenSum + oddSum) % 10 === 0;
}
