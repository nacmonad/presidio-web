import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { enhanceUsingContext, type NlpArtifacts } from './context-enhancer.js';

const artifacts: NlpArtifacts = {
  tokens: ['Use', '123456', 'as', 'your', 'ticket'],
  tokensIndices: [0, 4, 11, 14, 19],
  lemmas: ['use', '123456', 'as', 'your', 'ticket'],
  keywords: ['use', '123456', 'ticket'],
};

const baseResult = {
  entityType: 'TICKET_ID',
  start: 4,
  end: 10,
  score: 0.3,
  analysisExplanation: {
    recognizer: 'TicketRecognizer',
    originalScore: 0.3,
    score: 0.3,
    scoreContextImprovement: 0,
    supportiveContextWord: '',
  },
};

test('a partial options object with explicit undefined keys keeps defaults', () => {
  const [out] = enhanceUsingContext(
    [baseResult],
    artifacts,
    [{ context: ['ticket'] }],
    [],
    {
      contextSimilarityFactor: undefined,
      minScoreWithContextSimilarity: undefined,
      contextPrefixCount: 0,
      contextSuffixCount: 3,
      contextMatchingMode: undefined,
    },
  );
  assert.equal(out.score.toFixed(2), '0.65');
  assert.equal(out.analysisExplanation?.supportiveContextWord, 'ticket');
});

test('explicit options override defaults', () => {
  const [out] = enhanceUsingContext(
    [baseResult],
    artifacts,
    [{ context: ['ticket'] }],
    [],
    {
      contextSimilarityFactor: 0.2,
      minScoreWithContextSimilarity: 0.4,
      contextPrefixCount: 0,
      contextSuffixCount: 3,
    },
  );
  assert.equal(out.score.toFixed(2), '0.50');
});
