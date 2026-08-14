/**
 * Pins the two things the differential corpus cannot check on its own: that the keyword
 * rule matches Presidio's exactly, and that reconstructed character offsets are real
 * offsets into the source text. Both are silent failures otherwise -- wrong offsets do
 * not throw, they just make the enhancer look at the wrong token.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { enhanceUsingContext } from '../context-enhancer.js';
import { buildKeywords } from './lemmatizer.js';
import { isSpacyStopword } from './stopwords.js';
import { WinkLemmatizer } from './wink.js';

const never = (): boolean => false;

/** Scores are float sums: 0.3 + 0.35 lands on 0.6499999999999999. */
const scoreIs = (actual: number, expected: number): void =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `score ${actual}, expected ${expected}`);

test('buildKeywords lowercases, splits on colon and keeps duplicates', () => {
  assert.deepEqual(buildKeywords(['SSN:123', 'Card', 'card'], never, never), ['ssn', '123', 'card', 'card']);
});

test('buildKeywords drops stopwords, punctuation, -PRON- and be', () => {
  const lemmas = ['the', ':', '-PRON-', 'be', 'card'];
  const isStop = (lemma: string): boolean => lemma === 'the';
  const isPunct = (lemma: string): boolean => lemma === ':';
  assert.deepEqual(buildKeywords(lemmas, isStop, isPunct), ['card']);
});

test('buildKeywords filters on the original lemma, not the lowercased one', () => {
  // Presidio tests `k != "-PRON-"` before lowercasing, so a lowercase "-pron-" survives.
  assert.deepEqual(buildKeywords(['-pron-'], never, never), ['-pron-']);
});

test('token offsets index back into the source text', () => {
  const text = '  Credit card:\t4095-2609-9393-4932\n  phone 425 8829090';
  const { tokens, tokensIndices } = new WinkLemmatizer().process(text);
  assert.equal(tokens.length, tokensIndices.length);
  for (let i = 0; i < tokens.length; i++) {
    assert.equal(text.slice(tokensIndices[i], tokensIndices[i] + tokens[i].length), tokens[i]);
  }
});

test('offsets are non-decreasing', () => {
  const { tokensIndices } = new WinkLemmatizer().process('a a a aa a');
  for (let i = 1; i < tokensIndices.length; i++) {
    assert.ok(tokensIndices[i] >= tokensIndices[i - 1]);
  }
});

/**
 * wink stems "routing" to "rout", which loses AbaRoutingRecognizer's context word.
 * The surface-form extension is the only reason stage 4b matches Presidio here, so it is
 * pinned in both directions -- a regression in either would otherwise pass silently.
 */
test('surface forms recover a context word wink stems away', () => {
  const text = 'routing number is: 101205681';
  const result = { entityType: 'ABA', start: 19, end: 28, score: 0.3 };

  const withSurfaces = new WinkLemmatizer({ includeSurfaceForms: true }).process(text);
  const without = new WinkLemmatizer({ includeSurfaceForms: false }).process(text);

  assert.equal(without.lemmas[0], 'rout');
  scoreIs(enhanceUsingContext([result], without, [{ context: ['routing'] }])[0].score, 0.3);
  scoreIs(enhanceUsingContext([result], withSurfaces, [{ context: ['routing'] }])[0].score, 0.65);
});

/**
 * wink lemmatizes the German "plz" to "please" and then flags that as a stopword, which
 * drops the token from keywords entirely -- surface form included. spaCy's list, applied
 * per string, keeps it. Pinned because it is the whole justification for shipping the
 * generated table instead of using wink's flag.
 */
test("spaCy's stopword list keeps a context word wink's flag discards", () => {
  const text = 'the plz is 12345';
  const result = { entityType: 'PLZ', start: 12, end: 17, score: 0.3 };

  const winkList = new WinkLemmatizer({ useSpacyStopwords: false }).process(text);
  const spacyList = new WinkLemmatizer({ useSpacyStopwords: true }).process(text);

  assert.equal(winkList.lemmas[1], 'please');
  scoreIs(enhanceUsingContext([result], winkList, [{ context: ['plz'] }])[0].score, 0.3);
  scoreIs(enhanceUsingContext([result], spacyList, [{ context: ['plz'] }])[0].score, 0.65);
});

test('isSpacyStopword reproduces Lexeme.is_stop, which is case-insensitive', () => {
  assert.equal(isSpacyStopword('The'), true);
  assert.equal(isSpacyStopword('THE'), true);
  assert.equal(isSpacyStopword('please'), true);
  assert.equal(isSpacyStopword('plz'), false);
  assert.equal(isSpacyStopword('routing'), false);
});

test('a surface form shares its token budget slot rather than consuming another', () => {
  // 'routing' sits exactly at the edge of the default budget: five words back plus the
  // entity's own token. 'cards' has a lemma and a surface form that differ, so if the pair
  // consumed two slots instead of one, 'routing' would fall outside the window.
  //                     routing cards beta gamma delta 101205681
  const artifacts = {
    tokens: ['routing', 'cards', 'beta', 'gamma', 'delta', '101205681'],
    tokensIndices: [0, 8, 14, 19, 25, 31],
    lemmas: ['rout', 'card', 'beta', 'gamma', 'delta', '101205681'],
    keywords: ['rout', 'routing', 'card', 'cards', 'beta', 'gamma', 'delta', '101205681'],
    surfaces: ['routing', 'cards', 'beta', 'gamma', 'delta', '101205681'],
  };
  const result = { entityType: 'ABA', start: 31, end: 40, score: 0.3 };
  scoreIs(enhanceUsingContext([result], artifacts, [{ context: ['routing'] }])[0].score, 0.65);
});

test('artifacts without surfaces behave exactly as Presidio does', () => {
  const artifacts = {
    tokens: ['routing', '101205681'],
    tokensIndices: [0, 8],
    lemmas: ['rout', '101205681'],
    keywords: ['rout', '101205681'],
  };
  const result = { entityType: 'ABA', start: 8, end: 17, score: 0.3 };
  scoreIs(enhanceUsingContext([result], artifacts, [{ context: ['routing'] }])[0].score, 0.3);
});
