/** India vehicle registration — RTO district lookup, no checksum. */

import { sanitizeValue, type ValidationResult } from '../types.js';
import {
  stateRtoDistrictMap,
  twoFactorRegistrationPrefix,
  diplomaticCodes,
} from './in-vehicle-data.js';

/**
 * Returns `true` or `null`, never `false`: Presidio initialises the result to None and
 * only ever promotes it, so an unrecognised plate keeps its pattern score.
 */
export function validateInVehicleRegistration(
  text: string,
  config: Record<string, unknown>,
): ValidationResult {
  const pairs = (config.replacement_pairs as [string, string][]) ?? [
    ['-', ''], [' ', ''], [':', ''],
  ];
  const value = sanitizeValue(text, pairs);
  if (value.length < 8) return null;

  const prefix = value.slice(0, 2).toUpperCase();
  if (twoFactorRegistrationPrefix.includes(prefix)) {
    if (/\d/.test(value[2])) {
      const districtCode = /\d/.test(value[3]) ? value.slice(2, 4) : value.slice(2, 3);
      const registrationDigits = value.slice(-4);
      if (/^\d+$/.test(registrationDigits)) {
        const n = Number(registrationDigits);
        if (n > 0 && n <= 9999) {
          const districts = stateRtoDistrictMap[prefix] ?? [];
          // Some states store single-digit district codes ("1".."9") while a modern
          // plate zero-pads them ("DL01"), so try the unpadded form too.
          if (
            districtCode &&
            (districts.includes(districtCode) || districts.includes(String(Number(districtCode))))
          ) {
            return true;
          }
        }
      }
    }
  }

  for (const code of diplomaticCodes) {
    if (value.includes(code)) return true;
  }
  return null;
}
