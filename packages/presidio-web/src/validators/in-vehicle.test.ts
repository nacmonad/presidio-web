/** The corpus's nine plates never reach the diplomatic branch, so `validation-diff`
 *  cannot tell whether it exists. Expectations are what Presidio 760d6c83ae returns. */

import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { validateInVehicleRegistration } from './in-vehicle.js';

const check = (text: string): ReturnType<typeof validateInVehicleRegistration> =>
  validateInVehicleRegistration(text, {});

test('bare diplomatic/mission plates are no state prefix, so they stay at their pattern score', () => {
  for (const s of ['884UN270', '99CD1234', '77CD1234', '0CD12345']) {
    assert.equal(check(s), null, s);
  }
});

test('a plate with a valid state and RTO district confirms via the district branch', () => {
  assert.equal(check('DL12CD1234'), true);
});

test('a state prefix with a non-district number stays null — the diplomatic branch is dead upstream', () => {
  // Even valid diplomatic/mission numbers (80, 84) behind a state prefix fail
  // `vehicle_prefix.isnumeric()` because the 2-letter state prefix precedes the code.
  for (const s of ['KA80CD1234', 'DL84CD1234', 'DL40CD1234', 'KA81CD1234', 'CDDL12CD1']) {
    assert.equal(check(s), null, s);
  }
});

test('the plate must be at least eight characters', () => {
  // "DL1CD1234" confirms via the district branch; drop one character and it is skipped.
  assert.equal(check('DL1CD123'), null);
  assert.equal(check('DL1CD1234'), true);
});
