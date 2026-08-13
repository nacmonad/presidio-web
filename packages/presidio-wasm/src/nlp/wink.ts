/**
 * A `Lemmatizer` backed by wink-nlp and its English lite web model.
 *
 * Chosen over compromise because it exposes a real lemmatizer, stopword flags and token
 * types -- the three things `NlpArtifacts` needs -- rather than requiring them to be
 * reconstructed. It does not tokenize like spaCy and is not meant to; see
 * `conformance/lemma-diff.ts` for what is actually being held constant.
 *
 * Cost is the model, not the library: ~655 KB of code plus a ~3.8 MB model. That is the
 * price of doing context enhancement client-side and should be lazily loaded by any UI.
 */

import winkNLP, { type ItsFunction, type Model, type Tokens, type WinkMethods } from 'wink-nlp';
import model from 'wink-eng-lite-web-model';
import type { NlpArtifacts } from '../context-enhancer.js';
import { buildKeywords, type Lemmatizer } from './lemmatizer.js';
import { isSpacyStopword } from './stopwords.js';

/**
 * wink-nlp 2.4.0 types `its.lemma`, `its.stopWordFlag` and `its.type` against
 * `RawDocumentData` while `.out()` requires a `TokenItsFunction`, so the documented call
 * does not type-check. The cast is at the library boundary and the runtime shapes are
 * verified by `lemma-diff`.
 */
function column<T>(tokens: Tokens, its: unknown): T[] {
  return tokens.out(its as ItsFunction<T>) as T[];
}

export interface WinkLemmatizerOptions {
  /**
   * Also index the surface form when wink's lemma differs from it.
   *
   * wink stems harder than spaCy: "routing" becomes "rout", so a recognizer declaring the
   * context word "routing" stops matching. spaCy's lemma for such nouns is usually the
   * surface form itself, so carrying both is a closer approximation of the artifacts
   * Presidio saw, not a loosening of them. Keywords are only ever membership-tested, so
   * the extra entries cannot change anything except whether a context word is found.
   *
   * Measured by `lemma-diff`, which runs the lemmatizer with and without it.
   */
  includeSurfaceForms?: boolean;
  /** Overrides the bundled English model. */
  model?: Model;
  /**
   * wink pipeline stages to run. Defaults to POS tagging alone, which is what lemmatizing
   * needs; sentence detection, NER, negation and sentiment are per-document work this port
   * never reads. Both stage 4b gates are green with it. The download is unaffected -- the
   * model ships as one bundle -- so this buys throughput, not bytes.
   */
  pipe?: string[];
  /**
   * Use spaCy's stopword list instead of wink's flag. Default on: Presidio's keyword rule
   * asks spaCy about each lemma string, so reproducing it means asking the same list.
   * ~3 KB of generated table, see `stopwords.ts`.
   */
  useSpacyStopwords?: boolean;
}

export class WinkLemmatizer implements Lemmatizer {
  readonly name: string;
  private nlp: WinkMethods;
  private includeSurfaceForms: boolean;
  private useSpacyStopwords: boolean;

  constructor(options: WinkLemmatizerOptions = {}) {
    this.includeSurfaceForms = options.includeSurfaceForms ?? true;
    this.useSpacyStopwords = options.useSpacyStopwords ?? true;
    this.name =
      'wink-nlp' +
      (this.includeSurfaceForms ? ' +surface' : '') +
      (this.useSpacyStopwords ? ' +spacy-stopwords' : '');
    this.nlp = winkNLP(options.model ?? (model as unknown as Model), options.pipe ?? ['pos']);
  }

  process(text: string): NlpArtifacts {
    const its = this.nlp.its;
    const tokens_ = this.nlp.readDoc(text).tokens();

    const tokens = column<string>(tokens_, its.value);
    const lemmas = column<string>(tokens_, its.lemma);
    const stopFlags = column<boolean>(tokens_, its.stopWordFlag);
    const types = column<string>(tokens_, its.type);

    // wink has no per-token character offset. Reconstructing by scanning forward from the
    // previous token's end is exact for verbatim tokens and degrades to the running cursor
    // if a token was ever normalised away from the source text, which keeps offsets
    // monotonic instead of throwing.
    const tokensIndices: number[] = [];
    let cursor = 0;
    for (const token of tokens) {
      const at = text.indexOf(token, cursor);
      const start = at === -1 ? cursor : at;
      tokensIndices.push(start);
      cursor = start + token.length;
    }

    // Presidio asks spaCy's vocabulary whether the *lemma* is a stopword or punctuation;
    // wink reports both per token, which is the wrong granularity for stopwords.
    // Stopword-ness is a property of the string, not the token: "plz" lemmatizes to
    // "please", which wink flags as a stopword, dropping a context word spaCy keeps.
    // spaCy's own list answers per string and is what the port is reproducing, so it wins
    // over wink's flag; `useSpacyStopwords: false` restores wink's for comparison.
    const isStopword = this.useSpacyStopwords
      ? (lemma: string): boolean => isSpacyStopword(lemma)
      : (_lemma: string, i: number): boolean => stopFlags[i] === true;
    const isPunct = (_lemma: string, i: number): boolean => types[i] === 'punctuation';

    const keywords = buildKeywords(lemmas, isStopword, isPunct);
    if (!this.includeSurfaceForms) return { tokens, tokensIndices, lemmas, keywords };

    // Surface forms must be indexed as keywords *and* offered to the collector: the
    // enhancer walks lemmas, so a keyword nothing lemmatizes to is never reached.
    const surfaces = tokens.map((token) => token.toLowerCase());
    for (const extra of buildKeywords(surfaces, isStopword, isPunct)) {
      if (!keywords.includes(extra)) keywords.push(extra);
    }

    return { tokens, tokensIndices, lemmas, keywords, surfaces };
  }
}
