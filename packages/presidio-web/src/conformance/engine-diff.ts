/**
 * Stage 5 conformance: does `AnalyzerEngine.analyze` reproduce the full pipeline?
 *
 * Each case records the engine's configuration by hash; `fixtures/engine.json` carries the
 * config bodies, including every registry member with the same fingerprint stage 3 uses.
 * That is what makes a registry reconstructible -- a member is resolved to the exact
 * variant in `fixtures/recognizers/<Class>.json` whose behaviour is already verified, so a
 * failure here is the engine's own logic and not a recognizer's.
 *
 * Comparison is order-insensitive by construction. Upstream's `remove_duplicates` and
 * registry dispatch both round-trip through a `set`, so the order of tied results varies
 * between processes (docs/upstream-findings.md §6). Membership is stable; order is not.
 *
 * Cases are skipped, with counts, when their registry cannot be rebuilt:
 *   nlp        a member is an NLP-engine recognizer this port replaces with GLiNER
 *   test-only  a member is defined inside Presidio's test suite, not the library
 *   unresolved a member's config variant is not in the corpus
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { AnalyzerEngine } from '../analyzer-engine.js';
import { WinkLemmatizer } from '../nlp/wink.js';
import { PatternRecognizer } from '../pattern-recognizer.js';
import { specializedRecognizerFor } from '../recognizers/index.js';
import { RecognizerRegistry, type RegisteredRecognizer } from '../registry.js';
import type { Pattern, RecognizerResult } from '../types.js';
import { validatorsFor } from '../validators/index.js';

/** Replaced by GLiNER rather than ported, so their registries can never be rebuilt here. */
const NLP_RECOGNIZERS = new Set([
  'SpacyRecognizer',
  'HuggingFaceNerRecognizer',
  'MedicalNERRecognizer',
  'ConcreteLMRecognizer',
]);

interface Member {
  class: string;
  config_hash: string;
  config?: Record<string, unknown>;
  supported_entities: string[];
  supported_language: string | null;
  context_words: string[];
  score_thresholds: Record<string, number>;
  analyze_owner: string | null;
  validate_owner?: string | null;
  invalidate_owner?: string | null;
}

interface EngineConfig {
  registry_members?: Member[];
  default_score_threshold?: number;
  supported_languages?: string[];
  /** Class name of the NLP engine backing the request. */
  nlp_engine?: string;
  context_aware_enhancer?: {
    class: string;
    config: Record<string, unknown>;
  };
}

/**
 * Artifacts standing in for whatever NLP engine the recorded run used.
 *
 * Only `SpacyNlpEngine` produces real lemmas. `NlpEngineMock` builds
 * `NlpArtifacts([], [], [], [], None, "en", [])` and `NoOpNlpEngine` is equally empty, so
 * context enhancement can never fire for them -- supplying a real lemmatizer there would
 * boost scores Presidio left alone, which is exactly the failure this replaced.
 *
 * Empty is not the same as absent: with no tokens the enhancer still appends caller
 * context, so `additional_context` can boost where lemmas cannot.
 */
const EMPTY_ARTIFACTS = { tokens: [], tokensIndices: [], lemmas: [], keywords: [] };

interface Case {
  config_hash: string;
  language: string;
  text: string;
  entities_requested: string[];
  score_threshold: number | null;
  call_args?: Record<string, unknown>;
  results: { entity_type: string; start: number; end: number; score: number }[];
}

interface Variant {
  config_hash: string;
  config: Record<string, unknown>;
  supported_entities: string[];
  supported_language: string | null;
  context_words: string[];
}

/** Every captured recognizer variant, keyed by class and config fingerprint. */
function loadVariants(fixturesDir: string): Map<string, Variant> {
  const variants = new Map<string, Variant>();
  const dir = join(fixturesDir, 'recognizers');
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    const data = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    for (const variant of data.variants as Variant[]) {
      variants.set(`${data.recognizer}:${variant.config_hash}`, variant);
    }
  }
  return variants;
}

function usesGenericAnalyze(member: Member): boolean {
  return member.analyze_owner === 'PatternRecognizer' || member.analyze_owner === null;
}

