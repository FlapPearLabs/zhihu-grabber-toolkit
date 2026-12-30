#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
/**
 * evaluation/replay-analysis.mjs — re-run the analysis of a finished run.
 *
 * Runs the full P1 pipeline again into a NEW work directory, but feeds it the
 * baseline's recorded inputs instead of the network:
 *
 *   - the baseline's research plan (no planner call);
 *   - search: every (provider, query) call is answered from the baseline's
 *     accumulated pool, with the recorded ranks, facts and completeness
 *     (search titles are not replayed: they are only trusted from the real
 *     search client, see lib/provider-title-origin.mjs);
 *   - capture: the baseline's capture files (answers.json, answers.md,
 *     .progress.json), byte for byte; handoff.json is regenerated;
 *   - selection: the same answer-count limit, and a clarification (when the
 *     selector asks for one) answered with the baseline's chosen groups.
 *
 * Everything after capture is real: verification, local embeddings, the
 * corpus, the per-group analysis (single or chunked), synthesis and the report.
 * Running the same baseline once per analysis mode therefore compares the
 * analysis layer on identical inputs; score the replay directories with
 * score-run.mjs as usual.
 *
 * The replay checks itself and records the result in replay-info.json:
 * the selected groups and the analysed corpus must equal the baseline's, and
 * no search call may be missing from the recording. A replay whose fidelity
 * fails is still written but exits 1.
 *
 * One deviation, disclosed in replay-info.json: when a captured answers.json
 * has an empty question title, the baseline embedded the search-result title
 * instead (group_title_fallback); the replay cannot replay that title, so it
 * writes the same title (" - 知乎" removed) into the copied answers.json.
 *
 * Usage:
 *   node research-orchestration/evaluation/replay-analysis.mjs <baselineDir> --out <dir>
 *        [--analysis single|chunked] [--resume-from <previousDir>] [--model <provider>/<id>] [--base-url <url>] [--json]
 * Exit codes: 0 replay complete and faithful · 1 failure or fidelity mismatch · 2 usage error.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { composeP1Research } from '../lib/p1-runtime-composer.mjs';
import { createProviderSeam, CAPABILITY_SEARCH, CAPABILITY_CAPTURE, AUTH_CLASS_SESSION } from '../lib/provider-seam.mjs';
import { loadPlan } from '../lib/plan-contract.mjs';
import { BATCH_MAX_TOKENS, LARGE_OUTPUT_MAX_TOKENS, parseModelSpec, validateBaseUrl } from '../lib/model-runtime.mjs';
import { deliverReport } from '../lib/report.mjs';
import { createChunkedCheckpoints } from './chunked-checkpoints.mjs';
import { MAX_FINAL_MERGE_CLAIMS, MAX_MERGE_CLAIMS } from '../lib/per-group-claim-extraction.mjs';
import { readCaptures } from '../lib/local-captures.mjs';
import { sha256File } from '../lib/state.mjs';
import { isCanonicalQuestionId } from '../lib/source-group-selection.mjs';
import { validateCoverageState } from '../lib/coverage-state.mjs';
import { loadMultiGroupState } from '../lib/multi-group-execution.mjs';

export const REPLAY_INFO_FILENAME = 'replay-info.json';
const POOL_REL = path.join('retrieval-rounds', 'accumulated-pool.json');
const DECISION_FILE = 'source-group-selection-decision.json';
const STATE_FILE = 'orchestration-state.json';
const COVERAGE_FILE = 'coverage-state.json';
const CAPTURE_PROVIDER = 'zhihu-session-capture';

export class ReplayError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function readJson(file, what) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new ReplayError('BASELINE_INCOMPLETE', `${what} is missing or unreadable: ${path.basename(file)}`);
  }
}

const channelKey = (providerId, query) => `${providerId}\u0000${query}`;
const searchTitle = (title) => (typeof title === 'string' ? title.replace(/\s*-\s*知乎\s*$/u, '').trim() : '');

/** Everything a replay needs from a baseline directory, validated. */
export function loadBaseline(baselineDir) {
  const dir = path.resolve(baselineDir);
  const plan = loadPlan(dir);
  if (!plan.ok) throw new ReplayError('BASELINE_INCOMPLETE', `baseline research plan unusable (${plan.reason})`);
  const state = readJson(path.join(dir, STATE_FILE), 'baseline state');
  if (typeof state.topic !== 'string' || state.topic.trim() === '') throw new ReplayError('BASELINE_INCOMPLETE', 'baseline state has no topic');
  const pool = readJson(path.join(dir, POOL_REL), 'baseline accumulated pool');
  const decision = readJson(path.join(dir, DECISION_FILE), 'baseline selection decision');
  if (!Array.isArray(pool.channels) || !Array.isArray(pool.candidates)) throw new ReplayError('BASELINE_INCOMPLETE', 'baseline pool has no channels/candidates');
  if (decision.verdict !== 'auto' || !Array.isArray(decision.selectedGroups)) {
    throw new ReplayError('BASELINE_INCOMPLETE', 'baseline selection is not final');
  }
  // The selector emits the canonical question string as both IDs. Reject
  // coerced keys (e.g. ["100"] and 100) before indexing any saved record.
  const selectedGroupIds = decision.selectedGroups.map(g => {
    if (!isCanonicalQuestionId(g?.questionId) || g.groupId !== g.questionId) {
      throw new ReplayError('BASELINE_INCOMPLETE', 'invalid baseline group identity');
    }
    return g.questionId;
  });
  if (!selectedGroupIds.length || new Set(selectedGroupIds).size !== selectedGroupIds.length) {
    throw new ReplayError('BASELINE_INCOMPLETE', 'invalid baseline question identities');
  }
  const coverageFile = path.join(dir, COVERAGE_FILE);
  const coverage = readJson(coverageFile, 'baseline coverage');
  const set = coverage?.analysisCoverage?.selectedCorpusSourceSet;
  if (!validateCoverageState(coverage).ok || coverage.planHash !== plan.planHash ||
      !Array.isArray(set) || !set.length || set.some(ref => typeof ref !== 'string' || !/^asrc-[0-9a-f]{24}$/.test(ref)) ||
      new Set(set).size !== set.length || !state.hashes?.coverageState ||
      sha256File(coverageFile) !== state.hashes.coverageState) {
    throw new ReplayError('BASELINE_INCOMPLETE', 'baseline has no intact selected corpus');
  }
  const corpusSourceSet = [...set].sort();
  const verified = readCaptures(path.join(dir, 'zhihu'), selectedGroupIds);
  const captureState = loadMultiGroupState(dir);
  if (!captureState || captureState.planHash !== plan.planHash) {
    throw new ReplayError('BASELINE_INCOMPLETE', 'invalid baseline capture state');
  }
  for (const questionId of selectedGroupIds) {
    const recorded = captureState.groups[questionId];
    const bytes = verified.get(questionId).files.get('answers.json');
    if (recorded?.questionId !== questionId || recorded?.artifactHashes?.answersJson !==
        createHash('sha256').update(bytes).digest('hex')) {
      throw new ReplayError('BASELINE_INCOMPLETE', 'captured answers no longer match the baseline');
    }
  }
  const captures = new Map([...verified].map(([id, capture]) => [id, capture.files]));
  return {
    dir,
    topic: state.topic,
    searchSource: state.searchSource === 'web' ? 'web' : 'official',
    plan: plan.plan,
    planHash: plan.planHash,
    pool,
    selectedGroupIds,
    forcedGroupIds: decision.clarification?.forcedGroupIds ?? null,
    maxGroupAnswers: Number.isInteger(decision.maxGroupAnswers) ? decision.maxGroupAnswers : null,
    captures,
    corpusSourceSet,
    baselineStage: state.stage ?? null,
    baselineRunId: state.runId ?? null,
  };
}

