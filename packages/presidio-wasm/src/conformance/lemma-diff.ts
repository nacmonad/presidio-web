/**
 * Stage 4b conformance: can a browser lemmatizer stand in for spaCy?
 *
 * Stage 4a fed the enhancer the artifacts spaCy actually produced and matched Presidio
 * exactly. Here the artifacts are produced in-process instead, and the same enhancer runs
 * on them. Any divergence is therefore attributable to the lemmatizer alone.
 *
 * It measures *outcome* agreement -- does the score boost fire, with the same supportive
 * word -- and deliberately not token agreement. No JS library tokenizes like spaCy (wink
 * keeps "4095-2609-9393-4932" whole where spaCy splits it into seven tokens), so token
 * comparison reports a failure for every implementation and distinguishes none of them.
 * Only the boost reaches downstream consumers, so only the boost is scored.
 *
 * The first arm is always the control: the recorded spaCy artifacts, which must stay at 0
 * mismatches. It proves the harness plumbing before any candidate number is worth reading.
 * Candidate arms follow, one per configuration, so the effect of each adapter option is
 * visible rather than asserted.
 */

import { readFileSync } from 'node:fs';
import { enhanceUsingContext, type NlpArtifacts, type ResultContext } from '../context-enhancer.js';
import type { Lemmatizer } from '../nlp/lemmatizer.js';
import { WinkLemmatizer } from '../nlp/wink.js';
import type { RecognizerResult } from '../types.js';

interface CorpusResult {
  entity_type: string;
  start: number;
  end: number;
  score: number;
  explanation?: { supportive_context_word?: string } | null;
}

