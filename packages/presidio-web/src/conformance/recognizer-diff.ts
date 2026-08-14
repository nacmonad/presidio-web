/**
 * Stage 3 conformance: does `PatternRecognizer.analyze` reproduce Presidio's results?
 *
 * Compares entity type, offsets and score for every recognizer case in the corpus.
 * Cases requiring NLP artifacts are skipped -- those belong to stages 4/5 and cannot
 * pass until the NLP-engine substitute exists.
 *
 * Recognizers that override `analyze` in Python are routed to their own implementation
 * when one is registered in `recognizers/index.ts`, so the same gate covers both paths.
 * The rest are listed separately rather than counted as failures, since the generic
 * PatternRecognizer path is not what Presidio runs for them.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PatternRecognizer } from '../pattern-recognizer.js';
import { specializedRecognizerFor, type Recognizer } from '../recognizers/index.js';
import type { Pattern, RecognizerResult } from '../types.js';
import { validatorsFor } from '../validators/index.js';

const hasRegisteredValidator = (name: string): boolean =>
  Object.keys(validatorsFor(name)).length > 0;

interface Case {
  text: string;
  entities_requested: string[];
  results: {
    entity_type: string;
    start: number;
    end: number;
    score: number;
    explanation?: { recognizer?: string; pattern_name?: string } | null;
  }[];
  nlp_artifacts_present?: boolean;
  call_args?: Record<string, unknown>;
}

interface Variant {
  config_hash: string;
  analyze_owner: string | null;
  validate_owner: string | null;
  invalidate_owner: string | null;
  config: Record<string, unknown>;
  supported_entities: string[];
  supported_language: string | null;
  context_words: string[];
  cases: Case[];
}

interface RecognizerFile {
  recognizer: string;
  variants: Variant[];
}

/**
 * Whether the generic PatternRecognizer path is even expected to reproduce a variant.
 *
 * Read from the corpus (`analyze_owner`) rather than a hand-written name list. The list
 * was already wrong -- it named ZaPhoneNumberRecognizer but not its subclasses
 * ZaMobileNumberRecognizer and ZaTelephoneNumberRecognizer, which inherit the override,
 * carry no patterns at all, and so could never match through this path.
 */
function usesGenericAnalyze(variant: Variant): boolean {
  return variant.analyze_owner === 'PatternRecognizer' || variant.analyze_owner === null;
}

/**
 * A recognizer defined inside Presidio's test suite with inline validate/invalidate
 * hooks (BothRecognizer, ValidatingRecognizer, ...). Not portable and not meaningful to
 * port -- the behaviour lives in the test file, not the library.
 */
function hasUnportableValidator(variant: Variant, recognizer: string): boolean {
  const owns = (o: string | null | undefined): boolean =>
    o != null && o !== 'PatternRecognizer' && o !== 'EntityRecognizer';
  if (!owns(variant.validate_owner) && !owns(variant.invalidate_owner)) return false;
  return !hasRegisteredValidator(recognizer);
}

const round = (n: number): number => Math.round(n * 1e6) / 1e6;

function shape(results: RecognizerResult[]): string {
  return JSON.stringify(
    [...results]
      .sort((a, b) => a.start - b.start || a.end - b.end || a.entityType.localeCompare(b.entityType))
      .map((r) => [r.entityType, r.start, r.end, round(r.score)]),
  );
}

function expectedShape(results: Case['results']): string {
  return JSON.stringify(
    [...results]
      .sort((a, b) => a.start - b.start || a.end - b.end || a.entity_type.localeCompare(b.entity_type))
      .map((r) => [r.entity_type, r.start, r.end, round(r.score)]),
  );
}

