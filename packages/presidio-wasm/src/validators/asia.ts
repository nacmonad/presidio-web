/** Indian, Korean and Singaporean identifier checks. */

import { sanitizeValue, type ValidationResult } from '../types.js';
import { weightedSum } from '../checksums.js';

const DEFAULT_PAIRS: [string, string][] = [['-', ''], [' ', '']];

function pairsFrom(config: Record<string, unknown>): [string, string][] {
  return (config.replacement_pairs as [string, string][]) ?? DEFAULT_PAIRS;
}

// ---------------------------------------------------------------- India

/** PAN within a GSTIN: at least 3 letters in the first 5, then 4 digits, then a letter. */
function validatePanFormat(pan: string): boolean {
  if (pan.length !== 10) return false;
  const letters = [...pan.slice(0, 5)].filter((c) => /[A-Za-z]/.test(c)).length;
  if (letters < 3) return false;
  if (!/^\d{4}$/.test(pan.slice(5, 9))) return false;
  return /[A-Za-z]/.test(pan[9]);
}

/** GSTIN — 15 chars: state code, PAN, registration number, literal 'Z', checksum char. */
export function validateInGstin(text: string, config: Record<string, unknown>): ValidationResult {
  const gstin = sanitizeValue(text, pairsFrom(config));
  if (gstin.length !== 15) return false;

  const stateCode = gstin.slice(0, 2);
  if (!/^\d{2}$/.test(stateCode)) return false;
  const state = Number(stateCode);
  if (state < 1 || state > 37) return false;

  if (!validatePanFormat(gstin.slice(2, 12))) return false;
  if (!/^[a-zA-Z0-9]$/.test(gstin[12])) return false;
  if (gstin[13] !== 'Z') return false;
  return /^[a-zA-Z0-9]$/.test(gstin[14]);
}

// ---------------------------------------------------------------- Korea

/** BRN — 10 digits; the 9th digit contributes its product *and* that product's tens. */
export function validateKrBrn(text: string, config: Record<string, unknown>): ValidationResult {
  const value = sanitizeValue(text, pairsFrom(config));
  if (value.length !== 10 || !/^\d+$/.test(value)) return false;

  const digits = [...value].map(Number);
  const keys = [1, 3, 7, 1, 3, 7, 1, 3, 5];
  let total = 0;
  for (let i = 0; i < 8; i++) total += digits[i] * keys[i];

  const lastProduct = digits[8] * keys[8];
  total += Math.floor(lastProduct / 10) + lastProduct;

  return (10 - (total % 10)) % 10 === digits[9];
}

/** Shared RRN/FRN weighted sum: weights 2..9 then 2..5 over the first 12 digits. */
function krComputeChecksum(value: string): number {
  const weights = [2, 3, 4, 5, 6, 7, 8, 9, 2, 3, 4, 5];
  return weightedSum([...value.slice(0, 12)].map(Number), weights);
}

function krRegionCodeValid(value: string): boolean {
  const code = Number(value.slice(7, 9));
  return code >= 0 && code <= 95;
}

/**
 * RRN — 13 digits.
 *
 * Tri-state on purpose: the checksum only applies to RRNs issued before October 2020,
 * so a failure returns `null` rather than false. Newer numbers carry no check digit and
 * must not be deleted.
 */
export function validateKrRrn(text: string, config: Record<string, unknown>): ValidationResult {
  const value = sanitizeValue(text, pairsFrom(config));
  if (value.length !== 13 || !/^\d+$/.test(value)) return false;

  const checksum = (11 - (krComputeChecksum(value) % 11)) % 10;
  if (krRegionCodeValid(value) && checksum === Number(value[12])) return true;
  return null;
}

/** FRN — as RRN but the checksum constant is 13, not 11. Same tri-state rationale. */
export function validateKrFrn(text: string, config: Record<string, unknown>): ValidationResult {
  const value = sanitizeValue(text, pairsFrom(config));
  if (value.length !== 13 || !/^\d+$/.test(value)) return false;

  const checksum = (13 - (krComputeChecksum(value) % 11)) % 10;
  if (krRegionCodeValid(value) && checksum === Number(value[12])) return true;
  return null;
}

const KR_LICENCE_REGIONS = new Set([
  '11', '12', '13', '14', '15', '16', '17', '18', '19', '20',
  '21', '22', '23', '24', '25', '26', '28',
]);

/** Driving licence — 12 digits with a known region prefix. No checksum. */
export function validateKrDriverLicense(
  text: string,
  config: Record<string, unknown>,
): ValidationResult {
  const value = sanitizeValue(text, pairsFrom(config));
  if (value.length !== 12 || !/^\d+$/.test(value)) return false;
  return KR_LICENCE_REGIONS.has(value.slice(0, 2));
}

