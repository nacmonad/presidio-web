/**
 * Coverage for IBAN's `null` branch, which the extracted corpus does not reach.
 *
 * All 420 IBAN cases in fixtures/validation.json are True or False -- Presidio's own
 * suite never exercises the middle state, even though it is reachable and is the
 * branch most likely to be lost in a port (collapsing it to `false` would delete
 * valid IBANs rather than merely mis-score them).
 *
 * Expected values below were taken from the real Presidio, not reasoned about:
 *
 *   >>> IbanRecognizer().validate_result("AL47212110090000000235698741")  -> True
 *   >>> IbanRecognizer().validate_result("al47212110090000000235698741")  -> None
 *   >>> IbanRecognizer().validate_result("Al47212110090000000235698741")  -> None
 *
 * The mechanism: the per-country format regex is compiled with DOTALL|MULTILINE (24)
 * and deliberately *not* IGNORECASE, so its literal `(AL)` cannot match lowercase
 * input. The checksum still passes, so Presidio declines to rule either way.
 */

import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { validateIban } from './iban.js';
import { mod97 } from '../checksums.js';

const VALID = 'AL47212110090000000235698741';

test('canonical uppercase IBAN validates true', () => {
  assert.equal(validateIban(VALID, {}), true);
});

test('lowercase IBAN with a valid checksum is null, not false', () => {
  assert.equal(validateIban(VALID.toLowerCase(), {}), null);
});

test('mixed-case IBAN with a valid checksum is null, not false', () => {
  assert.equal(validateIban('Al47212110090000000235698741', {}), null);
});

test('a broken checksum is false regardless of casing', () => {
  assert.equal(validateIban('AL47212110090000000235698742', {}), false);
  assert.equal(validateIban('al47212110090000000235698742', {}), false);
});

test('separators are stripped before checksumming', () => {
  assert.equal(validateIban('AL47 2121 1009 0000 0002 3569 8741', {}), true);
  assert.equal(validateIban('AL47-2121-1009-0000-0002-3569-8741', {}), true);
});

test('mod97 stays exact well past Number.MAX_SAFE_INTEGER', () => {
  // 46 digits, the longest the corpus produces. Number() would return 43 here.
  const numeric = '1021121100900000002356987412110'.padEnd(46, '7');
  let expected = 0;
  for (const ch of numeric) expected = (expected * 10 + Number(ch)) % 97;
  assert.equal(mod97(numeric), expected);
  assert.equal(mod97(numeric), Number(BigInt(numeric) % 97n));
});
