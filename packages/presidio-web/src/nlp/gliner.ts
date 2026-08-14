/**
 * GLiNER: zero-shot PII detection, the half of the pipeline regexes cannot do.
 *
 * Written against `knowledgator/gliner-pii-edge-v1.0` (Apache-2.0), which is a
 * **token-level** GLiNER — its ONNX graph takes `input_ids, attention_mask, words_mask,
 * text_lengths` and returns a single `logits` tensor. There is no `span_idx`/`span_mask`
 * input, so span-mode implementations (including `@lmoe/gliner-onnx`, which was evaluated
 * and rejected) cannot drive it at all.
 *
 * Deliberately holds no reference to a filesystem, a model path, or an ONNX runtime. The
 * session and tokenizer are injected, so the same code runs under `onnxruntime-web` in a
 * browser and `onnxruntime-node` in tests. That is the whole reason this is a port rather
 * than a dependency: the package that already does this reads models off disk with
 * `node:fs` and cannot run client-side.
 */

/** One detected entity, in character offsets into the original text. */
export interface GlinerEntity {
  text: string;
  label: string;
  start: number;
  end: number;
  score: number;
}

/** The subset of an ONNX `InferenceSession` this runtime uses. */
export interface OnnxSession {
  run(feeds: Record<string, OnnxTensor>): Promise<Record<string, OnnxTensor>>;
}

export interface OnnxTensor {
  readonly dims: readonly number[];
  readonly data: { readonly length: number; [index: number]: number | bigint };
}

/** Builds tensors; supplied by the caller so the runtime never imports a backend. */
export type TensorFactory = (type: 'int64', data: BigInt64Array, dims: number[]) => OnnxTensor;

/** Encodes a string to token ids, without special tokens. */
export type Encoder = (text: string) => number[];

export interface GlinerOptions {
  /** Minimum span score. The model card suggests 0.3; the library default is 0.5. */
  threshold?: number;
  /**
   * Drop a span that overlaps a higher-scoring one of *any* label — GLiNER calls this flat
   * NER, and `predict_entities` defaults it to `True`, so this does too.
   *
   * Not cosmetic: with it off, "415-555-1234" comes back as both a phone number (0.925)
   * and a social security number (0.347). Set `flat: false` to allow nested entities, such
   * as a name inside an address, and accept those cross-label duplicates.
   */
  flat?: boolean;
}

/** Special tokens; `<<ENT>>` prefixes each label and `<<SEP>>` closes the schema. */
export interface GlinerSpecialTokens {
  entToken: string;
  sepToken: string;
  clsId: number;
  sepId: number;
}

export const DEFAULT_SPECIAL_TOKENS: GlinerSpecialTokens = {
  entToken: '<<ENT>>',
  sepToken: '<<SEP>>',
  clsId: 50281,
  sepId: 50282,
};

const sigmoid = (x: number): number => (x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x)));

/**
 * Split text into the tokens GLiNER counts as words, keeping character offsets.
 *
 * The model config says `words_splitter_type: "whitespace"`, which is a misnomer worth
 * not trusting: `WhitespaceTokenSplitter` is
 *
 *   re.compile(r"\w+(?:[-_]\w+)*|\S")
 *
 * — a word of letters/digits/underscores (optionally hyphen- or underscore-joined), *or*
 * any single non-space character. Punctuation is therefore its own token, which is what
 * lets a span end cleanly at "Connor" in "Sarah Connor, DOB" instead of swallowing the
 * comma and the next word.
 *
 * Splitting on plain whitespace instead cost both precision and confidence: spans came
 * back as `"078-05-1120."` and `"Sarah Connor, DOB"`, and scores were ~0.6 where the
 * reference reports ~0.94, because the word grid the model scores against was wrong.
 *
 * `\w` is Unicode-aware in Python but ASCII-only in JavaScript, so it is spelled out as
 * `[\p{L}\p{N}_]` under the `u` flag rather than reusing `\w`.
 */
export function splitWords(text: string): { word: string; start: number; end: number }[] {
  const words: { word: string; start: number; end: number }[] = [];
  const re = /[\p{L}\p{N}_]+(?:[-_][\p{L}\p{N}_]+)*|\S/gu;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    words.push({ word: match[0], start: match.index, end: match.index + match[0].length });
  }
  return words;
}

export class Gliner {
  constructor(
    private session: OnnxSession,
    private encode: Encoder,
    private tensor: TensorFactory,
    private special: GlinerSpecialTokens = DEFAULT_SPECIAL_TOKENS,
  ) {}