function hasUnportableValidator(member: Member): boolean {
  const owns = (o: string | null | undefined): boolean =>
    o != null && o !== 'PatternRecognizer' && o !== 'EntityRecognizer';
  if (!owns(member.validate_owner) && !owns(member.invalidate_owner)) return false;
  return Object.keys(validatorsFor(member.class)).length === 0;
}

/** Resolve a member's config from stage 3 variants or inline member capture. */
function resolveMemberConfig(
  member: Member,
  variants: Map<string, Variant>,
): Record<string, unknown> | null {
  const variant = variants.get(`${member.class}:${member.config_hash}`);
  if (variant) return variant.config;

  // Recognizers tested exclusively through AnalyzerEngine (e.g. the US healthcare
  // recognizers added in 2.2.366) carry no standalone stage 3 file; build them from
  // the inline config recorded on the registry member when they use a portable path.
  if (!member.config) return null;
  const specialized = specializedRecognizerFor(member.class);
  if (!usesGenericAnalyze(member) && !specialized) return null;
  if (hasUnportableValidator(member)) return null;
  const hasPatterns =
    Array.isArray(member.config.patterns) && member.config.patterns.length > 0;
  const hasDenyList =
    Array.isArray(member.config.deny_list) && member.config.deny_list.length > 0;
  if (!specialized && !hasPatterns && !hasDenyList) return null;
  return member.config;
}

function buildRecognizer(member: Member, config: Record<string, unknown>): RegisteredRecognizer {
  const options = {
    name: member.class,
    supportedEntity: member.supported_entities[0],
    patterns: (config.patterns as Pattern[]) ?? [],
    denyList: config.deny_list as string[] | undefined,
    denyListScore: config.deny_list_score as number | undefined,
    context: member.context_words,
    supportedLanguage: member.supported_language ?? 'en',
    globalRegexFlags: (config.global_regex_flags as number) ?? 26,
    config,
  };

  const specialized = specializedRecognizerFor(member.class);
  const inner = specialized ? specialized(options) : new PatternRecognizer(options);

  return {
    name: member.class,
    supportedEntities: member.supported_entities,
    supportedLanguage: member.supported_language ?? 'en',
    context: member.context_words,
    scoreThresholds: member.score_thresholds,
    analyze: (text, entities, regexFlags) => inner.analyze(text, entities, regexFlags),
  };
}

const round = (n: number): number => Math.round(n * 1e6) / 1e6;

const shape = (results: { entityType: string; start: number; end: number; score: number }[]): string =>
  JSON.stringify(
    results
      .map((r) => [r.entityType, r.start, r.end, round(r.score)] as const)
      .sort((a, b) => a[1] - b[1] || a[2] - b[2] || a[0].localeCompare(b[0])),
  );

const expectedShape = (results: Case['results']): string =>
  JSON.stringify(
    results
      .map((r) => [r.entity_type, r.start, r.end, round(r.score)] as const)
      .sort((a, b) => a[1] - b[1] || a[2] - b[2] || a[0].localeCompare(b[0])),
  );

