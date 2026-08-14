/**
 * `PhoneRecognizer` — the second `analyze()` override, and the only recognizer whose
 * detection logic is a whole external library rather than a regex.
 *
 * Presidio delegates to python-phonenumbers' `PhoneNumberMatcher`, which Google also ships
 * as JavaScript; `libphonenumber-js` is a re-implementation of it against the same
 * metadata. That metadata is 156 KB raw / 39 KB gzipped for the `max` bundle — an order of
 * magnitude cheaper than the wink model, and the `max` bundle is required because the
 * South African subclasses classify by number *type*, which `min` omits.
 *
 * Leniency is the one place the two libraries genuinely differ. Google defines four
 * levels; `libphonenumber-js` implements all four in `findNumbers/Leniency.js` but its
 * `PhoneNumberMatcher` constructor rejects everything except `POSSIBLE` and `VALID`, and
 * its `VALID` skips one of Google's two checks (see `nationalPrefixPresentIfRequired`).
 * That gap is closed here; the two strict levels are not, and callers get an explicit
 * error rather than a silently wrong answer.
 */

import { Metadata, PhoneNumberMatcher, type CountryCode, type PhoneNumber } from 'libphonenumber-js/core';
import metadata from 'libphonenumber-js/max/metadata';
import { removeDuplicates } from '../pattern-recognizer.js';
import type { AnalysisExplanation, RecognizerResult } from '../types.js';

/** Presidio's fixed score for every phone match, before context enhancement. */
export const PHONE_SCORE = 0.4;

export const PHONE_CONTEXT = ['phone', 'number', 'telephone', 'cell', 'cellphone', 'mobile', 'call'];

export const DEFAULT_SUPPORTED_REGIONS = ['US', 'GB', 'DE', 'FR', 'IL', 'IN', 'CA', 'BR'];

/** Google's `Leniency` enum, which Presidio passes as a bare integer 0-3. */
const LENIENCY_NAMES = ['POSSIBLE', 'VALID', 'STRICT_GROUPING', 'EXACT_GROUPING'] as const;

/** The two `libphonenumber-js`'s `PhoneNumberMatcher` will accept. */
const SUPPORTED_LENIENCY = new Set(['POSSIBLE', 'VALID']);

export interface PhoneRecognizerOptions {
  name?: string;
  supportedEntity?: string;
  context?: string[];
  supportedRegions?: string[];
  leniency?: number;
  supportedLanguage?: string;
}

interface Candidate {
  start: number;
  end: number;
  number: PhoneNumber;
  /** Region that was being searched when this matched, not the region finally detected. */
  searchRegion: string;
}

/**
 * The parts of `libphonenumber-js`'s metadata classes this file reads.
 *
 * They exist at runtime and are used by the library's own `Leniency.js`, but are absent
 * from the published `.d.ts` because they are considered internal. Declared here rather
 * than cast inline so the shape being relied on is written down in one place.
 */
interface NumberFormat {
  pattern(): string;
  leadingDigitsPatterns(): string[];
  nationalPrefixFormattingRule(): string | undefined;
  usesNationalPrefix(): boolean;
  nationalPrefixIsOptionalWhenFormattingInNationalFormat(): boolean;
}

interface NumberingPlanInternals {
  formats(): NumberFormat[];
}

/**
 * `PhoneNumberMatcher`'s published types omit `leniency` and `v2`, though its constructor
 * reads both -- `leniency` is even documented in its own JSDoc.
 */
type MatcherOptions = ConstructorParameters<typeof PhoneNumberMatcher>[1];

/**
 * Mirrors `chooseFormatForNumber`: the first format whose last leading-digits pattern
 * matches at position 0 and whose full pattern matches the national number.
 */
function chooseFormat(formats: NumberFormat[], nationalNumber: string): NumberFormat | undefined {
  for (const format of formats) {
    const leading = format.leadingDigitsPatterns();
    if (leading.length > 0) {
      const last = leading[leading.length - 1];
      if (nationalNumber.search(last) !== 0) continue;
    }
    if (new RegExp(`^(?:${format.pattern()})$`).test(nationalNumber)) return format;
  }
  return undefined;
}

