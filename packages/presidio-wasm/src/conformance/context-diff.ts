/**
 * Stage 4a conformance: does the context enhancer reproduce Presidio's score boosts?
 *
 * Feeds it the NLP artifacts spaCy actually produced, recorded in the corpus. So this
 * measures the enhancement *algorithm* only -- if it is green, any later divergence is
 * the browser lemmatizer's fault, not the enhancer's.
 */

import { readFileSync } from 'node:fs';
import { enhanceUsingContext, type NlpArtifacts, type ResultContext } from '../context-enhancer.js';
import type { RecognizerResult } from '../types.js';

interface CorpusResult {
  entity_type: string;
  start: number;
  end: number;
  score: number;
  explanation?: { supportive_context_word?: string; score_context_improvement?: number } | null;
}

interface Case {
  enhancer: string;
  text: string;
  config: Record<string, unknown>;
  result_contexts: { recognizer: string | null; context: string[] | null; already_boosted: boolean }[];
  tokens: string[];
  tokens_indices: number[];
  lemmas: string[];
  keywords: string[];
  additional_context: string[];
  before: CorpusResult[];
  after: CorpusResult[];
}

const round = (n: number): number => Math.round(n * 1e6) / 1e6;

function toResults(rows: CorpusResult[]): RecognizerResult[] {
  return rows.map((r) => ({
    entityType: r.entity_type,
    start: r.start,
    end: r.end,
    score: r.score,
    analysisExplanation: {
      recognizer: '',
      originalScore: r.score,
      score: r.score,
      scoreContextImprovement: 0,
      supportiveContextWord: '',
    },
  }));
}

export function run(corpusPath: string): number {
  const corpus: { case_count: number; cases: Case[] } = JSON.parse(readFileSync(corpusPath, 'utf8'));

  let agreed = 0;
  let mismatched = 0;
  let skipped = 0;
  const samples: string[] = [];

  for (const testCase of corpus.cases) {
    // Only LemmaContextAwareEnhancer is ported; other enhancers would need their own.
    if (testCase.enhancer !== 'LemmaContextAwareEnhancer') {
      skipped++;
      continue;
    }

    const artifacts: NlpArtifacts = {
      tokens: testCase.tokens,
      tokensIndices: testCase.tokens_indices,
      lemmas: testCase.lemmas,
      keywords: testCase.keywords,
    };

    const contexts: ResultContext[] = testCase.result_contexts.map((c) => ({
      context: c.context,
      alreadyBoosted: c.already_boosted,
    }));

    const actual = enhanceUsingContext(
      toResults(testCase.before),
      artifacts,
      contexts,
      testCase.additional_context,
      {
        contextSimilarityFactor: testCase.config.context_similarity_factor as number,
        minScoreWithContextSimilarity: testCase.config.min_score_with_context_similarity as number,
        contextPrefixCount: testCase.config.context_prefix_count as number,
        contextSuffixCount: testCase.config.context_suffix_count as number,
        contextMatchingMode: testCase.config.context_matching_mode as 'substring' | 'whole_word',
      },
    );

    // Compare scores and the supportive word that justified them.
    const got = JSON.stringify(
      actual.map((r) => [r.start, r.end, round(r.score), r.analysisExplanation?.supportiveContextWord ?? '']),
    );
    const want = JSON.stringify(
      testCase.after.map((r) => [
        r.start,
        r.end,
        round(r.score),
        r.explanation?.supportive_context_word ?? '',
      ]),
    );

    if (got === want) {
      agreed++;
    } else {
      mismatched++;
      if (samples.length < 15) {
        samples.push(
          `${JSON.stringify(testCase.text.slice(0, 62))}\n` +
            `      py: ${want}\n` +
            `      js: ${got}`,
        );
      }
    }
  }

  console.log(`stage 4a -- context enhancement (spaCy artifacts supplied)\n`);
  console.log(`  agreed    ${agreed}`);
  console.log(`  MISMATCH  ${mismatched}`);
  if (skipped) console.log(`  skipped   ${skipped}   other enhancer classes`);
  if (samples.length) {
    console.log(`\n  samples:\n`);
    for (const s of samples) console.log('    ' + s);
  }
  return mismatched;
}

const corpusPath =
  process.argv[2] ?? new URL('../../../../fixtures/context.json', import.meta.url).pathname;
process.exit(run(corpusPath) === 0 ? 0 : 1);
