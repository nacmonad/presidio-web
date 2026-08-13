/**
 * Stage 4b breadth: how many of Presidio's context words survive a browser lemmatizer?
 *
 * `lemma-diff` runs the 44 enhancer cases the upstream test suite happens to cover, which
 * touch roughly a dozen distinct context words. That is too narrow to accept or reject a
 * lemmatizer. This runs all 541 context words the shipped recognizers declare, each in a
 * carrier sentence, through the real enhancer -- so it exercises token lookup, the word
 * budget and substring matching together, not just lemma strings.
 *
 * Three outcomes per word:
 *   matched      the boost fires under both spaCy and the candidate
 *   lost         spaCy finds it, the candidate does not  <- the number that matters
 *   dead         neither finds it, so the word never contributed anything upstream either
 *
 * `dead` is not a port defect. Keywords are single tokens, so a context word containing a
 * space or hyphen can never be matched by any engine; see docs/upstream-findings.md.
 */

import { readFileSync } from 'node:fs';
import { enhanceUsingContext, type NlpArtifacts } from '../context-enhancer.js';
import type { Lemmatizer } from '../nlp/lemmatizer.js';
import { WinkLemmatizer } from '../nlp/wink.js';
import type { RecognizerResult } from '../types.js';

interface Case {
  word: string;
  recognizers: string[];
  text: string;
  entity_start: number;
  entity_end: number;
  tokens: string[];
  tokens_indices: number[];
  lemmas: string[];
  keywords: string[];
}

const BASE_SCORE = 0.3;

/** True when the declared context word earns the entity a boost. */
function boosts(testCase: Case, artifacts: NlpArtifacts): boolean {
  const result: RecognizerResult = {
    entityType: 'TEST',
    start: testCase.entity_start,
    end: testCase.entity_end,
    score: BASE_SCORE,
  };
  const [enhanced] = enhanceUsingContext([result], artifacts, [{ context: [testCase.word] }]);
  return enhanced.score > BASE_SCORE;
}

export function run(corpusPath: string, lemmatizers: Lemmatizer[]): number {
  const corpus: { cases: Case[] } = JSON.parse(readFileSync(corpusPath, 'utf8'));

  let matchable = 0;
  let dead = 0;
  const deadSample: string[] = [];
  const lost = lemmatizers.map<{ word: string; owners: string[] }[]>(() => []);

  for (const testCase of corpus.cases) {
    const spacy: NlpArtifacts = {
      tokens: testCase.tokens,
      tokensIndices: testCase.tokens_indices,
      lemmas: testCase.lemmas,
      keywords: testCase.keywords,
    };

    if (!boosts(testCase, spacy)) {
      dead++;
      if (deadSample.length < 6) deadSample.push(testCase.word);
      continue;
    }
    matchable++;

    for (let i = 0; i < lemmatizers.length; i++) {
      if (!boosts(testCase, lemmatizers[i].process(testCase.text))) {
        lost[i].push({ word: testCase.word, owners: testCase.recognizers });
      }
    }
  }

  console.log(`stage 4b breadth -- context-word survival across all declared context words\n`);
  console.log(`  declared             ${corpus.cases.length}`);
  console.log(`  matchable under spaCy  ${matchable}`);
  console.log(`  dead upstream        ${dead}   multi-token, unmatchable by any engine (e.g. ${JSON.stringify(deadSample.slice(0, 3))})\n`);

  for (let i = 0; i < lemmatizers.length; i++) {
    const kept = matchable - lost[i].length;
    const pct = ((kept / matchable) * 100).toFixed(1);
    console.log(`  ${lemmatizers[i].name}`);
    console.log(`    kept   ${kept} / ${matchable}   (${pct}%)`);
    if (lost[i].length) {
      console.log(`    lost   ${lost[i].length}`);
      for (const { word, owners } of lost[i]) {
        console.log(`             ${JSON.stringify(word).padEnd(24)} ${owners.join(', ')}`);
      }
    }
    console.log('');
  }

  return 0;
}

const corpusPath = process.argv[2] ?? new URL('../../../../fixtures/context-words.json', import.meta.url).pathname;
process.exit(
  run(corpusPath, [
    new WinkLemmatizer({ includeSurfaceForms: false, useSpacyStopwords: false }),
    new WinkLemmatizer({ includeSurfaceForms: true, useSpacyStopwords: false }),
    new WinkLemmatizer({ includeSurfaceForms: true, useSpacyStopwords: true }),
  ]) === 0
    ? 0
    : 1,
);
