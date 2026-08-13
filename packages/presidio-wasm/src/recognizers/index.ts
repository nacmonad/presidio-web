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

import type { PatternRecognizer, PatternRecognizerOptions } from '../pattern-recognizer.js';
import { IbanRecognizer } from './iban-recognizer.js';

export { IbanRecognizer } from './iban-recognizer.js';

type Factory = (options: Partial<PatternRecognizerOptions>) => PatternRecognizer;

const SPECIALIZED: Record<string, Factory> = {
  IbanRecognizer: (options) => new IbanRecognizer(options),
};

/** The specialized implementation for a recognizer, or undefined if it uses the generic path. */
export function specializedRecognizerFor(name: string): Factory | undefined {
  return SPECIALIZED[name];
}
