/**
 * The GLiNER recognizer is a pure filter over artifacts, so it is testable without a
 * model — which is the point of putting inference in the NLP engine rather than here.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { NlpArtifacts } from '../context-enhancer.js';
import { GlinerRecognizer } from './gliner-recognizer.js';

const artifacts = (entities: { label: string; start: number; end: number }[], scores: number[]): NlpArtifacts => ({
  tokens: [], tokensIndices: [], lemmas: [], keywords: [], entities, scores,
});

const recognizer = new GlinerRecognizer({ supportedEntities: ['name', 'address'] });
const found = artifacts(
  [
    { label: 'name', start: 0, end: 12 },
    { label: 'address', start: 30, end: 40 },
    { label: 'phone number', start: 50, end: 62 },
  ],
  [0.96, 0.93, 0.9],
);

test('reads entities straight out of the artifacts', () => {
  const results = recognizer.analyze('x', undefined, undefined, found);
  assert.deepEqual(
    results.map((r) => [r.entityType, r.start, r.end, r.score]),
    [['name', 0, 12, 0.96], ['address', 30, 40, 0.93]],
  );
});

test('drops labels outside its supported set', () => {
  // 'phone number' was detected but this recognizer does not claim it.
  const results = recognizer.analyze('x', undefined, undefined, found);
  assert.ok(!results.some((r) => r.entityType === 'phone number'));
});

/** Unlike PatternRecognizer, SpacyRecognizer honours `entities` — so this does too. */
test('honours the requested entity list', () => {
  const results = recognizer.analyze('x', ['address'], undefined, found);
  assert.deepEqual(results.map((r) => r.entityType), ['address']);
});

test('returns nothing when no artifacts are supplied', () => {
  assert.deepEqual(recognizer.analyze('x'), []);
  assert.deepEqual(recognizer.analyze('x', undefined, undefined, null), []);
  assert.deepEqual(recognizer.analyze('x', undefined, undefined, artifacts([], [])), []);
});

test('carries a per-entity explanation', () => {
  const [first] = recognizer.analyze('x', undefined, undefined, found);
  assert.equal(first.analysisExplanation?.recognizer, 'GlinerRecognizer');
  assert.equal(first.analysisExplanation?.textualExplanation, 'Identified as name by GLiNER');
  assert.equal(first.analysisExplanation?.originalScore, 0.96);
});