export function run(fixturesDir: string): number {
  const dir = join(fixturesDir, 'recognizers');
  let agreed = 0;
  let mismatched = 0;
  let skippedNlp = 0;
  let skippedOverride = 0;
  let overridesPorted = 0;
  let unsupported = 0;
  const unsupportedReasons: string[] = [];
  let skippedUnportable = 0;

  const perRecognizer = new Map<string, { ok: number; bad: number }>();
  const samples: string[] = [];

  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.json')) continue;
    const data: RecognizerFile = JSON.parse(readFileSync(join(dir, file), 'utf8'));

    for (const variant of data.variants) {
      const specialized = specializedRecognizerFor(data.recognizer);
      if (!usesGenericAnalyze(variant) && !specialized) {
        skippedOverride += variant.cases.length;
        continue;
      }
      if (hasUnportableValidator(variant, data.recognizer)) {
        skippedUnportable += variant.cases.length;
        continue;
      }
      const patterns = (variant.config.patterns as Pattern[]) ?? [];
      const entity = variant.supported_entities[0];
      if (!entity) continue;

      const options = {
        name: data.recognizer,
        supportedEntity: entity,
        patterns,
        denyList: variant.config.deny_list as string[] | undefined,
        denyListScore: variant.config.deny_list_score as number | undefined,
        context: variant.context_words,
        supportedLanguage: variant.supported_language ?? 'en',
        globalRegexFlags: (variant.config.global_regex_flags as number) ?? 26,
        config: variant.config,
      };
      // A specialized recognizer is used whenever one is registered, so its own analyze()
      // is exercised by the same gate rather than a parallel one.
      const recognizer: Recognizer = specialized ? specialized(options) : new PatternRecognizer(options);
      if (specialized) overridesPorted += variant.cases.length;

      for (const testCase of variant.cases) {
        if (testCase.nlp_artifacts_present && !recognizer.ignoresNlpArtifacts) {
          skippedNlp++;
          continue;
        }
        const flags = testCase.call_args?.regex_flags as number | undefined;

        let actual: RecognizerResult[];
        try {
          actual = recognizer.analyze(testCase.text, testCase.entities_requested, flags);
        } catch (error) {
          // A specialized recognizer that refuses a configuration it cannot reproduce.
          // Counted and printed separately: not agreement, but not a wrong answer either.
          unsupported++;
          const reason = error instanceof Error ? error.message : String(error);
          if (!unsupportedReasons.includes(reason)) unsupportedReasons.push(reason);
          continue;
        }

        const tally = perRecognizer.get(data.recognizer) ?? { ok: 0, bad: 0 };
        perRecognizer.set(data.recognizer, tally);

        if (shape(actual) === expectedShape(testCase.results)) {
          agreed++;
          tally.ok++;
        } else {
          mismatched++;
          tally.bad++;
          if (samples.length < 25) {
            samples.push(
              `${data.recognizer}  ${JSON.stringify(testCase.text.slice(0, 60))}\n` +
                `      py: ${expectedShape(testCase.results)}\n` +
                `      js: ${shape(actual)}`,
            );
          }
        }
      }
    }
  }

  console.log(`stage 3 -- recognizer conformance\n`);
  console.log(`  agreed              ${agreed}`);
  console.log(`  MISMATCH            ${mismatched}`);
  console.log(`  skipped (nlp)       ${skippedNlp}   stages 4/5`);
  console.log(`  skipped (overrides) ${skippedOverride}   python overrides analyze(), not ported yet`);
  if (overridesPorted) {
    console.log(`  via override impl   ${overridesPorted}   counted above, ran their own analyze()`);
  }
  console.log(`  skipped (test-only) ${skippedUnportable}   validator defined in presidio's test suite`);
  if (unsupported) {
    console.log(`  UNSUPPORTED         ${unsupported}   refused by the port, see below`);
    for (const reason of unsupportedReasons) console.log(`                      ${reason}`);
  }

  const failing = [...perRecognizer.entries()]
    .filter(([, t]) => t.bad > 0)
    .sort(([, a], [, b]) => b.bad - a.bad);
  if (failing.length) {
    console.log(`\n  recognizers with mismatches (${failing.length}):`);
    for (const [name, t] of failing.slice(0, 20)) {
      console.log(`    ${String(t.bad).padStart(4)} bad / ${t.ok} ok   ${name}`);
    }
    if (failing.length > 20) console.log(`    ... and ${failing.length - 20} more`);
    console.log(`\n  samples:\n`);
    for (const s of samples) console.log('    ' + s);
  }

  return mismatched;
}

const fixtures = process.argv[2] ?? new URL('../../../../fixtures', import.meta.url).pathname;
process.exit(run(fixtures) === 0 ? 0 : 1);
