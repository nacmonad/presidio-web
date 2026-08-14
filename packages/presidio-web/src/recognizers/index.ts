/**
 * Recognizers whose Python counterpart overrides `analyze()`.
 *
 * For these, the generic `PatternRecognizer` path is not what Presidio runs, so a port
 * that only implements the generic path silently produces nothing for their entity types.
 * The corpus knows which ones they are -- each variant records `analyze_owner` -- and the
 * stage 3 gate routes them here rather than skipping them.
 *
 * Eight recognizers override `analyze` upstream. Three of them (`SpacyRecognizer`,
 * `HuggingFaceNerRecognizer`, `MedicalNERRecognizer`) are NLP-engine recognizers this port
 * replaces with GLiNER rather than ports, so they will never appear here.
 */

import type { PatternRecognizerOptions } from '../pattern-recognizer.js';
import type { RecognizerResult } from '../types.js';
import { IbanRecognizer } from './iban-recognizer.js';
import { PhoneRecognizer, ZaPhoneNumberRecognizer } from './phone-recognizer.js';

export { GlinerRecognizer } from './gliner-recognizer.js';
export { IbanRecognizer } from './iban-recognizer.js';
export { PhoneRecognizer, ZaPhoneNumberRecognizer } from './phone-recognizer.js';

/**
 * The only thing the conformance gate needs. Kept structural rather than requiring a base
 * class, because `PhoneRecognizer` has no patterns at all -- upstream it extends
 * `LocalRecognizer`, not `PatternRecognizer`.
 */
export interface Recognizer {
  analyze(text: string, entities?: string[], regexFlags?: number): RecognizerResult[];
  /**
   * Set when `analyze` provably ignores its `nlp_artifacts` argument, as the phone
   * recognizers do -- Presidio threads the parameter through without ever reading it.
   * The conformance gate normally skips NLP-bearing cases; these recognizers can run them,
   * which is worth 26 extra cases of real evidence.
   */
  readonly ignoresNlpArtifacts?: boolean;
}

/** Constructor arguments the gate can supply, read from the recorded variant config. */
export interface RecognizerFactoryOptions extends Partial<PatternRecognizerOptions> {
  config?: Record<string, unknown>;
}

type Factory = (options: RecognizerFactoryOptions) => Recognizer;

const phoneOptions = (options: RecognizerFactoryOptions) => ({
  name: options.name,
  supportedEntity: options.supportedEntity,
  context: options.context,
  supportedRegions: options.config?.supported_regions as string[] | undefined,
  leniency: options.config?.leniency as number | undefined,
});

const SPECIALIZED: Record<string, Factory> = {
  IbanRecognizer: (options) => new IbanRecognizer(options),
  PhoneRecognizer: (options) => new PhoneRecognizer(phoneOptions(options)),
  ZaMobileNumberRecognizer: (options) =>
    new ZaPhoneNumberRecognizer({ ...phoneOptions(options), targetClassification: 'mobile' }),
  ZaTelephoneNumberRecognizer: (options) =>
    new ZaPhoneNumberRecognizer({ ...phoneOptions(options), targetClassification: 'telephone' }),
};

/** The specialized implementation for a recognizer, or undefined if it uses the generic path. */
export function specializedRecognizerFor(name: string): Factory | undefined {
  return SPECIALIZED[name];
}