/**
 * Google's second `VALID` requirement: a number written in national format must carry its
 * national prefix when one is normally written for a number of that type.
 *
 * `libphonenumber-js` has this function but leaves it commented out of `VALID` ("Skipped
 * for simplicity"), and it could not work as written anyway -- it reads
 * `phoneNumber.nationalPrefix`, which this version never populates. So the presence test
 * is done here against the raw matched text instead.
 *
 * This single check accounts for every leniency-1 divergence found against the corpus:
 * without it the Philippine number "9171234567" is accepted even though PH requires the
 * "0" prefix, and the fragment "5552606" is accepted as a German landline.
 */
function nationalPrefixPresentIfRequired(candidate: string, phone: PhoneNumber, meta: Metadata): boolean {
  // Written in international format, so no national prefix is expected.
  const source = (phone as unknown as { __countryCallingCodeSource?: string }).__countryCallingCodeSource;
  if (source !== undefined && source !== 'FROM_DEFAULT_COUNTRY') return true;

  meta.selectNumberingPlan(phone.countryCallingCode as CountryCode);
  const plan = meta.numberingPlan as unknown as NumberingPlanInternals | undefined;
  if (!plan) return true;

  const format = chooseFormat(plan.formats(), phone.nationalNumber);
  // No format matched, or this format never writes a prefix: nothing to require.
  if (!format || !format.nationalPrefixFormattingRule()) return true;
  // Read from the *format*, not the numbering plan. The two differ, and it is what
  // separates Turkey from the Philippines: both have national prefix "0" and an otherwise
  // identical plan, but TR's matching format marks the prefix optional and PH's does not,
  // so Presidio accepts "2121234567" and rejects "9171234567". libphonenumber-js's own
  // (disabled) copy of this check reads the plan-level flag, which cannot make that call.
  if (format.nationalPrefixIsOptionalWhenFormattingInNationalFormat()) return true;
  if (!format.usesNationalPrefix()) return true;

  // A prefix is required. It was present iff parsing stripped something from the front:
  // "09171234567" reduces to the national number 9171234567, "9171234567" does not.
  const digits = candidate.replace(/\D/g, '');
  return digits !== phone.nationalNumber;
}

export class PhoneRecognizer {
  /** Presidio accepts `nlp_artifacts` here and never reads it. */
  readonly ignoresNlpArtifacts = true;
  readonly name: string;
  readonly supportedEntity: string;
  readonly context: string[];
  readonly supportedRegions: string[];
  readonly leniency: number;
  readonly supportedLanguage: string;

  /** See `PatternRecognizer.supportedEntities`; upstream stores the plural. */
  get supportedEntities(): string[] {
    return [this.supportedEntity];
  }

  private meta = new Metadata(metadata);

  constructor(options: PhoneRecognizerOptions = {}) {
    this.name = options.name ?? 'PhoneRecognizer';
    this.supportedEntity = options.supportedEntity ?? 'PHONE_NUMBER';
    this.context = options.context ?? PHONE_CONTEXT;
    this.supportedRegions = options.supportedRegions ?? DEFAULT_SUPPORTED_REGIONS;
    this.leniency = options.leniency ?? 1;
    this.supportedLanguage = options.supportedLanguage ?? 'en';
  }

  /** Every candidate the matcher accepts, across all configured regions. */
  protected candidates(text: string): Candidate[] {
    const name = LENIENCY_NAMES[this.leniency];
    if (!name || !SUPPORTED_LENIENCY.has(name)) {
      throw new Error(
        `leniency ${this.leniency} (${name ?? 'out of range'}) is not supported: ` +
          `libphonenumber-js implements only POSSIBLE (0) and VALID (1)`,
      );
    }

    const found: Candidate[] = [];
    for (const region of this.supportedRegions) {
      const matcher = new PhoneNumberMatcher(
        text,
        { defaultCountry: region as CountryCode, leniency: name, v2: true } as MatcherOptions,
        metadata,
      );
      while (matcher.hasNext()) {
        const match = matcher.next();
        if (!match?.number) continue;
        if (
          name === 'VALID' &&
          !nationalPrefixPresentIfRequired(text.slice(match.startsAt, match.endsAt), match.number, this.meta)
        ) {
          continue;
        }
        found.push({ start: match.startsAt, end: match.endsAt, number: match.number, searchRegion: region });
      }
    }
    return found;
  }

