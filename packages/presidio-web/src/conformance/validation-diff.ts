/**
 * Stage 2 conformance: does each ported validator return exactly what Presidio's does?
 *
 * Reports three states per recognizer rather than a single pass/fail rate:
 *   agreed      -- implemented and matching
 *   MISMATCH    -- implemented and wrong (a real bug)
 *   unimplemented -- no entry in the registry yet
 *
 * Unimplemented recognizers are counted separately, not as failures, so progress is
 * legible while the port is incomplete. But a recognizer that is merely absent still
 * *appears* to work for the 33 no-op recognizers, since falling through to `null` is
 * their correct behaviour -- so absence is reported explicitly rather than inferred
 * from a green run.
 */

import { readFileSync } from 'node:fs';
import { validatorsFor } from '../validators/index.js';
import type { ValidationResult } from '../types.js';

interface Case {
  recognizer: string;
  config_hash: string;
  method: 'validate_result' | 'invalidate_result';
  text: string;
  result: boolean | null;
}

interface Corpus {
  case_count: number;
  configs: Record<string, Record<string, unknown>>;
  cases: Case[];
}

interface Tally {
  agreed: number;
  mismatched: number;
  unimplemented: number;
  /** No validator implemented, and Presidio also returned null. Not evidence of anything. */
  fellThrough: number;
}

export function run(corpusPath: string): number {
  const corpus: Corpus = JSON.parse(readFileSync(corpusPath, 'utf8'));

  const byRecognizer = new Map<string, Tally>();
  const mismatches: string[] = [];

  for (const testCase of corpus.cases) {
    const tally = byRecognizer.get(testCase.recognizer) ?? {
      agreed: 0,
      mismatched: 0,
      unimplemented: 0,
      fellThrough: 0,
    };
    byRecognizer.set(testCase.recognizer, tally);

    const hooks = validatorsFor(testCase.recognizer);
    const hook = testCase.method === 'validate_result' ? hooks.validate : hooks.invalidate;

    if (!hook) {
      // No entry. Falling through to `null` happens to be correct whenever Presidio
      // also had no opinion -- but that is absence, not implementation, and counting
      // it as agreement would overstate progress by ~1100 cases. Track it separately.
      if (testCase.result === null) tally.fellThrough++;
      else tally.unimplemented++;
      continue;
    }

    let actual: ValidationResult;
    try {
      actual = hook(testCase.text, corpus.configs[testCase.config_hash] ?? {});
    } catch (err) {
      tally.mismatched++;
      mismatches.push(
        `${testCase.recognizer}.${testCase.method}(${JSON.stringify(testCase.text)}) threw ${
          (err as Error).message
        }`,
      );
      continue;
    }

    if (actual === testCase.result) {
      tally.agreed++;
    } else {
      tally.mismatched++;
      mismatches.push(
        `${testCase.recognizer}.${testCase.method}(${JSON.stringify(testCase.text)})\n` +
          `      py: ${JSON.stringify(testCase.result)}   js: ${JSON.stringify(actual)}`,
      );
    }
  }

  let agreed = 0;
  let mismatched = 0;
  let unimplemented = 0;
  let fellThrough = 0;
  for (const tally of byRecognizer.values()) {
    agreed += tally.agreed;
    mismatched += tally.mismatched;
    unimplemented += tally.unimplemented;
    fellThrough += tally.fellThrough;
  }

  console.log(`stage 2 -- validation conformance (${corpus.case_count} cases)\n`);
  console.log(`  agreed (implemented)   ${agreed}`);
  console.log(`  MISMATCH               ${mismatched}`);
  console.log(`  unimplemented          ${unimplemented}`);
  console.log(`  no-op fall-through     ${fellThrough}   (no validator; presidio also null)`);

  const implemented = [...byRecognizer.entries()]
    .filter(([name]) => Object.keys(validatorsFor(name)).length > 0)
    .sort(([a], [b]) => a.localeCompare(b));
  if (implemented.length) {
    console.log(`\n  implemented recognizers (${implemented.length}):`);
    for (const [name, t] of implemented) {
      const status = t.mismatched === 0 ? 'ok' : `${t.mismatched} MISMATCH`;
      console.log(`    ${String(t.agreed).padStart(4)} agreed  ${status.padEnd(12)} ${name}`);
    }
  }

  const remaining = [...byRecognizer.entries()]
    .filter(([, t]) => t.unimplemented > 0)
    .sort(([, a], [, b]) => b.unimplemented - a.unimplemented);
  if (remaining.length) {
    console.log(`\n  not yet implemented (${remaining.length} recognizers, by case count):`);
    for (const [name, t] of remaining.slice(0, 15)) {
      console.log(`    ${String(t.unimplemented).padStart(4)}  ${name}`);
    }
    if (remaining.length > 15) console.log(`    ... and ${remaining.length - 15} more`);
  }

  if (mismatches.length) {
    console.log(`\n  mismatches:\n`);
    for (const m of mismatches.slice(0, 20)) console.log('    ' + m);
    if (mismatches.length > 20) console.log(`    ... and ${mismatches.length - 20} more`);
  }

  return mismatched;
}

const corpusPath =
  process.argv[2] ?? new URL('../../../../fixtures/validation.json', import.meta.url).pathname;
process.exit(run(corpusPath) === 0 ? 0 : 1);
