/**
 * Covers the engine paths the corpus never reaches.
 *
 * `make engine-diff` runs 30 reconstructible cases with zero mismatches, but measured
 * against what they exercise, that number is thinner than it looks:
 *
 *   allFields dispatch            30
 *   caller context words          17
 *   context boost actually fires   4
 *   engine default threshold > 0   1
 *   explicit entity filter         0
 *   per-request score_threshold    0
 *   recognizer score_thresholds    0
 *   allow_list                     0
 *   ad_hoc_recognizers             0
 *
 * Everything on zero is ported but unverified by the corpus, so it is verified here
 * instead. Every expectation was produced by running Presidio directly, not by reading
 * this port's output back.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AnalyzerEngine, type AnalyzeOptions } from './analyzer-engine.js';
import { PatternRecognizer, removeDuplicates } from './pattern-recognizer.js';
import { RecognizerRegistry, type RegisteredRecognizer } from './registry.js';

const TEXT = 'My credit card 4095-2609-9393-4932 and zip 10023 and card 5555-5555-5555-4444';

const CC: [string, number, number, number] = ['CREDIT_CARD', 15, 34, 0.5];
const CC2: [string, number, number, number] = ['CREDIT_CARD', 58, 77, 0.5];
const ZIP: [string, number, number, number] = ['ZIP', 43, 48, 0.3];

function recognizer(
  entity: string,
  regex: string,
  score: number,
  context: string[] = [],
  scoreThresholds?: Record<string, number>,
): RegisteredRecognizer {
  const inner = new PatternRecognizer({
    name: `${entity}Recognizer`,
    supportedEntity: entity,
    patterns: [{ name: entity.toLowerCase(), regex, score }],
    context,
  });
  return {
    name: inner.name,
    supportedEntities: [entity],
    supportedLanguage: 'en',
    context,
    scoreThresholds,
    analyze: (text, entities, flags) => inner.analyze(text, entities, flags),
  };
}

const CARD = '\\b(?:\\d{4}[- ]){3}\\d{4}\\b';
const FIVE_DIGITS = '\\b\\d{5}\\b';

function engine(options: {
  defaultScoreThreshold?: number;
  zipThresholds?: Record<string, number>;
  context?: boolean;
} = {}): AnalyzerEngine {
  const words = options.context ?? true;
  return new AnalyzerEngine({
    registry: new RecognizerRegistry([
      recognizer('CREDIT_CARD', CARD, 0.5, words ? ['credit', 'card'] : []),
      recognizer('ZIP', FIVE_DIGITS, 0.3, words ? ['zip'] : [], options.zipThresholds),
    ]),
    defaultScoreThreshold: options.defaultScoreThreshold ?? 0,
  });
}

// The corpus's engines use NlpEngineMock, whose artifacts carry no tokens or lemmas.
const NO_LEMMAS = { tokens: [], tokensIndices: [], lemmas: [], keywords: [] };

const found = (e: AnalyzerEngine, options: AnalyzeOptions = {}): [string, number, number, number][] =>
  e
    .analyze(TEXT, 'en', { nlpArtifacts: NO_LEMMAS, ...options })
    .map((r) => [r.entityType, r.start, r.end, Math.round(r.score * 1e4) / 1e4] as [string, number, number, number])
    .sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]);

test('allFields returns every entity type', () => {
  assert.deepEqual(found(engine()), [CC, CC2, ZIP]);
});

test('an explicit entity list filters the registry', () => {
  assert.deepEqual(found(engine(), { entities: ['CREDIT_CARD'] }), [CC, CC2]);
  assert.deepEqual(found(engine(), { entities: ['ZIP'] }), [ZIP]);
});

/**
 * Upstream raises when *no* requested entity has a recognizer, rather than returning an
 * empty list. Reproduced because the difference matters: for a redaction tool, silently
 * reporting "no PII found" for a caller typo is the dangerous answer.
 */
test('an entity with no recognizer raises, but only when nothing matched', () => {
  assert.throws(() => engine().analyze(TEXT, 'en', { entities: ['UNKNOWN'] }), /No matching recognizers/);
  assert.deepEqual(found(engine(), { entities: ['ZIP', 'UNKNOWN'] }), [ZIP]);
});