  protected explain(region: string | undefined): AnalysisExplanation {
    return {
      recognizer: 'PhoneRecognizer',
      originalScore: PHONE_SCORE,
      score: PHONE_SCORE,
      textualExplanation: `Recognized as ${region} region phone number, using PhoneRecognizer`,
      scoreContextImprovement: 0,
      supportiveContextWord: '',
    };
  }

  analyze(text: string, _entities?: string[]): RecognizerResult[] {
    const results: RecognizerResult[] = [];
    for (const candidate of this.candidates(text)) {
      // Presidio re-parses the matched span to report the *detected* region in the
      // explanation, falling back to the search region when that parse fails.
      results.push({
        entityType: this.supportedEntity,
        start: candidate.start,
        end: candidate.end,
        score: PHONE_SCORE,
        analysisExplanation: this.explain(candidate.number.country ?? candidate.searchRegion),
      });
    }
    // Unlike IbanRecognizer, this override does apply remove_duplicates -- necessary, since
    // the same span is commonly found under several of the configured regions.
    return removeDuplicates(results);
  }
}

export type LineClassification = 'mobile' | 'telephone';

const MOBILE_TYPES = new Set(['MOBILE', 'FIXED_LINE_OR_MOBILE']);
const TELEPHONE_TYPES = new Set([
  'FIXED_LINE',
  'TOLL_FREE',
  'PREMIUM_RATE',
  'VOIP',
  'SHARED_COST',
  'PERSONAL_NUMBER',
  'UAN',
  'PAGER',
]);

/**
 * South African phone numbers, split by line type.
 *
 * Narrows `PhoneRecognizer` to one region and one classification. Presidio's version drops
 * any match whose detected region is not ZA, then classifies by `number_type`, falling back
 * to an NSN-prefix table when the type is UNKNOWN.
 */
export class ZaPhoneNumberRecognizer extends PhoneRecognizer {
  static readonly REGION = 'ZA';
  static readonly CONTEXT = [
    ...PHONE_CONTEXT,
    'cellular',
    'handset',
    'contact number',
    'landline',
    'tel',
    'home number',
    'work number',
    'office number',
    'sms',
    'whatsapp',
  ];

  readonly targetClassification: LineClassification;

  constructor(options: PhoneRecognizerOptions & { targetClassification: LineClassification }) {
    super({
      ...options,
      context: options.context ?? ZaPhoneNumberRecognizer.CONTEXT,
      supportedRegions: [ZaPhoneNumberRecognizer.REGION],
    });
    this.targetClassification = options.targetClassification;
  }

  analyze(text: string, _entities?: string[]): RecognizerResult[] {
    const results: RecognizerResult[] = [];
    for (const candidate of this.candidates(text)) {
      if (candidate.number.country !== ZaPhoneNumberRecognizer.REGION) continue;
      if (this.classify(candidate.number) !== this.targetClassification) continue;
      results.push({
        entityType: this.supportedEntity,
        start: candidate.start,
        end: candidate.end,
        score: PHONE_SCORE,
        analysisExplanation: this.explain(ZaPhoneNumberRecognizer.REGION),
      });
    }
    return removeDuplicates(results);
  }

  private classify(phone: PhoneNumber): LineClassification | null {
    const type = phone.getType();
    if (type && MOBILE_TYPES.has(type)) return 'mobile';
    if (type && TELEPHONE_TYPES.has(type)) return 'telephone';
    // Python distinguishes "some other known type" (-> null) from UNKNOWN (-> prefix
    // fallback). libphonenumber-js reports UNKNOWN as undefined, so only that reaches here.
    if (type !== undefined) return null;
    return classifyByNsnPrefix(phone.nationalNumber);
  }
}

/** Mirrors `_classify_by_nsn_prefix`; order matters, "80"/"86"/"87" precede the bare "8". */
function classifyByNsnPrefix(nsn: string): LineClassification | null {
  if (!nsn) return null;
  const first = nsn[0];
  if (first === '6' || first === '7') return 'mobile';
  if (nsn.startsWith('80') || nsn.startsWith('86') || nsn.startsWith('87')) return 'telephone';
  if (first === '8') return 'mobile';
  if ('123459'.includes(first)) return 'telephone';
  return null;
}