/** Search adapters that answer every (provider, query) call from the recorded pool. */
export function replaySearchSeam(pool, { onMiss = () => {} } = {}) {
  const channels = new Map();
  for (const record of pool.channels) {
    const { providerId, query } = record.channel ?? {};
    channels.set(channelKey(providerId, query), { record, items: [] });
  }
  for (const candidate of pool.candidates) {
    for (const rank of candidate.ranks ?? []) {
      const entry = channels.get(channelKey(rank.channel?.providerId, rank.channel?.query));
      if (!entry) continue;
      const facts = {};
      if (typeof candidate.facts?.contentType === 'string') facts.contentType = candidate.facts.contentType;
      if (Number.isInteger(candidate.facts?.answerCount)) facts.answerCount = candidate.facts.answerCount;
      entry.items.push({
        identity: { kind: 'candidate', questionId: String(candidate.identity.questionId) },
        provenance: { route: rank.route, rank: rank.rank, rankOrigin: rank.rankOrigin },
        source_url: candidate.source_url ?? null,
        facts,
      });
    }
  }
  for (const entry of channels.values()) entry.items.sort((a, b) => a.provenance.rank - b.provenance.rank);

  const providers = new Map();
  for (const { record } of channels.values()) {
    const { providerId } = record.channel;
    if (!providers.has(providerId)) providers.set(providerId, record.auth_class);
  }
  const adapters = [...providers].map(([providerId, authClass]) => ({
    providerId,
    capability: CAPABILITY_SEARCH,
    authClass,
    retrieve({ query }) {
      const entry = channels.get(channelKey(providerId, query));
      const base = { provider_id: providerId, capability: CAPABILITY_SEARCH, auth_class: authClass };
      if (!entry) {
        onMiss({ providerId, query });
        return { ...base, ok: false, retrieved_at: new Date().toISOString(), items: [],
          failure: { code: 'REPLAY_NOT_RECORDED', class: 'replay' } };
      }
      const { record, items } = entry;
      if (record.ok === false) {
        return { ...base, ok: false, retrieved_at: record.retrievedAt, items: [],
          failure: { code: 'REPLAYED_PROVIDER_FAILURE', class: 'replay' } };
      }
      return { ...base, ok: true, retrieved_at: record.retrievedAt, items: structuredClone(items),
        completeness: structuredClone(record.completeness) };
    },
  }));
  return createProviderSeam({ adapters });
}