interface Case {
  enhancer: string;
  text: string;
  config: Record<string, unknown>;
  result_contexts: { context: string[] | null; already_boosted: boolean }[];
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

function runCase(testCase: Case, artifacts: NlpArtifacts): RecognizerResult[] {
  const contexts: ResultContext[] = testCase.result_contexts.map((c) => ({
    context: c.context,
    alreadyBoosted: c.already_boosted,
  }));

  return enhanceUsingContext(toResults(testCase.before), artifacts, contexts, testCase.additional_context, {
    contextSimilarityFactor: testCase.config.context_similarity_factor as number,
    minScoreWithContextSimilarity: testCase.config.min_score_with_context_similarity as number,
    contextPrefixCount: testCase.config.context_prefix_count as number,
    contextSuffixCount: testCase.config.context_suffix_count as number,
    contextMatchingMode: testCase.config.context_matching_mode as 'substring' | 'whole_word',
  });
}

interface Tally {
  cases: number;
  casesAgreed: number;
  /** Cases where Presidio changed at least one score. Agreement elsewhere is uninformative. */
  discriminating: number;
  discriminatingAgreed: number;
  /** Presidio boosted, the candidate did not: a context word that will be lost. */
  missedBoost: number;
  /** The candidate boosted where Presidio did not: an over-confident score. */
  spuriousBoost: number;
  /** Same score, different supportive word. Only the explanation differs. */
  wordOnly: number;
  samples: string[];
}

function emptyTally(): Tally {
  return {
    cases: 0,
    casesAgreed: 0,
    discriminating: 0,
    discriminatingAgreed: 0,
    missedBoost: 0,
    spuriousBoost: 0,
    wordOnly: 0,
    samples: [],
  };
}

function score(tally: Tally, testCase: Case, actual: RecognizerResult[], collectSamples: boolean): void {
  const wanted = testCase.after;
  const boostedByPresidio = testCase.before.some(
    (b, i) => Math.abs(b.score - wanted[i].score) > 1e-9,
  );

  let caseAgrees = true;
  for (let i = 0; i < wanted.length; i++) {
    const want = wanted[i];
    const got = actual[i];
    const wantBoosted = Math.abs(testCase.before[i].score - want.score) > 1e-9;
    const gotBoosted = Math.abs(testCase.before[i].score - got.score) > 1e-9;

    if (round(got.score) !== round(want.score)) {
      caseAgrees = false;
      if (wantBoosted && !gotBoosted) tally.missedBoost++;
      else if (gotBoosted && !wantBoosted) tally.spuriousBoost++;
    } else if (
      (got.analysisExplanation?.supportiveContextWord ?? '') !== (want.explanation?.supportive_context_word ?? '')
    ) {
      caseAgrees = false;
      tally.wordOnly++;
    }
  }

  tally.cases++;
  if (caseAgrees) tally.casesAgreed++;
  if (boostedByPresidio) {
    tally.discriminating++;
    if (caseAgrees) tally.discriminatingAgreed++;
  }

  if (!caseAgrees && collectSamples && tally.samples.length < 12) {
    const fmt = (rows: { start: number; end: number; score: number; word: string }[]): string =>
      JSON.stringify(rows.map((r) => [r.start, r.end, round(r.score), r.word]));
    tally.samples.push(
      `${JSON.stringify(testCase.text.slice(0, 70))}\n` +
        `      py: ${fmt(
          wanted.map((r) => ({ ...r, word: r.explanation?.supportive_context_word ?? '' })),
        )}\n` +
        `      js: ${fmt(
          actual.map((r) => ({
            start: r.start,
            end: r.end,
            score: r.score,
            word: r.analysisExplanation?.supportiveContextWord ?? '',
          })),
        )}\n` +
        `      spaCy lemmas: ${JSON.stringify(testCase.lemmas)}`,
    );
  }
}

function report(label: string, tally: Tally): void {
  console.log(`  ${label}`);
  console.log(`    cases agreed          ${tally.casesAgreed} / ${tally.cases}`);
  console.log(
    `    boost cases agreed    ${tally.discriminatingAgreed} / ${tally.discriminating}   (cases where Presidio changed a score)`,
  );
  if (tally.missedBoost) console.log(`    missed boost          ${tally.missedBoost}   context lost, score too low`);
  if (tally.spuriousBoost) console.log(`    spurious boost        ${tally.spuriousBoost}   score too high`);
  if (tally.wordOnly) console.log(`    supportive word only  ${tally.wordOnly}   same score, different explanation`);
  console.log('');
}

export function run(corpusPath: string, lemmatizers: Lemmatizer[]): number {
  const corpus: { cases: Case[] } = JSON.parse(readFileSync(corpusPath, 'utf8'));

  const control = emptyTally();
  const candidates = lemmatizers.map(() => emptyTally());
  let skippedEnhancer = 0;
  let skippedNoNlp = 0;
  let skippedNoResults = 0;

  for (const testCase of corpus.cases) {
    if (testCase.enhancer !== 'LemmaContextAwareEnhancer') {
      skippedEnhancer++;
      continue;
    }
    if (testCase.before.length === 0) {
      skippedNoResults++;
      continue;
    }
    // No recorded tokens means the test ran without an NLP engine, so Presidio's boosts
    // came from additional_context alone. Running a real lemmatizer against that measures
    // the fixture, not the lemmatizer.
    if (testCase.tokens.length === 0) {
      skippedNoNlp++;
      continue;
    }

    const recorded: NlpArtifacts = {
      tokens: testCase.tokens,
      tokensIndices: testCase.tokens_indices,
      lemmas: testCase.lemmas,
      keywords: testCase.keywords,
    };

    score(control, testCase, runCase(testCase, recorded), false);
    for (let i = 0; i < lemmatizers.length; i++) {
      score(candidates[i], testCase, runCase(testCase, lemmatizers[i].process(testCase.text)), true);
    }
  }

  console.log(`stage 4b -- browser lemmatizer standing in for spaCy\n`);
  report('control (recorded spaCy artifacts)', control);
  for (let i = 0; i < lemmatizers.length; i++) report(`candidate (${lemmatizers[i].name})`, candidates[i]);

  console.log(
    `  excluded: ${skippedNoNlp} no NLP engine in the recorded run, ` +
      `${skippedNoResults} no results to enhance, ${skippedEnhancer} other enhancer class\n`,
  );

  for (let i = 0; i < lemmatizers.length; i++) {
    if (!candidates[i].samples.length) continue;
    console.log(`  divergences -- ${lemmatizers[i].name}:\n`);
    for (const s of candidates[i].samples) console.log('    ' + s);
    console.log('');
  }

  const controlFailures = control.cases - control.casesAgreed;
  if (controlFailures) {
    console.log(`  CONTROL REGRESSED (${controlFailures}) -- stage 4a broke; fix that before reading the candidate`);
    return controlFailures;
  }
  return 0;
}

const corpusPath = process.argv[2] ?? new URL('../../../../fixtures/context.json', import.meta.url).pathname;
process.exit(
  run(corpusPath, [
    new WinkLemmatizer({ includeSurfaceForms: false, useSpacyStopwords: false }),
    new WinkLemmatizer({ includeSurfaceForms: true, useSpacyStopwords: false }),
    new WinkLemmatizer({ includeSurfaceForms: true, useSpacyStopwords: true }),
  ]) === 0
    ? 0
    : 1,
);