  /**
   * Build the model input.
   *
   * GLiNER prompts the encoder with its schema before the text:
   *   `[CLS] <<ENT>> label1 <<ENT>> label2 <<SEP>> word1 word2 ... [SEP]`
   *
   * `words_mask` marks the *first* subtoken of each text word with that word's 1-based
   * index and everything else with 0 — `subtoken_pooling` is `first`, so the model reads
   * one vector per word and the prompt contributes none.
   */
  private buildInput(labels: string[], words: string[]): { ids: number[]; wordsMask: number[] } {
    const ids: number[] = [this.special.clsId];
    const wordsMask: number[] = [0];

    for (const label of labels) {
      for (const id of this.encode(this.special.entToken)) {
        ids.push(id);
        wordsMask.push(0);
      }
      for (const id of this.encode(label)) {
        ids.push(id);
        wordsMask.push(0);
      }
    }
    for (const id of this.encode(this.special.sepToken)) {
      ids.push(id);
      wordsMask.push(0);
    }

    words.forEach((word, index) => {
      this.encode(word).forEach((id, subtoken) => {
        ids.push(id);
        wordsMask.push(subtoken === 0 ? index + 1 : 0);
      });
    });

    ids.push(this.special.sepId);
    wordsMask.push(0);
    return { ids, wordsMask };
  }

  async detect(text: string, labels: string[], options: GlinerOptions = {}): Promise<GlinerEntity[]> {
    const threshold = options.threshold ?? 0.5;
    if (text.trim().length === 0 || labels.length === 0) return [];

    const words = splitWords(text);
    if (words.length === 0) return [];

    const { ids, wordsMask } = this.buildInput(
      labels,
      words.map((w) => w.word),
    );
    const big = (values: number[]): BigInt64Array => BigInt64Array.from(values, BigInt);

    const output = await this.session.run({
      input_ids: this.tensor('int64', big(ids), [1, ids.length]),
      attention_mask: this.tensor('int64', big(ids.map(() => 1)), [1, ids.length]),
      words_mask: this.tensor('int64', big(wordsMask), [1, wordsMask.length]),
      text_lengths: this.tensor('int64', big([words.length]), [1, 1]),
    });

    const logits = output.logits;
    if (!logits) throw new Error('GLiNER model produced no `logits` output');
    return this.decode(text, words, labels, logits, threshold, options.flat ?? true);
  }

  /**
   * Token-level decoding.
   *
   * `logits` is `[batch, words, labels, 3]`. The three channels were identified by running
   * the model on a five-word address: for "1600 Pennsylvania Avenue Northwest Washington",
   * channel 0 fires only on "1600", channel 1 only on "Washington", and channel 2 across
   * every word of the entity. So they are **start, end, inside** — inside meaning "part of
   * an entity", not "strictly interior".
   *
   * A span i..j therefore scores as the weakest link: `min(start[i], end[j], inside[i..j])`.
   */
  private decode(
    text: string,
    words: { word: string; start: number; end: number }[],
    labels: string[],
    logits: OnnxTensor,
    threshold: number,
    flat: boolean,
  ): GlinerEntity[] {
    const [, numWords, numLabels] = logits.dims;
    const at = (word: number, label: number, channel: number): number =>
      sigmoid(Number(logits.data[(word * numLabels + label) * 3 + channel]));

    const found: GlinerEntity[] = [];
    for (let label = 0; label < numLabels; label++) {
      for (let i = 0; i < numWords; i++) {
        const start = at(i, label, 0);
        if (start < threshold) continue;

        let inside = start;
        for (let j = i; j < numWords; j++) {
          inside = Math.min(inside, at(j, label, 2));
          if (inside < threshold) break;

          const score = Math.min(inside, at(j, label, 1));
          if (score >= threshold) {
            found.push({
              text: text.slice(words[i].start, words[j].end),
              label: labels[label],
              start: words[i].start,
              end: words[j].end,
              score,
            });
          }
        }
      }
    }

    return resolveOverlaps(found, flat);
  }
}

/**
 * Keep the highest-scoring span of each overlapping group.
 *
 * `flat` (the default) resolves across labels, so one span of text gets one answer.
 * Without it, resolution is per-label and genuinely nested entities survive — a name
 * inside an address — at the cost of the same digits being two different PII types.
 */
export function resolveOverlaps(entities: GlinerEntity[], flat: boolean): GlinerEntity[] {
  const sorted = [...entities].sort((a, b) => b.score - a.score || a.start - b.start);
  const kept: GlinerEntity[] = [];
  for (const entity of sorted) {
    const clashes = kept.some(
      (other) =>
        (flat || other.label === entity.label) && entity.start < other.end && entity.end > other.start,
    );
    if (!clashes) kept.push(entity);
  }
  return kept.sort((a, b) => a.start - b.start || a.end - b.end);
}