/** Capture adapter that writes the baseline's capture files (title filled only where the baseline fell back). */
export function replayCaptureAdapter(baseline, { titleFills }) {
  const titles = new Map(baseline.pool.candidates.map((c) => [String(c.identity?.questionId), searchTitle(c.facts?.title)]));
  return {
    providerId: CAPTURE_PROVIDER,
    capability: CAPABILITY_CAPTURE,
    authClass: AUTH_CLASS_SESSION,
    retrieve({ questionId, outDir }) {
      const qid = String(questionId);
      const base = { provider_id: CAPTURE_PROVIDER, capability: CAPABILITY_CAPTURE, auth_class: AUTH_CLASS_SESSION, retrieved_at: new Date().toISOString() };
      const files = baseline.captures.get(qid);
      if (!files) {
        return { ...base, ok: false, items: [], failure: { code: 'REPLAY_NOT_CAPTURED', class: 'replay' } };
      }
      const doc = JSON.parse(files.get('answers.json').toString('utf8'));
      const dir = path.join(outDir, qid);
      fs.mkdirSync(dir, { recursive: true });
      for (const [name, bytes] of files) fs.writeFileSync(path.join(dir, name), bytes);
      if ((typeof doc.questionTitle !== 'string' || doc.questionTitle.trim() === '') && titles.get(qid)) {
        doc.questionTitle = titles.get(qid);
        fs.writeFileSync(path.join(dir, 'answers.json'), `${JSON.stringify(doc, null, 2)}\n`);
        titleFills.push(qid);
      }
      return {
        ...base,
        ok: true,
        items: [{
          identity: { kind: 'group', questionId: qid },
          provenance: { route: 'replay-capture', rank: 1, rankOrigin: 'baseline_capture' },
          facts: { capturedAnswerCount: Array.isArray(doc.answers) ? doc.answers.length : 0 },
        }],
        completeness: { status: 'complete', evidence: { basis: 'baseline_capture_replay' } },
      };
    },
  };
}

