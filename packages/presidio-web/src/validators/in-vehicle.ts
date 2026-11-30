/** India vehicle registration — RTO district lookup, no checksum. */

import { sanitizeValue, type ValidationResult } from '../types.js';
import {
  stateRtoDistrictMap,
  twoFactorRegistrationPrefix,
  diplomaticCodes,
  foreignMissionCodes,
} from './in-vehicle-data.js';

/**
 * Returns `true` or `null`, never `false`: Presidio initialises the result to None and
 * only ever promotes it, so an unrecognised plate keeps its pattern score.
 *
 * The nesting is mirrored literally from `__check_vehicle_registration`: upstream's
 * diplomatic/foreign-mission loop sits *inside* `first_two_char in
 * two_factor_registration_prefix`, where every entry is a 2-letter alphabetic state/UT
 * code. Consequently `vehiclePrefix` always begins with two letters (or is empty) and
 * never satisfies `isnumeric()` — the diplomatic loop is dead code upstream
 * (see `docs/upstream-findings.md` §7). Plates such as `"884UN270"` and `"KA80CD1234"`
 * therefore keep their pattern score (`0.4` / `0.5`) rather than promoting to `1.0`.
 * The corpus's nine plates never reach this branch; `in-vehicle.test.ts` pins it.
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

    // Upstream bug (docs/upstream-findings.md §7): this loop lives inside the state-prefix
    // guard, where `value` starts with two letters, so `vehiclePrefix` can never be all
    // digits. Mirrored verbatim so parity holds if upstream ever changes the prefix table.
    for (const code of diplomaticCodes) {
      if (!value.includes(code)) continue;
      const vehiclePrefix = value.slice(0, value.indexOf(code));
      if (!/^\d+$/.test(vehiclePrefix)) continue;
      const n = Number(vehiclePrefix);
      if ((n >= 1 && n <= 80) || foreignMissionCodes.includes(n)) return true;
    }
  }
  return null;
}
