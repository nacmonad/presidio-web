/**
 * IBAN validation — ISO 13616 format check plus the ISO 7064 MOD 97-10 checksum.
 *
 * The largest validator in the corpus (420 of 2,175 stage-2 cases) and the clearest
 * illustration of why the tri-state matters:
 *
 *   checksum fails                        -> false  (drop the finding)
 *   checksum passes, format matches       -> true   (promote to 1.0)
 *   checksum passes, matches only upcased -> null   (no opinion; keep base score)
 *
 * That last branch is a deliberate hedge for lowercase input like "al47...": the number
 * is arithmetically valid but not canonically formatted, so Presidio declines to rule
 * either way. Collapsing it to false would delete real IBANs.
 */

import { mod97 } from '../checksums.js';
import { translate } from '../regex/translate.js';
import { sanitizeValue, type ValidationResult } from '../types.js';
import { BOS, EOS, regexPerCountry } from './iban-patterns.js';

const DEFAULT_REPLACEMENT_PAIRS: [string, string][] = [
  ['-', ''],
  [' ', ''],
];

/** Python's LETTERS table: '0'-'9' -> 0..9, 'A'-'Z' -> 10..35. */
function toNumeric(iban: string): string | null {
  let out = '';
  for (const ch of iban) {
    const code = ch.charCodeAt(0);
    if (code >= 48 && code <= 57) {
      out += String(code - 48);
    } else if (code >= 65 && code <= 90) {
      out += String(code - 65 + 10);
    } else {
      // Anything else cannot be translated; Python's str.translate would leave it in
      // place and int() would then raise ValueError, which validate_result maps to false.
      return null;
    }
  }
  return out;
}

/**
 * Reproduce `__generate_iban_check_digits`: zero the check digits, rotate the first
 * four characters to the end, convert to digits, then 98 - (n mod 97).
 */
function generateCheckDigits(iban: string): string | null {
  const transformed = (iban.slice(0, 2) + '00' + iban.slice(4)).toUpperCase();
  const rotated = transformed.slice(4) + transformed.slice(0, 4);
  const numeric = toNumeric(rotated);
  if (numeric === null) return null;

  // Running remainder, not one big integer. The numeric form reaches 46 digits, far
  // past Number.MAX_SAFE_INTEGER (16 digits) -- Number() agrees with Python on only
  // 17 of 420 corpus IBANs. Here every intermediate stays under 970.
  const checkDigits = 98 - mod97(numeric);
  return String(checkDigits).padStart(2, '0');
}

const formatCache = new Map<string, RegExp | null>();

function formatRegexFor(countryCode: string, anchored: boolean): RegExp | null {
  const key = `${countryCode}:${anchored}`;
  const cached = formatCache.get(key);
  if (cached !== undefined) return cached;

  const countryRegex = regexPerCountry[countryCode];
  let compiled: RegExp | null = null;
  if (countryRegex) {
    const source = anchored ? BOS + countryRegex + EOS : countryRegex;
    // Presidio passes re.DOTALL | re.MULTILINE (24) here, not its usual 26 -- no
    // IGNORECASE, which is exactly what makes the lowercase case fall to null.
    compiled = translate(source, 24).regex;
  }
  formatCache.set(key, compiled);
  return compiled;
}

function isValidFormat(iban: string, anchored: boolean): boolean {
  const regex = formatRegexFor(iban.slice(0, 2), anchored);
  if (!regex) return false;
  // Python's re.match anchors at the start only; JS `g` + lastIndex would not.
  regex.lastIndex = 0;
  const match = regex.exec(iban);
  return match !== null && match.index === 0;
}

export function validateIban(text: string, config: Record<string, unknown>): ValidationResult {
  const pairs = (config.replacement_pairs as [string, string][]) ?? DEFAULT_REPLACEMENT_PAIRS;
  const iban = sanitizeValue(text, pairs);

  // BOSEOS is () when exact_match is false, which disables the anchors.
  const anchored = config.exact_match !== false;

  const checkDigits = generateCheckDigits(iban);
  if (checkDigits === null) return false; // Python: ValueError -> false
  if (checkDigits !== iban.slice(2, 4)) return false;

  if (isValidFormat(iban, anchored)) return true;
  if (isValidFormat(iban.toUpperCase(), anchored)) return null;
  return false;
}