// ------------------------------------------------------------ Singapore

const UEN_A_WEIGHT = [10, 4, 9, 3, 8, 2, 7, 1];
const UEN_A_ALPHABET = 'XMKECAWLJDB';
const UEN_B_WEIGHT = [10, 8, 6, 4, 9, 7, 5, 3, 1];
const UEN_B_ALPHABET = 'ZKCMDNERGWH';
const UEN_C_WEIGHT = [4, 3, 5, 3, 10, 2, 2, 5, 7];
const UEN_C_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWX0123456789';
const UEN_C_PREFIX = ['R', 'S', 'T'];
const UEN_C_ENTITY_TYPE = [
  'CC', 'CD', 'CH', 'CL', 'CM', 'CP', 'CS', 'CX', 'DP', 'FB', 'FC', 'FM', 'FN', 'GA',
  'GB', 'GS', 'HC', 'HS', 'LL', 'LP', 'MB', 'MC', 'MD', 'MH', 'MM', 'MQ', 'NB', 'NR',
  'PA', 'PB', 'PF', 'RF', 'RP', 'SM', 'SS', 'TC', 'TU', 'VH', 'XL',
];

/**
 * UEN — three formats distinguished by length and whether the first char is a letter.
 *
 * Uppercased first: the check letters are defined in upper case but the pattern matches
 * case-insensitively, so a valid lowercase UEN would otherwise be rejected.
 */
export function validateSgUen(text: string): ValidationResult {
  const uen = text.toUpperCase();

  if (uen.length === 9) {
    const sum = weightedSum([...uen.slice(0, 8)].map(Number), UEN_A_WEIGHT);
    return uen[uen.length - 1] === UEN_A_ALPHABET[sum % 11];
  }

  if (uen.length === 10 && /[A-Z]/.test(uen[0])) {
    // Format C
    if (!UEN_C_PREFIX.includes(uen[0])) return false;
    if (!UEN_C_ENTITY_TYPE.includes(uen.slice(3, 5))) return false;
    let sum = 0;
    for (let i = 0; i < UEN_C_WEIGHT.length && i < uen.length - 1; i++) {
      sum += UEN_C_ALPHABET.indexOf(uen[i]) * UEN_C_WEIGHT[i];
    }
    // Note the -5 offset, and that the modulus is 11 while the alphabet is 32 long.
    return uen[uen.length - 1] === UEN_C_ALPHABET[(((sum - 5) % 11) + 11) % 11];
  }

  if (uen.length === 10) {
    // Format B: leading 4 digits are the registration year.
    const year = Number(uen.slice(0, 4));
    if (year > new Date().getFullYear()) return false;
    const sum = weightedSum([...uen.slice(0, 9)].map(Number), UEN_B_WEIGHT);
    return uen[uen.length - 1] === UEN_B_ALPHABET[sum % 11];
  }

  return false;
}

// --------------------------------------------------------- South Africa

const ZA_LEGACY_PREFIXES = ['CK', 'K', 'T', 'W', 'B', 'M', 'N', 'NR'];

/** Company registration — modern YYYY/NNNNNN/TT or legacy PREFIX+YYYY/NNNNNN. */
export function validateZaCompanyRegistration(text: string): ValidationResult {
  const value = text.toUpperCase();
  const parts = value.split('/');
  const thisYear = new Date().getFullYear();

  if (parts.length === 3 && /^\d+$/.test(parts[0])) {
    const [year, sequence, type] = parts;
    if (!/^\d+$/.test(sequence) || !/^\d+$/.test(type)) return false;
    if (year.length !== 4 || sequence.length !== 6 || type.length !== 2) return false;
    const y = Number(year);
    return y >= 1800 && y <= thisYear;
  }

  if (parts.length === 2) {
    const slash = value.indexOf('/');
    const prefix = value.slice(0, slash);
    const sequence = value.slice(slash + 1);
    if (!/^\d+$/.test(sequence) || sequence.length !== 6) return false;
    // Longest prefix first, so "NR" is tried before "N".
    for (const legacy of [...ZA_LEGACY_PREFIXES].sort((a, b) => b.length - a.length)) {
      if (prefix.startsWith(legacy)) {
        const yearPart = prefix.slice(legacy.length);
        if (yearPart.length === 4 && /^\d+$/.test(yearPart)) {
          const y = Number(yearPart);
          return y >= 1800 && y <= thisYear;
        }
      }
    }
    return false;
  }

  return false;
}
