/**
 * Pins the leniency behaviour libphonenumber-js does not provide on its own.
 *
 * Unlike the IBAN corpus, the phone corpus genuinely discriminates: dropping the
 * `nationalPrefixPresentIfRequired` check costs 5 cases, and reading its flag from the
 * numbering plan instead of the matching format costs another 7. Both were real failures
 * during the port. These tests keep the two apart so a regression names itself.
 *
 * Expectations come from python-phonenumbers 9.0.36 via Presidio, not from this port.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PhoneRecognizer, ZaPhoneNumberRecognizer } from './phone-recognizer.js';

const spans = (recognizer: PhoneRecognizer, text: string): [number, number][] =>
  recognizer.analyze(text).map((r) => [r.start, r.end]);

const forRegions = (regions: string[], leniency = 1): PhoneRecognizer =>
  new PhoneRecognizer({ supportedRegions: regions, leniency });

/**
 * The Philippines requires its "0" national prefix, so a bare national number is not a
 * match. libphonenumber-js's VALID leniency omits this check entirely ("Skipped for
 * simplicity"), which made all four of these accept before it was added back.
 */
test('a national number missing a required national prefix is rejected', () => {
  const ph = forRegions(['PH']);
  assert.deepEqual(spans(ph, '9171234567'), []);
  assert.deepEqual(spans(ph, '917 123 4567'), []);
  assert.deepEqual(spans(ph, '917-123-4567'), []);
  assert.deepEqual(spans(ph, 'Numero: 9171234567'), []);
});

test('the same number with its national prefix is accepted', () => {
  assert.deepEqual(spans(forRegions(['PH']), '09171234567'), [[0, 11]]);
});

/**
 * Turkey and the Philippines have identical numbering-plan metadata -- national prefix
 * "0", same `nationalPrefixForParsing` -- yet Presidio accepts the Turkish number without
 * a prefix and rejects the Philippine one. The difference is
 * `national_prefix_optional_when_formatting`, which is a property of the matching *format*,
 * not of the numbering plan. Reading it at plan level (as libphonenumber-js's own disabled
 * copy of this check does) cannot tell these two apart.
 */
test('a national prefix that is optional for the matching format is not required', () => {
  const tr = forRegions(['TR']);
  assert.deepEqual(spans(tr, '2121234567'), [[0, 10]]);
  assert.deepEqual(spans(tr, '532 123 45 67'), [[0, 13]]);
  assert.deepEqual(spans(tr, '532.123.45.67'), [[0, 13]]);
});

test('an internationally formatted number needs no national prefix', () => {
  assert.deepEqual(spans(forRegions(['US']), 'call +972 52 555 2606 today'), [[5, 21]]);
});

test('a bare local fragment is not matched as a foreign landline', () => {
  // "5552606" parses as a valid German landline, but German writes its "0" prefix, so
  // Presidio rejects it and keeps only the number that has one.
  assert.deepEqual(spans(forRegions(['US', 'GB', 'DE', 'FR', 'IL', 'IN', 'CA', 'BR']), 'try one of these phones 052 5552606 074-7111234'), [
    [36, 47],
  ]);
});

test('the same span found under several regions is returned once', () => {
  const many = forRegions(['US', 'GB', 'DE', 'FR', 'IL', 'IN', 'CA', 'BR']);
  assert.deepEqual(spans(many, 'my number is 074-7111234'), [[13, 24]]);
});

/**
 * Leniency 2 and 3 exist in libphonenumber-js's Leniency.js but its PhoneNumberMatcher
 * constructor rejects them. Failing loudly is the point: a silent downgrade to VALID would
 * return more matches than Presidio does, with nothing to indicate why.
 */
test('unsupported leniency levels throw rather than silently downgrading', () => {
  for (const leniency of [2, 3]) {
    assert.throws(() => forRegions(['US'], leniency).analyze('(415) 555-0132'), /not supported/);
  }
});

test('leniency 0 (POSSIBLE) is supported', () => {
  assert.deepEqual(spans(forRegions(['US'], 0), 'My US number is (415) 555-0132.'), [[16, 30]]);
});

const za = (classification: 'mobile' | 'telephone'): ZaPhoneNumberRecognizer =>
  new ZaPhoneNumberRecognizer({ supportedEntity: 'ZA_TEST', targetClassification: classification });

test('South African numbers are split by line type', () => {
  assert.deepEqual(spans(za('mobile'), '082 123 4567'), [[0, 12]]);
  assert.deepEqual(spans(za('telephone'), '082 123 4567'), []);

  assert.deepEqual(spans(za('telephone'), '021 123 4567'), [[0, 12]]);
  assert.deepEqual(spans(za('mobile'), '021 123 4567'), []);
});

test('a non-ZA number is dropped even when the region matches the search', () => {
  assert.deepEqual(spans(za('mobile'), '+1 415 555 0132'), []);
});