test('a per-request score threshold drops everything below it', () => {
  assert.deepEqual(found(engine(), { scoreThreshold: 0.4 }), [CC, CC2]);
  assert.deepEqual(found(engine(), { scoreThreshold: 0.6 }), []);
});

test('the engine default threshold applies when the request sets none', () => {
  assert.deepEqual(found(engine({ defaultScoreThreshold: 0.4 })), [CC, CC2]);
});

test('a recognizer entity threshold beats the engine default', () => {
  assert.deepEqual(found(engine({ zipThresholds: { ZIP: 0.9 } })), [CC, CC2]);
});

test("a recognizer's own default threshold applies when the entity has none", () => {
  assert.deepEqual(found(engine({ zipThresholds: { default: 0.9 } })), [CC, CC2]);
});

test('an unrelated entity threshold falls through to the engine default', () => {
  assert.deepEqual(found(engine({ defaultScoreThreshold: 0.4, zipThresholds: { OTHER: 0.1 } })), [CC, CC2]);
});

test('a per-request threshold bypasses recognizer thresholds entirely', () => {
  // ZIP scores 0.3 against its own 0.9 threshold, but an explicit request threshold of
  // 0.2 replaces the whole resolution chain rather than layering on top of it.
  assert.deepEqual(found(engine({ zipThresholds: { ZIP: 0.9 } }), { scoreThreshold: 0.2 }), [CC, CC2, ZIP]);
});

test('an exact allow list removes results by their matched text', () => {
  assert.deepEqual(found(engine(), { allowList: ['10023'] }), [CC, CC2]);
});

test('a regex allow list matches anywhere inside the span', () => {
  assert.deepEqual(found(engine(), { allowList: ['^1'], allowListMatch: 'regex' }), [CC, CC2]);
  assert.deepEqual(found(engine(), { allowList: ['4932$', '4444$'], allowListMatch: 'regex' }), [ZIP]);
});

/**
 * Terms are joined with `|`, so an empty term would produce an empty alternative that
 * matches every span and removes all results. Upstream filters them out first.
 */
test('empty regex allow-list terms are dropped, not treated as match-anything', () => {
  assert.deepEqual(found(engine(), { allowList: ['', ''], allowListMatch: 'regex' }), [CC, CC2, ZIP]);
});

test('an unknown allow_list_match is rejected', () => {
  assert.throws(
    () => engine().analyze(TEXT, 'en', {
      nlpArtifacts: NO_LEMMAS,
      allowList: ['x'],
      allowListMatch: 'fuzzy' as 'exact',
    }),
    /must either be set to 'exact' or 'regex'/,
  );
});

test('caller context words boost a score with no lemmas available', () => {
  // Nothing was tokenized, so the boost can only come from the caller's context list.
  assert.deepEqual(found(engine(), { context: ['zip'] }), [CC, CC2, ['ZIP', 43, 48, 0.65]]);
});

test('ad-hoc recognizers join the registry for one request only', () => {
  const adHoc = recognizer('TITLE', '\\bMy\\b', 0.6);
  assert.deepEqual(found(engine(), { adHocRecognizers: [adHoc] }), [CC, CC2, ['TITLE', 0, 2, 0.6], ZIP]);
  assert.deepEqual(found(engine(), { adHocRecognizers: [adHoc], entities: ['TITLE'] }), [['TITLE', 0, 2, 0.6]]);
  // Not retained: the next request sees the original registry.
  assert.deepEqual(found(engine()), [CC, CC2, ZIP]);
});

test('removeDuplicates breaks equal (score, start, length) ties alphabetically by entityType (2.2.366 e9895a51)', () => {
  const out = removeDuplicates([
    { entityType: 'C_TYPE', start: 0, end: 5, score: 0.5 },
    { entityType: 'A_TYPE', start: 0, end: 5, score: 0.5 },
    { entityType: 'B_TYPE', start: 0, end: 5, score: 0.5 },
  ]);
  assert.deepEqual(
    out.map((r) => r.entityType),
    ['A_TYPE', 'B_TYPE', 'C_TYPE'],
  );
});
