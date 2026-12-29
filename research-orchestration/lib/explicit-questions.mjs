// SPDX-License-Identifier: AGPL-3.0-only
import { PLAN_MAX_ENTRIES_PER_LIST, validatePlanInput } from './plan-contract.mjs';
import { AUTH_CLASS_SESSION, CAPABILITY_SEARCH, COMPLETENESS_UNKNOWN, createProviderSeam } from './provider-seam.mjs';

// A user-supplied scope is not a model proposal or an assertion that these
// questions are accessible. The normal session capture and verifier decide that.
export function explicitQuestions(topic, raw) {
  const questionIds = Object.freeze(raw.split(',').map(id => id.trim()));
  if (questionIds.length > PLAN_MAX_ENTRIES_PER_LIST ||
      questionIds.some(id => !/^[1-9]\d{0,19}$/.test(id)) ||
      new Set(questionIds).size !== questionIds.length) {
    throw new RangeError(`--questions 需要 1 至 ${PLAN_MAX_ENTRIES_PER_LIST} 个不重复的正整数问题 ID，逗号分隔，每个最多 20 位`);
  }
  const checked = validatePlanInput({
    schemaVersion: 1,
    queryVariants: [topic], aspects: [topic],
    entities: [], opposingFramings: [], terminologyVariants: [],
    sourceGroupIntents: questionIds.map(groupKey => ({ intent: topic, groupKey, constraints: [] })),
  });
  if (!checked.ok) throw new RangeError('--questions 需要符合研究计划约束的简短主题');

  const providerId = 'operator-question-list';
  const adapter = {
    providerId, capability: CAPABILITY_SEARCH, authClass: AUTH_CLASS_SESSION,
    retrieve() {
      return {
        ok: true, provider_id: providerId, capability: CAPABILITY_SEARCH, auth_class: AUTH_CLASS_SESSION,
        retrieved_at: new Date().toISOString(),
        items: questionIds.map((questionId, i) => ({
          identity: { kind: 'candidate', questionId },
          provenance: { route: 'operator:question-list', rank: i + 1, rankOrigin: 'operator_order' },
          source_url: null, facts: {},
        })),
        completeness: { status: COMPLETENESS_UNKNOWN, evidence: { basis: 'user_supplied_ids_no_search' } },
      };
    },
  };
  return {
    questionIds, plan: checked.plan, seam: createProviderSeam({ adapters: [adapter] }),
    config: { maxRetrievalRounds: 1 },
  };
}
