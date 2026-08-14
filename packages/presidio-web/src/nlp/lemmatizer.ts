/**
 * Stage 4b: the browser-side replacement for spaCy.
 *
 * Stage 4a takes NLP artifacts as input and is verified exact against Presidio using
 * the lemmas spaCy actually produced. This file supplies the other half: something that
 * can produce those artifacts in a browser, where spaCy cannot run.
 *
 * The interface exists so the lemmatizer is swappable. It is the single largest source
 * of divergence in the port -- tokenization and lemmatization are model-specific, and no
 * JS library reproduces spaCy's -- so it must be measurable and replaceable rather than
 * baked in. `conformance/lemma-diff.ts` scores an implementation on whether the score
 * boosts it causes match Presidio's, which is the only thing downstream actually reads.
 */

import type { NlpArtifacts } from '../context-enhancer.js';

export interface Lemmatizer {
  /** Identifies the implementation in conformance output. */
  readonly name: string;
  process(text: string): NlpArtifacts;
}

/**
 * Mirror of `NlpArtifacts.set_keywords`.
 *
 * Kept here rather than inside an adapter because every lemmatizer must apply the same
 * rule; only the stopword and punctuation judgements are implementation-specific.
 *
 * Note the filters test the *original* lemma and the lowercasing happens after, which is
 * why "-PRON-" is compared in upper case. Duplicates are kept -- Presidio does not dedupe
 * here, and while the enhancer only does membership tests, a caller might not.
 */
export function buildKeywords(
  lemmas: string[],
  isStopword: (lemma: string, index: number) => boolean,
  isPunct: (lemma: string, index: number) => boolean,
): string[] {
  const keywords: string[] = [];
  for (let i = 0; i < lemmas.length; i++) {
    const lemma = lemmas[i];
    if (isStopword(lemma, i) || isPunct(lemma, i)) continue;
    if (lemma === '-PRON-' || lemma === 'be') continue;
    // Best-effort sub-token split, as upstream: reduces false negatives on "ssn:123".
    for (const part of lemma.toLowerCase().split(':')) keywords.push(part);
  }
  return keywords;
}