export function run(fixturesDir: string): number {
  const corpus: { configs: Record<string, EngineConfig>; cases: Case[] } = JSON.parse(
    readFileSync(join(fixturesDir, 'engine.json'), 'utf8'),
  );
  const variants = loadVariants(fixturesDir);
  const lemmatizer = new WinkLemmatizer();

  let agreed = 0;
  let mismatched = 0;
  const skipped = { nlp: 0, testOnly: 0, unresolved: 0 };
  const unresolvedNames = new Set<string>();
  const samples: string[] = [];

  for (const testCase of corpus.cases) {
    const config = corpus.configs[testCase.config_hash];
    const members = config?.registry_members ?? [];

    if (members.some((m) => NLP_RECOGNIZERS.has(m.class))) {
      skipped.nlp++;
      continue;
    }

    const resolvedConfigs = members.map((m) => resolveMemberConfig(m, variants));
    const missing = members.filter((_, i) => resolvedConfigs[i] === null);
    if (missing.length > 0) {
      // A recognizer with no fixture file at all is defined in the test suite; one with a
      // file but no matching variant was constructed in a way the corpus never captured.
      const testOnly = missing.some((m) => ![...variants.keys()].some((k) => k.startsWith(`${m.class}:`)));
      if (testOnly) skipped.testOnly++;
      else skipped.unresolved++;
      for (const m of missing) unresolvedNames.add(`${m.class}:${m.config_hash}`);
      continue;
    }

    const registry = new RecognizerRegistry(
      members.map((m, i) => buildRecognizer(m, resolvedConfigs[i] as Record<string, unknown>)),
    );
    const enhCfg = config.context_aware_enhancer?.config;
    const engine = new AnalyzerEngine({
      registry,
      defaultScoreThreshold: config.default_score_threshold ?? 0,
      supportedLanguages: config.supported_languages ?? ['en'],
      lemmatizer,
      contextEnhancerOptions: enhCfg
        ? {
            contextSimilarityFactor: enhCfg.context_similarity_factor as number | undefined,
            minScoreWithContextSimilarity: enhCfg.min_score_with_context_similarity as
              | number
              | undefined,
            contextPrefixCount: enhCfg.context_prefix_count as number | undefined,
            contextSuffixCount: enhCfg.context_suffix_count as number | undefined,
            contextMatchingMode: enhCfg.context_matching_mode as
              | 'substring'
              | 'whole_word'
              | undefined,
          }
        : undefined,
    });

    const usesRealNlp = config.nlp_engine === 'SpacyNlpEngine';

    const args = testCase.call_args ?? {};
    const rawAdHoc = (args.ad_hoc_recognizers as
      | {
          class: string;
          config?: Record<string, unknown>;
          supported_entities?: string[];
          supported_language?: string | null;
          context_words?: string[];
          score_thresholds?: Record<string, number>;
        }[]
      | undefined) ?? [];
    const adHocRecognizers: RegisteredRecognizer[] = rawAdHoc
      .filter((r) => r.config)
      .map((r) =>
        buildRecognizer(
          {
            class: r.class,
            config_hash: '',
            config: r.config,
            supported_entities: r.supported_entities ?? testCase.entities_requested,
            supported_language: r.supported_language ?? testCase.language,
            context_words: r.context_words ?? [],
            score_thresholds: r.score_thresholds ?? {},
            analyze_owner: 'PatternRecognizer',
          },
          r.config as Record<string, unknown>,
        ),
      );

    const actual: RecognizerResult[] = engine.analyze(testCase.text, testCase.language, {
      entities: testCase.entities_requested.length > 0 ? testCase.entities_requested : undefined,
      scoreThreshold: testCase.score_threshold ?? undefined,
      adHocRecognizers: adHocRecognizers.length > 0 ? adHocRecognizers : undefined,
      context: args.context as string[] | undefined,
      allowList: args.allow_list as string[] | undefined,
      allowListMatch: (args.allow_list_match as 'exact' | 'regex') ?? 'exact',
      regexFlags: args.regex_flags as number | undefined,
      nlpArtifacts: usesRealNlp ? undefined : EMPTY_ARTIFACTS,
    });

    if (shape(actual) === expectedShape(testCase.results)) {
      agreed++;
    } else {
      mismatched++;
      if (samples.length < 15) {
        samples.push(
          `${JSON.stringify(testCase.text.slice(0, 64))}  entities=${JSON.stringify(testCase.entities_requested)}\n` +
            `      py: ${expectedShape(testCase.results)}\n` +
            `      js: ${shape(actual)}`,
        );
      }
    }
  }

  console.log(`stage 5 -- AnalyzerEngine conformance\n`);
  console.log(`  agreed              ${agreed}`);
  console.log(`  MISMATCH            ${mismatched}`);
  console.log(`  skipped (nlp)       ${skipped.nlp}   registry holds a recognizer GLiNER replaces`);
  console.log(`  skipped (test-only) ${skipped.testOnly}   registry holds a recognizer defined in presidio's tests`);
  console.log(`  skipped (unresolved)${skipped.unresolved}   a member's config variant is not in the corpus`);
  if (unresolvedNames.size) {
    console.log(`\n  unresolved members: ${[...unresolvedNames].sort().join(', ')}`);
  }
  if (samples.length) {
    console.log(`\n  samples:\n`);
    for (const s of samples) console.log('    ' + s);
  }
  return mismatched;
}

const fixtures = process.argv[2] ?? new URL('../../../../fixtures', import.meta.url).pathname;
process.exit(run(fixtures) === 0 ? 0 : 1);
