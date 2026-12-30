// SPDX-License-Identifier: AGPL-3.0-only
import { buildRealSourceContentLoader } from './rce-provenance-adapter.mjs';
import {
  DEFAULT_MAX_BATCH_CHARS, DEFAULT_MAX_BATCH_SOURCES, SAFE_PROJECTION_VERSION,
  partitionIntoBatches, projectGroupSources,
} from './per-group-claim-extraction.mjs';
import { CorpusInputError } from './local-captures.mjs';

// Count the same strings the analyzer sends, including separators. These are
// UTF-16 lengths of user content, not tokens, prices or context guarantees.
export async function projectionBudget(corpus, manifest, workDir, captures) {
  const sourceContentLoader = buildRealSourceContentLoader({ manifest, artifactsRoot: workDir });
  const groups = new Map(corpus.corpus.groups.map(group => [group.groupId, group]));
  const summary = [];
  for (const [questionId, { verdict }] of captures) {
    const groupId = manifest.groups.find(entry => entry.questionId === questionId)?.groupId;
    const group = groups.get(groupId);
    if (!group) throw new CorpusInputError('MISSING_GROUP');
    const { sections, metadataOnlyCount } = await projectGroupSources({ group, groupId, sourceContentLoader });
    const batches = partitionIntoBatches(sections);
    const sizes = batches.map(batch => batch.map(i => sections[i]).join('\n').length);
    summary.push({
      questionId, captured: verdict.capturedAnswerCount, reported: verdict.reportedAnswerCount,
      countMismatch: verdict.countMismatch, selected: sections.length, metadataOnly: metadataOnlyCount,
      excluded: group.accounting.exclusionReasonCategories,
      projectionVersion: SAFE_PROJECTION_VERSION,
      singleChars: sections.join('\n').length, batches: sizes.length,
      largestBatchChars: Math.max(...sizes), oversizedSources: sections.filter(s => s.length > DEFAULT_MAX_BATCH_CHARS).length,
      maxBatchChars: DEFAULT_MAX_BATCH_CHARS, maxBatchSources: DEFAULT_MAX_BATCH_SOURCES,
    });
  }
  return summary;
}