function sameSet(a, b) {
  const x = [...a].sort();
  const y = [...b].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/**
 * Replay one baseline into outDir (must not exist or be empty).
 * Injectables (runtime, embeddingProvider, runner) are for tests; the CLI uses
 * the real model, local embeddings and the real verify/handoff scripts.
 */
export async function replayAnalysis(baselineDir, {
  outDir,
  resumeFrom = null,
  batchMaxTokens,
  splitTruncated = false,
  compactSynthesis = false,
  maxRequests = null,
  finalMergeLimit,
  analysisMode = 'single',
  analysisOptions = null,
  model = null,
  modelBaseUrl = null,
  operatorSelected = false,
  runtime = null,
  embeddingProvider = null,
  runner = null,
  fetchImpl = fetch,
} = {}) {
  if (typeof outDir !== 'string' || outDir === '') throw new ReplayError('USAGE', 'outDir is required');
  if (maxRequests !== null && (!Number.isSafeInteger(maxRequests) || maxRequests < 1 || runtime)) {
    throw new ReplayError('USAGE', '--max-requests requires a positive integer and the managed runtime');
  }
  if (splitTruncated && analysisMode !== 'chunked') throw new ReplayError('USAGE', '--split-truncated requires --analysis chunked');
  if (finalMergeLimit !== undefined && (analysisMode !== 'chunked' || !Number.isSafeInteger(finalMergeLimit) ||
      finalMergeLimit < MAX_MERGE_CLAIMS || finalMergeLimit > MAX_FINAL_MERGE_CLAIMS)) {
    throw new ReplayError('USAGE', `--final-merge-limit requires chunked and ${MAX_MERGE_CLAIMS}–${MAX_FINAL_MERGE_CLAIMS}`);
  }
  if (batchMaxTokens !== undefined && (analysisMode !== 'chunked' || !Number.isSafeInteger(batchMaxTokens) ||
      batchMaxTokens < 1 || batchMaxTokens > LARGE_OUTPUT_MAX_TOKENS)) {
    throw new ReplayError('USAGE', `--batch-max-tokens requires --analysis chunked and an integer from 1 to ${LARGE_OUTPUT_MAX_TOKENS}`);
  }
  if (resumeFrom !== null && (analysisMode !== 'chunked' || typeof resumeFrom !== 'string' || !resumeFrom.trim())) {
    throw new ReplayError('USAGE', '--resume-from requires a previous directory and --analysis chunked');
  }
  const out = path.resolve(outDir);
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) throw new ReplayError('OUT_NOT_EMPTY', 'output directory is not empty');
  const baseline = loadBaseline(baselineDir);
  if (path.resolve(baseline.dir) === out) throw new ReplayError('USAGE', 'output directory must differ from the baseline');

  const misses = [];
  const titleFills = [];
  const usage = [];
  const requestBudget = maxRequests === null ? null : { limit: maxRequests, used: 0, exhausted: false };
  const chunkedCheckpoints = analysisMode === 'chunked'
    ? createChunkedCheckpoints({ baseline, out, resumeFrom, splitTruncated }) : null;
  const common = {
    topic: baseline.topic,
    workDir: out,
    searchSource: baseline.searchSource,
    seam: replaySearchSeam(baseline.pool, { onMiss: (m) => misses.push(m) }),
    captureAdapter: replayCaptureAdapter(baseline, { titleFills }),
    runner,
    embeddingProvider,
    runtime,
    model,
    modelBaseUrl,
    operatorSelected,
    fetchImpl,
    usageSink: usage,
    chunkedCheckpoints,
    compactSynthesis,
    finalMergeLimit,
    batchMaxTokens,
    requestBudget,
    maxGroupAnswers: baseline.maxGroupAnswers,
    analysisMode,
    ...(analysisOptions ? { analysisOptions } : {}),
  };

  let result = await composeP1Research({ ...common, plan: baseline.plan, restart: true });
  let clarified = false;
  if (!result.ok && result.clarificationRequired) {
    const force = baseline.forcedGroupIds ?? baseline.selectedGroupIds;
    clarified = true;
    result = await composeP1Research({
      ...common,
      clarificationResponse: { schemaVersion: 1, binding: result.clarificationRequest.binding, clarification: { forceGroupIds: force } },
    });
  }

  let selectedGroupIds = null;
  let corpusSourceSet = null;
  try {
    selectedGroupIds = JSON.parse(fs.readFileSync(path.join(out, DECISION_FILE), 'utf8')).selectedGroups.map((g) => String(g.questionId));
  } catch { /* the replay failed before selection */ }
  try {
    const set = JSON.parse(fs.readFileSync(path.join(out, COVERAGE_FILE), 'utf8')).analysisCoverage?.selectedCorpusSourceSet;
    if (Array.isArray(set) && set.length > 0) corpusSourceSet = [...set].sort();
  } catch { /* no corpus yet */ }

  const fidelity = {
    selectionMatches: selectedGroupIds !== null && sameSet(selectedGroupIds, baseline.selectedGroupIds),
    corpusMatches: corpusSourceSet !== null && sameSet(corpusSourceSet, baseline.corpusSourceSet),
    unrecordedSearches: misses,
  };
  fidelity.ok = fidelity.selectionMatches && fidelity.corpusMatches && misses.length === 0;

  const { report, reportError } = result.ok ? deliverReport(out) : {};
  const info = {
    schemaVersion: 1,
    type: 'p1-analysis-replay',
    baseline: { runId: baseline.baselineRunId, stage: baseline.baselineStage, planHash: baseline.planHash },
    analysisMode,
    clarified,
    resumed: resumeFrom !== null,
    ...(chunkedCheckpoints ? { pendingSplitBinding: chunkedCheckpoints.pendingSplitBinding } : {}),
    ...(requestBudget ? { requestBudget } : {}),
    ...(compactSynthesis ? { compactSynthesis: true } : {}),
    ...(chunkedCheckpoints ? { finalMergeLimit: finalMergeLimit ?? MAX_MERGE_CLAIMS } : {}),
    ...(chunkedCheckpoints ? { checkpoints: chunkedCheckpoints.stats, batchMaxTokens: batchMaxTokens ?? BATCH_MAX_TOKENS } : {}),
    titleFilledFromSearch: titleFills,
    fidelity,
    // Failed runs have no research-result.json. Keep the same sanitized
    // attempt records here, without saving partial replies or provider errors.
    ...(usage.length ? { usage } : {}),
    outcome: result.ok ? { ok: true, runId: result.result?.runId ?? null } : { ok: false, code: result.code ?? null, details: result.details ?? null },
    report: report ? path.basename(report.reportPath) : null,
    ...(reportError ? { reportError } : {}),
  };
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, REPLAY_INFO_FILENAME), `${JSON.stringify(info, null, 2)}\n`);
  return { ok: result.ok === true && fidelity.ok, info, result };
}

