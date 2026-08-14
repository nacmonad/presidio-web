/**
 * Covers what the 329-case corpus does not.
 *
 * The corpus verifies IBAN detection broadly, but it barely exercises the mechanism that
 * makes `IbanRecognizer` override `analyze()` in the first place. Measured against it:
 *
 *   winning group 3 (no trimming)   156 results
 *   winning group 2 (trims a tail)    2 results
 *   winning group 1                   0 results
 *
 * Replacing the whole group-fallback loop with "validate the full match only" costs just
 * 2 of 329 cases — so a naive port scores 327/329 and looks fine. These tests close that
 * gap. Every expectation below was taken from real Presidio, not derived from the port.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IbanRecognizer } from './iban-recognizer.js';

const recognizer = new IbanRecognizer();

const spans = (text: string, flags?: number): [number, number, number, string][] =>
  recognizer
    .analyze(text, ['IBAN_CODE'], flags)
    .map((r) => [r.start, r.end, r.score, text.slice(r.start, r.end)]);

/**
 * Group 1 is the narrowest fallback and the corpus never reaches it. A 28-character IBAN
 * saturates group 1 (`{2,6}` groups of four), leaving group 2 to swallow a following
 * 4-character token and group 3 a 2-character one — so both wider candidates must fail
 * validation before the bare IBAN is accepted.
 */
test('falls back through all three groups to trim two trailing tokens', () => {
  assert.deepEqual(spans('HU42117730161111101800000000 ABCD EF'), [
    [0, 28, 1, 'HU42117730161111101800000000'],
  ]);
});

test('trims a single trailing token', () => {
  assert.deepEqual(spans('HU42117730161111101800000000 ABCD'), [
    [0, 28, 1, 'HU42117730161111101800000000'],
  ]);
});

test('leaves a clean IBAN untrimmed', () => {
  assert.deepEqual(spans('HU42117730161111101800000000'), [
    [0, 28, 1, 'HU42117730161111101800000000'],
  ]);
});

/**
 * The corpus contains no result scored below 1.0, so the tri-state `null` branch — keep
 * the base score, express no opinion — is never observed through `analyze`. It is
 * unreachable with the default flags, because the outer pattern requires `[A-Z]` and
 * IbanRecognizer compiles with DOTALL|MULTILINE and deliberately without IGNORECASE. A
 * caller passing 26 reaches it, and Presidio then returns 0.5 rather than dropping or
 * promoting the finding.
 */
test('a lowercase IBAN under IGNORECASE keeps the base score, not 0 or 1', () => {
  assert.deepEqual(spans('al47212110090000000235698741', 26), [
    [0, 28, 0.5, 'al47212110090000000235698741'],
  ]);
});

test('the same IBAN uppercased is promoted to 1.0', () => {
  assert.deepEqual(spans('AL47212110090000000235698741', 26), [
    [0, 28, 1, 'AL47212110090000000235698741'],
  ]);
});

test('default flags do not match a lowercase IBAN at all', () => {
  assert.deepEqual(spans('al47212110090000000235698741'), []);
});

/**
 * `IbanRecognizer.__analyze_patterns` is a copy of `PatternRecognizer.__analyze_patterns`
 * that omits its final `description.score = pattern_result.score`. The result therefore
 * reports 1.0 while its own explanation still says 0.5. Reproduced deliberately; pinned so
 * a later "cleanup" that syncs them shows up as a test failure rather than silent drift.
 */
test('the explanation keeps the pre-validation score, unlike PatternRecognizer', () => {
  const [result] = recognizer.analyze('HU42117730161111101800000000', ['IBAN_CODE']);
  assert.equal(result.score, 1);
  assert.equal(result.analysisExplanation?.score, 0.5);
  assert.equal(result.analysisExplanation?.originalScore, 0.5);
  assert.equal(result.analysisExplanation?.validationResult, true);
});

test('a checksum failure yields no result rather than a zero-scored one', () => {
  assert.deepEqual(spans('AD12 0001 2030 2003 5910 0101'), []);
});
