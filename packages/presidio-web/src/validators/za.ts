/** South African identifier checks. */

import { sanitizeValue, type ValidationResult } from '../types.js';

const DEFAULT_PAIRS: [string, string][] = [['-', ''], [' ', '']];

function pairsFrom(config: Record<string, unknown>): [string, string][] {
  return (config.replacement_pairs as [string, string][]) ?? DEFAULT_PAIRS;
}

/**
 * Luhn as ZaIdNumberRecognizer computes it: forward iteration with
 * `parity = length % 2`, doubling where `index % 2 === parity`.
 *
 * Equivalent to the shared `luhn()` for odd-length input but kept in the original
 * form -- the two differ for even-length input, and reusing the shared helper here
 * would be a silent behavioural bet.
 */
function zaLuhn(value: string): boolean {
  const digits = [...value].map(Number);
  const parity = digits.length % 2;
  let checksum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits[i];
    if (i % 2 === parity) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    checksum += d;
  }
  return checksum % 10 === 0;
}

/**
 * TIME-DEPENDENT. Presidio resolves the century with `date.today().year % 100` as the
 * pivot and rejects birth dates in the future, so this validator's answer changes as
 * the clock advances -- an ID that is "not yet born" today becomes valid later, and the
 * century pivot shifts every year.
 *
 * Reproduced faithfully rather than frozen, so the port matches Presidio at any given
 * moment. It does mean the captured corpus for this recognizer has a shelf life; see
 * TODO.md.
 */
function hasValidBirthDate(datePart: string, now: Date = new Date()): boolean {
  const yearSuffix = Number(datePart.slice(0, 2));
  const month = Number(datePart.slice(2, 4));
  const day = Number(datePart.slice(4, 6));

  const pivot = now.getFullYear() % 100;
  const century = yearSuffix > pivot ? 1900 : 2000;
  const year = century + yearSuffix;

  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return false;

  const birth = new Date(Date.UTC(year, month - 1, day));
  const today = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  return birth.getTime() <= today.getTime();
}

const ALLOWED_CITIZENSHIP = new Set(['0', '1', '2']);
const ALLOWED_LEGACY_RACE = new Set(['8', '9']);

/** SA ID number — 13 digits: birth date, citizenship, legacy race digit, Luhn. */
export function validateZaIdNumber(text: string): ValidationResult {
  if (text.length !== 13 || !/^\d+$/.test(text)) return false;
  if (!hasValidBirthDate(text.slice(0, 6))) return false;
  if (!ALLOWED_CITIZENSHIP.has(text[10])) return false;
  if (!ALLOWED_LEGACY_RACE.has(text[11])) return false;
  return zaLuhn(text);
}

/** Traffic register number — 13 digits that are explicitly NOT a valid SA ID. */
export function validateZaTrafficRegisterNumber(text: string): ValidationResult {
  if (text.length !== 13 || !/^\d+$/.test(text)) return false;
  return validateZaIdNumber(text) !== true;
}

/** Licence plate — province suffix plus at least one letter in the body. */
export function validateZaLicensePlate(
  text: string,
  config: Record<string, unknown>,
): ValidationResult {
  const value = sanitizeValue(text, pairsFrom(config)).toUpperCase();
  if (value.length < 5) return false;

  const suffixes = (config.PROVINCE_SUFFIXES as string[]) ?? ZA_PROVINCE_SUFFIXES;
  const suffix = value.slice(-2);
  if (!suffixes.includes(suffix)) return false;

  const body = value.slice(0, -2);
  return body.length > 0 && /[A-Z]/.test(body);
}

/** Verbatim from ZaLicensePlateRecognizer.PROVINCE_SUFFIXES. */
export const ZA_PROVINCE_SUFFIXES = ['EC', 'FS', 'GP', 'LP', 'MP', 'NC', 'NW', 'WP', 'ZN'];

/** Driving licence — 6-10 digits then 2-5 alphanumerics, needing at least one letter. */
export function validateZaDriverLicense(text: string): ValidationResult {
  const value = text.toUpperCase();
  if (value.length < 10 || value.length > 14) return false;
  if (!/^\d{6,10}[A-Z0-9]{2,5}$/.test(value)) return false;
  return /[A-Z]/.test(value);
}

const ZA_PASSPORT_PREFIXES = new Set(['A', 'D', 'M', 'T']);

/** Passport — one of four prefixes then 8 digits. */
export function validateZaPassport(text: string): ValidationResult {
  const value = text.toUpperCase();
  if (value.length !== 9) return false;
  if (!ZA_PASSPORT_PREFIXES.has(value[0])) return false;
  return /^\d+$/.test(value.slice(1));
}

const ZA_TAX_LEADING = new Set(['0', '1', '2', '3', '9']);

/** Income tax number — 10 digits with a constrained leading digit. */
export function validateZaIncomeTaxNumber(text: string): ValidationResult {
  return text.length === 10 && /^\d+$/.test(text) && ZA_TAX_LEADING.has(text[0]);
}

/** VAT number — 10 digits starting with 4. */
export function validateZaVatNumber(text: string): ValidationResult {
  return text.length === 10 && /^\d+$/.test(text) && text.startsWith('4');
}
