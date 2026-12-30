#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Read-only comparison. A matching topic or count is not a matching corpus.
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readState, STAGE_COMPLETE } from '../lib/state.mjs';
import { validateCompleteReuseClosure } from '../lib/p1-reuse-closure.mjs';
import { loadReportModel } from '../lib/report.mjs';
import { computeMetrics, readEvents, EVAL_DIR, HUMAN_SCORES_FILENAME } from './run-scoring.mjs';

function arm(workDir, mode) {
  const state = readState(workDir);
  if (state?.stage !== STAGE_COMPLETE) return null;
  const info = JSON.parse(fs.readFileSync(path.join(workDir, 'replay-info.json'), 'utf8'));
  if (info.analysisMode !== mode || !info.baseline?.runId || info.outcome?.ok !== true ||
      info.outcome.runId !== state.runId || info.baseline.planHash !== state.p1FinalCoveragePlanHash ||
      info.fidelity?.ok !== true || info.fidelity.corpusMatches !== true) return null;
  const checked = validateCompleteReuseClosure({ workDir, state, boundPlanHash: state.p1FinalCoveragePlanHash });
  if (!checked.valid) return null;
  const events = readEvents(workDir);
  if (events.findLast(e => e.event === 'per_group_analysis_complete')?.analysisMode !== mode) return null;
  const metrics = computeMetrics(loadReportModel(workDir), { events });
  const resumed = info.resumed === true || info.checkpoints?.reused > 0 ||
    (info.resumed === undefined && info.checkpoints?.splits > 0);
  const scores = path.join(workDir, EVAL_DIR, HUMAN_SCORES_FILENAME);
  const human = fs.existsSync(scores) ? JSON.parse(fs.readFileSync(scores, 'utf8')) : null;
  const identity = {
    baseline: info.baseline.runId,
    run: state.runId,
    plan: state.p1FinalCoveragePlanHash,
    selected: checked.coverageFinal.doubleDefense.t14PreSynthesisGuard.selectedVerifiedSourceSetIdentity,
    answers: Object.values(checked.multiGroupState.groups).map(g => [g.questionId, g.artifactHashes.answersJson]).sort(),
  };
  return {
    identity,
    human: human?.analysisHash === metrics.analysisHash && human.goldStatus === 'reviewed' ? human : null,
    summary: {
      analyzed: metrics.analysis.analyzedCount, cited: metrics.citations.cited,
      citationCoverage: metrics.citations.coverage, multiSource: metrics.claims.multiSource,
      costScope: resumed ? 'resumed_partial' : 'single_process',
      calls: resumed ? null : metrics.cost.calls,
      inputTokens: !resumed && metrics.cost.tokensComplete ? metrics.cost.inputTokens : null,
      outputTokens: !resumed && metrics.cost.tokensComplete ? metrics.cost.outputTokens : null,
      elapsedMs: resumed ? null : metrics.time.composeMs,
    },
  };
}

function compare(single, chunked) {
  if (!single || !chunked) return { ok: false, error: 'INVALID_REPLAY' };
  if (!isDeepStrictEqual(single.identity, chunked.identity)) return { ok: false, error: 'INPUT_MISMATCH' };
  const scored = single.human?.goldHash && single.human.goldHash === chunked.human?.goldHash;
  const view = ({ summary, human }) => ({
    ...summary,
    quality: scored ? {
      recall: human.goldRecall.score, faithfulness: human.faithfulness.score, rubric: human.rubric.mean,
    } : null,
  });
  return { ok: true, single: view(single), chunked: view(chunked) };
}

const args = process.argv.slice(2);
if (args.length !== 2 || args.includes('--help')) {
  console.log('用法：node research-orchestration/evaluation/compare-replays.mjs <single 目录> <chunked 目录>');
  process.exitCode = args.includes('--help') ? 0 : 2;
} else {
  try {
    const pair = compare(arm(path.resolve(args[0]), 'single'), arm(path.resolve(args[1]), 'chunked'));
    console.log(JSON.stringify(pair, null, 2));
    process.exitCode = pair.ok ? 0 : 1;
  } catch {
    console.log(JSON.stringify({ ok: false, error: 'INVALID_REPLAY' }));
    process.exitCode = 1;
  }
}