// ---------------------------------------------------------------------------
// CLI

const USAGE = `用法：node research-orchestration/evaluation/replay-analysis.mjs <基线运行目录> --out <新目录>
        [--analysis single|chunked] [--model <provider>/<id>] [--base-url <url>] [--json]
        [--resume-from <上次分批重放目录>] [--batch-max-tokens <提取输出上限>] [--split-truncated]
        [--max-requests <本进程模型请求上限，含重试>]
        [--final-merge-limit <仅8轮后的全组归并上限，默认48，最高64>]
        [--compact-synthesis]

用基线运行记录下的检索结果和回答重新跑一遍分析（不联网检索、不重新抓取），
分批模式自动保存通过校验的批次和归并窗口。续跑仍需新的 --out，不改写旧目录。`;

function parseArgs(argv) {
  const opts = { analysisMode: 'single', json: false };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '-h' || a === '--help') return { help: true };
    if (a === '--json') { opts.json = true; continue; }
    if (a === '--max-requests') {
      const value = argv[++i];
      if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)) || opts.maxRequests !== undefined) {
        return { error: '--max-requests requires one positive integer' };
      }
      opts.maxRequests = Number(value);
      continue;
    }
    if (a === '--split-truncated') { opts.splitTruncated = true; continue; }
    if (a === '--compact-synthesis') { opts.compactSynthesis = true; continue; }
    if (a === '--final-merge-limit') {
      const value = argv[++i];
      if (!/^\d+$/.test(value) || Number(value) < MAX_MERGE_CLAIMS || Number(value) > MAX_FINAL_MERGE_CLAIMS) {
        return { error: `--final-merge-limit requires ${MAX_MERGE_CLAIMS}–${MAX_FINAL_MERGE_CLAIMS}` };
      }
      opts.finalMergeLimit = Number(value);
      continue;
    }
    if (a === '--batch-max-tokens') {
      const value = argv[++i];
      if (!/^[1-9]\d*$/.test(value) || Number(value) > LARGE_OUTPUT_MAX_TOKENS) {
        return { error: `--batch-max-tokens requires an integer from 1 to ${LARGE_OUTPUT_MAX_TOKENS}` };
      }
      opts.batchMaxTokens = Number(value);
      continue;
    }
    if (a === '--out') { opts.outDir = argv[++i]; if (!opts.outDir) return { error: '--out requires a directory' }; continue; }
    if (a === '--resume-from') {
      opts.resumeFrom = argv[++i];
      if (!opts.resumeFrom?.trim() || opts.resumeFrom.startsWith('--')) return { error: '--resume-from requires a directory' };
      continue;
    }
    if (a === '--analysis') {
      opts.analysisMode = argv[++i];
      if (opts.analysisMode !== 'single' && opts.analysisMode !== 'chunked') return { error: '--analysis requires single or chunked' };
      continue;
    }
    if (a === '--model') { opts.model = argv[++i] ?? ''; continue; }
    if (a === '--base-url') { opts.baseUrl = argv[++i] ?? ''; continue; }
    if (a.startsWith('--')) return { error: 'unknown option' };
    positional.push(a);
  }
  if (positional.length !== 1) return { error: 'exactly one baseline directory is required' };
  if (!opts.outDir) return { error: '--out is required' };
  if (opts.resumeFrom && opts.analysisMode !== 'chunked') return { error: '--resume-from requires --analysis chunked' };
  if (opts.batchMaxTokens && opts.analysisMode !== 'chunked') return { error: '--batch-max-tokens requires --analysis chunked' };
  if (opts.splitTruncated && opts.analysisMode !== 'chunked') return { error: '--split-truncated requires --analysis chunked' };
  if (opts.finalMergeLimit && opts.analysisMode !== 'chunked') return { error: '--final-merge-limit requires --analysis chunked' };
  try {
    if (opts.model !== undefined) parseModelSpec(opts.model);
    if (opts.baseUrl !== undefined) {
      if (opts.model === undefined) return { error: '--base-url requires --model' };
      validateBaseUrl(opts.baseUrl);
    }
  } catch (err) {
    return { error: err.message };
  }
  return { ...opts, baselineDir: positional[0] };
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) { console.log(USAGE); return 0; }
  if (opts.error) { console.error(`错误：${opts.error}\n${USAGE}`); return 2; }
  let replay;
  try {
    replay = await replayAnalysis(opts.baselineDir, {
      outDir: opts.outDir, analysisMode: opts.analysisMode, model: opts.model ?? null, modelBaseUrl: opts.baseUrl ?? null,
      operatorSelected: opts.model !== undefined, resumeFrom: opts.resumeFrom ?? null,
      batchMaxTokens: opts.batchMaxTokens,
      splitTruncated: opts.splitTruncated,
      compactSynthesis: opts.compactSynthesis,
      maxRequests: opts.maxRequests,
      finalMergeLimit: opts.finalMergeLimit,
    });
  } catch (err) {
    const code = /^[A-Z][A-Z0-9_]{0,64}$/.test(err?.code) ? err.code : 'REPLAY_FAILED';
    const message = err instanceof ReplayError ? err.message : '请检查基线、断点和输出目录';
    if (opts.json) console.log(JSON.stringify({ ok: false, error: { code, message } }, null, 2));
    else console.error(`重放失败（${code}）：${message}`);
    return 1;
  }
  const { info } = replay;
  if (info.reportError) console.error(`重放完成但未能生成报告：${info.reportError}`);
  if (opts.json) {
    console.log(JSON.stringify({ ok: replay.ok, ...info }, null, 2));
  } else {
    const f = info.fidelity;
    console.log([
      `分析模式：${info.analysisMode}`,
      ...(info.requestBudget ? [`本次模型请求：${info.requestBudget.used}/${info.requestBudget.limit}（含重试）`] : []),
      `运行：${info.outcome.ok ? '完成' : `失败（${info.outcome.code}）${info.outcome.details ?? ''}`}`,
      ...(info.checkpoints ? [`已保存 ${info.checkpoints.saved} 个分批断点，其中复用 ${info.checkpoints.reused} 个`] : []),
      `与基线一致：选中问题 ${f.selectionMatches ? '是' : '否'}，入选回答 ${f.corpusMatches === null ? '基线无可比' : f.corpusMatches ? '是' : '否'}，未录制的检索 ${f.unrecordedSearches.length} 次`,
      ...(info.titleFilledFromSearch.length ? [`用搜索标题补了空标题：${info.titleFilledFromSearch.join(', ')}`] : []),
      `重放状态见输出目录中的 ${REPLAY_INFO_FILENAME}`,
    ].join('\n'));
  }
  return replay.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
