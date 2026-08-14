/**
 * Differential test: does the JS translation of each Presidio pattern produce the
 * same match spans as Python?
 *
 * Validates the regex layer in isolation, below recognizer validation, scoring and
 * context enhancement -- so a failure here is unambiguously a translation bug.
 *
 * Generate the Python side first:
 *     make regex-spans
 */

import { readFileSync } from 'node:fs';
import { translate } from '../regex/translate.js';

interface Row {
  recognizer: string;
  pattern: string;
  regex?: string;
  flags?: number;
  text?: string;
  spans?: [number, number][];
  error?: string;
}

/** Enumerate all matches, mirroring Python's `finditer`. */
function findSpans(regex: RegExp, text: string): [number, number][] {
  const spans: [number, number][] = [];
  regex.lastIndex = 0;
  let match: RegExpExecArray | null;
  let guard = 0;
  while ((match = regex.exec(text)) !== null) {
    spans.push([match.index, match.index + match[0].length]);
    // A zero-width match leaves lastIndex unchanged; advance or loop forever.
    if (match[0].length === 0) regex.lastIndex++;
    if (++guard > 10_000) break;
  }
  return spans;
}

export function run(spansPath: string): number {
  const rows: Row[] = JSON.parse(readFileSync(spansPath, 'utf8'));

  let compared = 0;
  let agreed = 0;
  const divergences: string[] = [];
  const skipped: string[] = [];

  for (const row of rows) {
    if (row.error) {
      skipped.push(`${row.recognizer} / ${row.pattern}: python could not compile (${row.error})`);
      continue;
    }
    compared++;
    let spans: [number, number][];
    try {
      const { regex } = translate(row.regex!, row.flags);
      spans = findSpans(regex, row.text!);
    } catch (err) {
      divergences.push(
        `${row.recognizer} / ${row.pattern}: translate threw ${(err as Error).message}`,
      );
      continue;
    }
    if (JSON.stringify(spans) === JSON.stringify(row.spans)) {
      agreed++;
    } else {
      divergences.push(
        `${row.recognizer} / ${row.pattern}\n` +
          `    text: ${JSON.stringify(row.text)}\n` +
          `    py:   ${JSON.stringify(row.spans)}\n` +
          `    js:   ${JSON.stringify(spans)}`,
      );
    }
  }

  console.log(`pattern-level agreement: ${agreed} / ${compared}`);
  if (skipped.length) console.log(`skipped (python compile failure): ${skipped.length}`);
  if (divergences.length) {
    console.log(`\ndivergences: ${divergences.length}\n`);
    for (const d of divergences.slice(0, 25)) console.log('  ' + d);
    if (divergences.length > 25) console.log(`  ... and ${divergences.length - 25} more`);
  }
  return divergences.length;
}

const spansPath = process.argv[2] ?? new URL('../../../../fixtures/regex-spans.json', import.meta.url).pathname;
process.exit(run(spansPath) === 0 ? 0 : 1);
