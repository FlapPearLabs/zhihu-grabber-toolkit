// SPDX-License-Identifier: AGPL-3.0-only
/**
 * test/p4-replay-analysis.test.mjs
 *
 * evaluation/replay-analysis.mjs re-runs a finished run's analysis on its
 * recorded inputs (plan, search pool, captured answers, selection):
 *
 *   RP1  a replay never searches or captures for real, reproduces the
 *        baseline's selection and corpus, and records that it did; the replay
 *        directory is an ordinary run (report, metrics);
 *   RP2  the same baseline replays in chunked mode with identical inputs;
 *   RP3  a baseline that needed a clarification is answered with the
 *        baseline's chosen groups;
 *   RP4  a search the recording cannot answer, or a different selection, is a
 *        fidelity failure (written, never reported as faithful);
 *   RP5  an empty captured question title is filled from the recorded search
 *        title (as the baseline's fallback did), and disclosed;
 *   RP6  refusals: non-empty output directory, unfinished baseline, CLI usage.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { composeP1Research } from '../lib/p1-runtime-composer.mjs';
import { sha256 } from '../lib/state.mjs';
import { createProviderSeam } from '../lib/provider-seam.mjs';
import { T14_SYNTHESIS_RUNTIME_ID, T14_SYNTHESIS_MODEL } from '../lib/cross-source-synthesis.mjs';
import { loadReportModel } from '../lib/report.mjs';
import { computeMetrics } from '../evaluation/run-scoring.mjs';
import { replayAnalysis, REPLAY_INFO_FILENAME } from '../evaluation/replay-analysis.mjs';
import { captureAdapter, completedRun, embeddingProvider, runner, runtime, tmpDir } from './helpers/p1-offline-run.mjs';
import { fakeModelFetch, messagesOf } from './helpers/fake-model-transport.mjs';
import { EVAL_DIR } from '../evaluation/run-scoring.mjs';
import { validateCoverageState } from '../lib/coverage-state.mjs';

const CLI = fileURLToPath(new URL('../evaluation/replay-analysis.mjs', import.meta.url));
const tokensOf = (projection) => [...String(projection).matchAll(/\[BEGIN UNTRUSTED_DATA token=([A-Za-z0-9]+)/g)].map((m) => m[1]);
const readJson = (dir, rel) => JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));
const writeJson = (dir, rel, value) => fs.writeFileSync(path.join(dir, rel), JSON.stringify(value, null, 2));
const offline = { embeddingProvider, runner };

/** A chunked-capable runtime double: one claim per batch citing every token. */
function chunkedRuntime() {
  return {
    runtimeId: T14_SYNTHESIS_RUNTIME_ID,
    model: T14_SYNTHESIS_MODEL,
    analyze: async () => { throw new Error('single analyze must not run'); },
    analyzeBatch: async ({ projection }) => ({ claims: [{ kind: 'main', statement: '共同观点', tokenRefs: tokensOf(projection) }] }),
    mergeClaims: async ({ claims }) => ({ merged: [{ kind: 'main', statement: '共同观点', memberIds: claims.map((c) => c.id) }] }),
    synthesize: async ({ claims }) => ({
      families: [{ aspect: '议题', anchorClaimId: claims[0].claimId, members: claims.map((c) => ({ claimId: c.claimId, stance: 'ASSERTS' })) }],
      unresolvedClaimIds: [],
    }),
  };
}

test('RP1: single replay reproduces selection and corpus without searching or capturing', async () => {
  const baseline = await completedRun('p4-replay-base-');
  const outDir = path.join(tmpDir('p4-replay-'), 'single');
  const noNetwork = () => { throw new Error('a replay must not use the network'); };
  const replay = await replayAnalysis(baseline, { outDir, runtime: runtime(), fetchImpl: noNetwork, ...offline });
  assert.equal(replay.ok, true, JSON.stringify(replay.info));
  const info = readJson(outDir, REPLAY_INFO_FILENAME);
  assert.deepEqual(info.fidelity, { selectionMatches: true, corpusMatches: true, unrecordedSearches: [], ok: true });
  assert.equal(info.analysisMode, 'single');
  assert.equal(info.clarified, false);
  assert.deepEqual(info.titleFilledFromSearch, []);
  assert.equal(info.report, 'report.md');
  assert.ok(fs.existsSync(path.join(outDir, 'report.md')));
  // The same plan and the same claims as the baseline: the analysis is the only thing that ran again.
  assert.deepEqual(readJson(outDir, 'research-plan.json'), readJson(baseline, 'research-plan.json'));
  assert.deepEqual(readJson(outDir, 'per-group-claims.json').groupRepresentations.map((g) => g.claims),
    readJson(baseline, 'per-group-claims.json').groupRepresentations.map((g) => g.claims));
  for (const qid of ['100', '200']) {
    assert.equal(fs.readFileSync(path.join(outDir, 'zhihu', qid, 'answers.json'), 'utf8'),
      fs.readFileSync(path.join(baseline, 'zhihu', qid, 'answers.json'), 'utf8'), 'captured answers are copied byte for byte');
  }
  assert.equal(computeMetrics(loadReportModel(outDir)).citations.analyzed, 5);
});

test('RP2: the same baseline replays in chunked mode on identical inputs', async () => {
  const baseline = await completedRun('p4-replay-base-');
  const outDir = path.join(tmpDir('p4-replay-'), 'chunked');
  const replay = await replayAnalysis(baseline, { outDir, runtime: chunkedRuntime(), analysisMode: 'chunked', analysisOptions: { maxBatchSources: 2 }, ...offline });
  assert.equal(replay.ok, true, JSON.stringify(replay.info));
  assert.equal(replay.info.analysisMode, 'chunked');
  assert.equal(replay.info.fidelity.corpusMatches, true);
  const m = computeMetrics(loadReportModel(outDir));
  assert.equal(m.citations.cited, 5, 'every analysed answer is cited');
  assert.equal(m.claims.multiSource, 2);
});

test('request budget stops at the next unpaid window, survives a retry and excludes reused work', async () => {
  const baseline = await completedRun('p4-limit-base-');
  const root = tmpDir('p4-limit-');
  const common = { ...offline, analysisMode: 'chunked', model: 'local/test', operatorSelected: true,
    modelBaseUrl: 'http://127.0.0.1:8080/v1' };
  const fetchImpl = fakeModelFetch(body => {
    const { user } = messagesOf(body);
    const tokenRefs = tokensOf(user);
    if (tokenRefs.length) return JSON.stringify({ claims: [{ kind: 'main', statement: '观点', tokenRefs }] });
    const { claims } = JSON.parse(user);
    return JSON.stringify({ families: [], unresolvedClaimIds: claims.map(c => c.claimId) });
  });
  const first = path.join(root, 'limited');
  const limited = await replayAnalysis(baseline, { ...common, fetchImpl, outDir: first, maxRequests: 2 });
  assert.equal(limited.ok, false);
  assert.equal(limited.info.outcome.code, 'request_budget_exhausted');
  assert.equal(limited.info.checkpoints.saved, 2);
  assert.equal(limited.info.usage.length, 2);
  assert.equal(fetchImpl.calls.length, 2);
  assert.deepEqual(limited.info.requestBudget, { limit: 2, used: 2, exhausted: true });
  const resumed = await replayAnalysis(baseline, {
    ...common, fetchImpl, outDir: path.join(root, 'done'), resumeFrom: first, maxRequests: 1,
  });
  assert.equal(resumed.ok, true, JSON.stringify(resumed.info));
  assert.deepEqual(resumed.info.requestBudget, { limit: 1, used: 1, exhausted: false });
  assert.deepEqual(resumed.info.usage.map(u => u.label), ['synthesize']);
  assert.equal(fetchImpl.calls.length, 3);
  const flaky = fakeModelFetch({ status: 503, body: 'PRIVATE_ERROR' });
  const failed = await replayAnalysis(baseline, {
    ...common, fetchImpl: flaky, outDir: path.join(root, 'retry'), maxRequests: 1,
  });
  assert.equal(failed.info.outcome.code, 'request_budget_exhausted');
  assert.deepEqual(failed.info.usage.map(u => u.failure), ['http_503']);
  assert.equal(flaky.calls.length, 1);
  assert.doesNotMatch(JSON.stringify(failed.info), /PRIVATE_ERROR/);
});

test('compact synthesis restores all original claim IDs, re-asks on invalid partitions and excludes old process costs', async () => {
  const baseline = await completedRun('p4-compact-base-');
  const root = tmpDir('p4-compact-');
  const common = { ...offline, model: 'local/test', operatorSelected: true, modelBaseUrl: 'http://127.0.0.1:8080/v1' };
  const first = path.join(root, 'batches');
  const map = fakeModelFetch(body => JSON.stringify({ claims: [{
    kind: 'main', statement: '观点', tokenRefs: tokensOf(messagesOf(body).user),
  }] }));
  const start = await replayAnalysis(baseline, { ...common, outDir: first, maxRequests: 2, analysisMode: 'chunked', fetchImpl: map });
  assert.equal(start.info.checkpoints.saved, 2);
  const outDir = path.join(root, 'final');
  const compact = fakeModelFetch((_body, { call }) => JSON.stringify({
    families: [['问题', [1], [call === 1 ? 1 : 2]]], unresolved: [],
  }));
  const result = await replayAnalysis(baseline, { ...common, outDir, resumeFrom: first, maxRequests: 2,
    analysisMode: 'chunked', compactSynthesis: true, fetchImpl: compact });
  assert.equal(result.ok, true, JSON.stringify(result.info));
  assert.equal(result.info.checkpoints.reused, 2);
  assert.equal(compact.calls.length, 2);
  const { user } = messagesOf(compact.calls[0].body);
  assert.deepEqual(JSON.parse(user).claims, [[1, 1, 'main', '观点'], [2, 2, 'main', '观点']]);
  const family = readJson(outDir, 'cross-source-synthesis.json').synthesis.families[0];
  const claims = readJson(outDir, 'per-group-claims.json').groupRepresentations.map(g => g.claims.main[0]);
  assert.equal(family.anchor.sourceClaimId, claims[0].claimId);
  assert.equal(family.relationStatus, 'CONFLICTING');
  assert.deepEqual(family.sourceClaims.map(c => c.sourceClaimId).sort(), claims.map(c => c.claimId).sort());
  const blank = await replayAnalysis(baseline, {
    ...common, outDir: path.join(root, 'empty-heading'), resumeFrom: first, analysisMode: 'chunked',
    compactSynthesis: true, fetchImpl: fakeModelFetch('{"families":[["   ",[1],[2]]],"unresolved":[]}'),
  });
  assert.equal(blank.ok, false);
  assert.match(blank.info.outcome.details, /aspect missing/);
  const single = path.join(root, 'single');
  assert.equal((await replayAnalysis(baseline, { ...offline, outDir: single, runtime: runtime() })).ok, true);
  const compare = spawnSync(process.execPath, [path.join(path.dirname(CLI), 'compare-replays.mjs'), single, outDir],
    { encoding: 'utf8', timeout: 30_000 });
  // Different models are never a fair pair, even with matching answers.
  assert.equal(compare.status, 1);
  assert.equal(JSON.parse(compare.stdout).error, 'INPUT_MISMATCH');
});

test('resume verified batches and merge across two interruptions; charge only new calls', async () => {
  const baseline = await completedRun('p4-resume-base-');
  const root = tmpDir('p4-resume-');
  const options = { ...offline, analysisMode: 'chunked', analysisOptions: { maxBatchSources: 2 } };
  const first = path.join(root, 'first');
  const second = path.join(root, 'second');
  const third = path.join(root, 'third');
  const stopped = chunkedRuntime();
  stopped.mergeClaims = async () => { throw new Error('transport interrupted'); };
  const failed = await replayAnalysis(baseline, { ...options, outDir: first, runtime: stopped });
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.info.checkpoints, { available: 0, reused: 0, saved: 2 });
  assert.equal(fs.existsSync(path.join(first, 'per-group-claims.json')), false);
  // The previous process may have died before it committed replay-info.
  fs.unlinkSync(path.join(first, REPLAY_INFO_FILENAME));
  fs.writeFileSync(path.join(first, '.chunked-checkpoints/00000003.json.tmp'), 'partial write');
  const resumed = chunkedRuntime();
  const seen = [];
  resumed.analyzeBatch = async ({ projection }) => {
    seen.push(tokensOf(projection));
    throw new Error('next question interrupted');
  };
  const next = await replayAnalysis(baseline, { ...options, outDir: second, resumeFrom: first, runtime: resumed });
  assert.equal(next.ok, false);
  assert.deepEqual(next.info.checkpoints, { available: 2, reused: 2, saved: 3 });
  assert.deepEqual(seen, [['1', '2']]);
  const last = chunkedRuntime();
  last.mergeClaims = async () => { throw new Error('replayed a paid merge'); };
  const complete = await replayAnalysis(baseline, { ...options, outDir: third, resumeFrom: second, runtime: last });
  assert.equal(complete.ok, true, JSON.stringify(complete.info));
  assert.deepEqual(complete.info.checkpoints, { available: 3, reused: 3, saved: 4 });
  assert.equal(computeMetrics(loadReportModel(third)).citations.cited, 5);
  assert.equal(fs.existsSync(path.join(first, REPLAY_INFO_FILENAME)), false);
  assert.equal(readJson(second, REPLAY_INFO_FILENAME).outcome.ok, false);
});

test('an explicit final window resumes eight bounded reductions and still rejects incomplete partitions', async () => {
  const baseline = await completedRun('p4-final-base-');
  const root = tmpDir('p4-final-');
  const runtime = chunkedRuntime();
  const sizes = [];
  let drop = false;
  runtime.analyzeBatch = async ({ projection }) => ({
    claims: Array.from({ length: 24 }, (_, i) => ({
      kind: i ? 'main' : 'minority', statement: `观点${i}`, tokenRefs: tokensOf(projection),
    })),
  });
  runtime.mergeClaims = async ({ claims }) => {
    sizes.push(claims.length);
    const merged = claims.map(({ id, kind, statement }) => ({ kind, statement, memberIds: [id] }));
    // Shrink the first window by two claims per round; 72 − 8 × 2 = 56.
    if (claims.length === 48) merged[1].memberIds.push(...merged.splice(2, 2).flatMap(c => c.memberIds));
    if (drop) merged.pop();
    return { merged };
  };
  const run = (folder, opts = {}) => replayAnalysis(baseline, {
    ...offline, runtime, analysisMode: 'chunked', analysisOptions: { maxBatchSources: 1 },
    outDir: path.join(root, folder), ...opts,
  });
  const first = await run('first');
  assert.equal(first.ok, false);
  assert.match(first.info.outcome.details, /round budget/);
  assert.equal(first.info.checkpoints.saved, 19);
  assert.equal(Math.max(...sizes), 48);
  const resumeFrom = path.join(root, 'first');
  await assert.rejects(run('too-large', { resumeFrom, finalMergeLimit: 65 }), e => e.code === 'USAGE');
  sizes.length = 0;
  drop = true;
  const invalid = await run('invalid', { resumeFrom, finalMergeLimit: 56 });
  assert.equal(invalid.ok, false);
  assert.match(invalid.info.outcome.details, /partition/);
  assert.deepEqual(sizes, [56, 56]);
  drop = false;
  sizes.length = 0;
  const done = await run('done', { resumeFrom, finalMergeLimit: 56 });
  assert.equal(done.ok, true, JSON.stringify(done.info));
  assert.equal(done.info.checkpoints.reused, 19);
  assert.deepEqual(sizes, [56, 48]);
  assert.equal(computeMetrics(loadReportModel(path.join(root, 'done'))).citations.cited, 5);
});

test('resume refuses changed inputs, runtime, endpoint, corrupt or invalid references before any new call', async () => {
  const baseline = await completedRun('p4-resume-base-');
  const root = tmpDir('p4-resume-');
  const first = path.join(root, 'first');
  const options = { ...offline, analysisMode: 'chunked', analysisOptions: { maxBatchSources: 2 } };
  const rt = chunkedRuntime();
  rt.mergeClaims = async () => ({ merged: [] });
  const failed = await replayAnalysis(baseline, { ...options, outDir: first, runtime: rt });
  assert.equal(failed.ok, false);
  assert.equal(failed.info.checkpoints.saved, 2, 'neither invalid merge is committed');
  const guard = chunkedRuntime();
  let calls = 0;
  guard.analyzeBatch = guard.mergeClaims = guard.synthesize = async () => { calls++; throw new Error('unexpected call'); };
  const attempt = (name, extra = {}) => replayAnalysis(baseline, {
    ...options, runtime: guard, outDir: path.join(root, name), resumeFrom: first, ...extra,
  });
  for (const [name, extra] of [
    ['model', { runtime: { ...guard, model: 'different' } }],
    ['endpoint', { runtime: { ...guard, customEndpoint: 'https://example.org/v1' } }],
    ['budget', { analysisOptions: { maxBatchSources: 1 } }],
  ]) {
    const result = await attempt(name, extra);
    assert.equal(result.ok, false);
    assert.match(result.info.outcome.details, /checkpoint.*mismatch/);
  }
  const input = path.join(baseline, 'zhihu/200/answers.md');
  const original = fs.readFileSync(input);
  fs.appendFileSync(input, ' ');
  assert.match((await attempt('input')).info.outcome.details, /checkpoint.*mismatch/);
  fs.writeFileSync(input, original);
  const file = '.chunked-checkpoints/00000001.json';
  const record = readJson(first, file);
  record.output.claims[0].tokenRefs = ['999'];
  writeJson(first, file, record);
  await assert.rejects(attempt('damaged'), /Corrupt chunked checkpoint/);
  // Even a matching file checksum cannot replace validation against the actual batch.
  record.checksum = sha256(JSON.stringify([record.binding, record.output]));
  writeJson(first, file, record);
  assert.match((await attempt('invalid')).info.outcome.details, /unknown token/);
  record.output = {};
  record.checksum = sha256(JSON.stringify([record.binding, record.output]));
  writeJson(first, file, record);
  assert.match((await attempt('missing-claims')).info.outcome.details, /claims must be an array/);
  await assert.rejects(attempt('missing', { resumeFrom: baseline }), /No chunked checkpoints/);
  await assert.rejects(attempt('wrong-mode', { analysisMode: 'single' }), e => e.code === 'USAGE');
  assert.equal(calls, 0);
});

test('failed replay retains truncated attempt usage, not partial model output or a report', async () => {
  const baseline = await completedRun('p4-replay-base-');
  const outDir = path.join(tmpDir('p4-replay-'), 'truncated');
  const fetchImpl = fakeModelFetch(body => {
    const { user } = messagesOf(body);
    const tokenRefs = tokensOf(user);
    if (tokenRefs.length) return JSON.stringify({ claims: [{ kind: 'main', statement: '观点', tokenRefs }] });
    return {
      finish: 'length', text: 'PRIVATE_PARTIAL_TEXT',
      usage: { prompt_tokens: 18168, completion_tokens: 32768, total_tokens: 50936 },
    };
  });
  const replay = await replayAnalysis(baseline, {
    ...offline, outDir, analysisMode: 'chunked', analysisOptions: { maxBatchSources: 2 },
    model: 'local/test', operatorSelected: true,
    modelBaseUrl: 'http://127.0.0.1:8080/v1', fetchImpl,
  });
  assert.equal(replay.ok, false);
  assert.equal(fetchImpl.calls.length, 3);
  const info = readJson(outDir, REPLAY_INFO_FILENAME);
  assert.equal(info.fidelity.ok, true);
  assert.equal(info.report, null);
  assert.doesNotMatch(JSON.stringify(info), /PRIVATE_PARTIAL_TEXT|127\.0\.0\.1/);
  assert.equal(info.usage.length, 3);
  assert.equal(info.usage[0].totalTokens, null);
  const attempt = info.usage.at(-1);
  assert.deepEqual([attempt.label, attempt.ok, attempt.failure, attempt.inputTokens,
    attempt.outputTokens, attempt.totalTokens, attempt.costUsd],
    ['merge', false, 'truncated', 18168, 32768, 50936, null]);
});

test('resume after batch truncation increases only the unfinished batch budget', async () => {
  const baseline = await completedRun('p4-budget-base-');
  const root = tmpDir('p4-budget-');
  const common = { ...offline, analysisMode: 'chunked', model: 'local/test', operatorSelected: true,
    modelBaseUrl: 'http://127.0.0.1:8080/v1' };
  const fetchImpl = fakeModelFetch((body, { call }) => {
    if (call === 2) return { finish: 'length', text: 'partial' };
    const { user } = messagesOf(body);
    const tokenRefs = tokensOf(user);
    if (tokenRefs.length) return JSON.stringify({ claims: [{ kind: 'main', statement: '观点', tokenRefs }] });
    const { claims } = JSON.parse(user);
    return JSON.stringify({ families: [], unresolvedClaimIds: claims.map(c => c.claimId) });
  });
  const first = path.join(root, 'first');
  const stopped = await replayAnalysis(baseline, { ...common, fetchImpl, outDir: first });
  assert.equal(stopped.ok, false);
  assert.equal(stopped.info.usage[1].failure, 'truncated');
  assert.equal(stopped.info.checkpoints.saved, 1);
  const resumed = await replayAnalysis(baseline, {
    ...common, fetchImpl, resumeFrom: first, outDir: path.join(root, 'second'), batchMaxTokens: 32768,
  });
  assert.equal(resumed.ok, true, JSON.stringify(resumed.info));
  assert.equal(resumed.info.checkpoints.reused, 1);
  assert.equal(resumed.info.usage.length, 2);
  const requests = fetchImpl.calls.map(c => c.body);
  assert.deepEqual(requests.map(b => b.max_tokens), [16384, 16384, 32768, 32768]);
  assert.deepEqual(requests[1].messages, requests[2].messages);
  await assert.rejects(replayAnalysis(baseline, { ...common, outDir: path.join(root, 'bad'),
    batchMaxTokens: 32769, fetchImpl }), e => e.code === 'USAGE');
  assert.equal(fetchImpl.calls.length, 4);

  // Opting into a split after the recorded truncation must not submit the
  // same full batch again. The earlier completed question stays cached.
  const halves = [];
  const split = await replayAnalysis(baseline, {
    ...offline, analysisMode: 'chunked', resumeFrom: first, splitTruncated: true,
    outDir: path.join(root, 'split'), model: common.model, modelBaseUrl: common.modelBaseUrl,
    operatorSelected: true, fetchImpl: fakeModelFetch(body => {
      const { user } = messagesOf(body);
      const tokenRefs = tokensOf(user);
      if (tokenRefs.length) {
        halves.push(tokenRefs);
        return JSON.stringify({ claims: [{ kind: 'main', statement: '观点', tokenRefs }] });
      }
      const { claims } = JSON.parse(user);
      if (claims[0].id) return JSON.stringify({ merged: [{ kind: 'main', statement: '观点', memberIds: claims.map(c => c.id) }] });
      return JSON.stringify({ families: [], unresolvedClaimIds: claims.map(c => c.claimId) });
    }),
  });
  assert.equal(split.ok, true);
  assert.deepEqual(halves, [['1'], ['2']]);
  assert.equal(split.info.checkpoints.reused, 1);
  assert.equal(split.info.checkpoints.splits, 1);
});

test('split a truncated batch without repeating the full input; restore the split after another interruption', async () => {
  const baseline = await completedRun('p4-split-base-');
  const root = tmpDir('p4-split-');
  const options = { ...offline, analysisMode: 'chunked', model: 'local/test', operatorSelected: true,
    modelBaseUrl: 'http://127.0.0.1:8080/v1' };
  const batches = [];
  const fetchImpl = fakeModelFetch(body => {
    const { user } = messagesOf(body);
    const tokenRefs = tokensOf(user);
    if (tokenRefs.length) {
      batches.push(tokenRefs);
      if (batches.length === 1) return { finish: 'length' };
      if (batches.length === 3) return { status: 400 };
      return JSON.stringify({ claims: [{ kind: 'main', statement: '观点', tokenRefs }] });
    }
    const { claims } = JSON.parse(user);
    if (claims[0].id) return JSON.stringify({ merged: [{ kind: 'main', statement: '观点', memberIds: claims.map(c => c.id) }] });
    return JSON.stringify({ families: [], unresolvedClaimIds: claims.map(c => c.claimId) });
  });
  const one = path.join(root, 'one'), two = path.join(root, 'two'), three = path.join(root, 'three');
  const first = await replayAnalysis(baseline, { ...options, fetchImpl, outDir: one, splitTruncated: true });
  assert.equal(first.ok, false);
  assert.deepEqual(batches, [['1', '2', '3'], ['1', '2'], ['3']]);
  assert.equal(first.info.checkpoints.splits, 1);
  assert.equal(first.info.checkpoints.saved, 1);
  const next = await replayAnalysis(baseline, { ...options, fetchImpl, outDir: two, resumeFrom: one });
  assert.equal(next.ok, true);
  assert.equal(next.info.checkpoints.reused, 1);
  assert.deepEqual(batches.slice(3), [['3'], ['1', '2']]);
  assert.equal(computeMetrics(loadReportModel(two)).citations.cited, 5);
  const again = await replayAnalysis(baseline, { ...options, fetchImpl, outDir: three, resumeFrom: two });
  assert.equal(again.ok, true);
  assert.equal(again.info.checkpoints.reused, 4);
  assert.deepEqual(again.info.usage.map(u => u.label), ['synthesize']);
});

test('a budget stop just after a split does not split its first child twice', async () => {
  const baseline = await completedRun('p4-split-base-');
  const root = tmpDir('p4-split-');
  const options = { ...offline, analysisMode: 'chunked', splitTruncated: true, maxRequests: 1,
    model: 'local/test', operatorSelected: true, modelBaseUrl: 'http://127.0.0.1:8080/v1' };
  const first = path.join(root, 'first');
  const failed = await replayAnalysis(baseline, {
    ...options, outDir: first, fetchImpl: fakeModelFetch({ finish: 'length' }),
  });
  assert.equal(failed.info.outcome.code, 'request_budget_exhausted');
  assert.equal(failed.info.checkpoints.splits, 1);
  const observed = [];
  const resumed = await replayAnalysis(baseline, {
    ...options, resumeFrom: first, outDir: path.join(root, 'resumed'),
    fetchImpl: fakeModelFetch(body => {
      observed.push(tokensOf(messagesOf(body).user));
      return '{"claims":[]}';
    }),
  });
  assert.deepEqual(observed, [['1', '2']]);
  assert.equal(resumed.info.checkpoints.splits, 1);
  assert.equal(resumed.info.checkpoints.saved, 1);

  // The first child can itself be truncated in a later invocation. Its
  // request must not be suppressed by the parent's committed split marker.
  const second = path.join(root, 'child');
  const child = await replayAnalysis(baseline, {
    ...options, resumeFrom: first, outDir: second, splitTruncated: false,
    fetchImpl: fakeModelFetch({ finish: 'length' }),
  });
  assert.equal(child.info.usage[0].failure, 'truncated');
  const childInputs = [];
  const nested = await replayAnalysis(baseline, {
    ...options, resumeFrom: second, outDir: path.join(root, 'nested'),
    fetchImpl: fakeModelFetch(body => {
      childInputs.push(tokensOf(messagesOf(body).user));
      return '{"claims":[]}';
    }),
  });
  assert.deepEqual(childInputs, [['1']]);
  assert.equal(nested.info.checkpoints.splits, 2);
});

test('a split marker alone is prior paid work, unlike a fresh split in one process', async () => {
  const baseline = await completedRun('p4-marker-base-');
  const root = tmpDir('p4-marker-');
  const common = { ...offline, model: 'local/test', modelBaseUrl: 'http://127.0.0.1:8080/v1', operatorSelected: true };
  const answer = body => {
    const { user } = messagesOf(body);
    const tokens = tokensOf(user);
    if (tokens.length) return JSON.stringify({
      main: [{ tokenRef: tokens[0], statement: '观点' }], minority: [], contradictory: [],
    });
    return JSON.stringify({ families: [], unresolvedClaimIds: JSON.parse(user).claims.map(c => c.claimId) });
  };
  const single = path.join(root, 'single');
  assert.ok((await replayAnalysis(baseline, { ...common, outDir: single, fetchImpl: fakeModelFetch(answer) })).ok);
  const chunk = { ...common, splitTruncated: true, analysisMode: 'chunked' };
  const marker = path.join(root, 'marker');
  await replayAnalysis(baseline, { ...chunk, outDir: marker, maxRequests: 1, fetchImpl: fakeModelFetch({ finish: 'length' }) });
  for (const resumed of [true, false]) {
    const outDir = path.join(root, resumed ? 'resumed' : 'fresh');
    const fetchImpl = fakeModelFetch((body, { call }) => {
      const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
      if (!resumed && call === 1) return { finish: 'length', usage };
      const { user } = messagesOf(body);
      const tokenRefs = tokensOf(user);
      if (tokenRefs.length) return { usage, text: JSON.stringify({ claims: [{ kind: 'main', statement: '观点', tokenRefs }] }) };
      const { claims } = JSON.parse(user);
      const text = claims[0].id ? JSON.stringify({ merged: [{ kind: 'main', statement: '观点', memberIds: claims.map(c => c.id) }] }) : answer(body);
      return { text, usage };
    });
    const done = await replayAnalysis(baseline, { ...chunk, outDir, resumeFrom: resumed ? marker : null, fetchImpl });
    assert.equal(done.ok, true, JSON.stringify(done.info));
    assert.equal(done.info.checkpoints.reused, 0);
    assert.equal(done.info.checkpoints.splits, 1);
    const result = spawnSync(process.execPath, [path.join(path.dirname(CLI), 'compare-replays.mjs'), single, outDir],
      { encoding: 'utf8', timeout: 30_000 });
    assert.equal(result.status, 0, result.stdout);
    const { chunked } = JSON.parse(result.stdout);
    assert.equal(chunked.costScope, resumed ? 'resumed_partial' : 'single_process');
    assert.equal(chunked.calls, resumed ? null : fetchImpl.calls.length);
    if (resumed) assert.deepEqual([chunked.inputTokens, chunked.outputTokens, chunked.elapsedMs], [null, null, null]);
    else assert.deepEqual([chunked.inputTokens, chunked.outputTokens], [10 * fetchImpl.calls.length, 5 * fetchImpl.calls.length]);
  }
});

test('replay rejects corruption markers and absent or changed coverage before any paid call', async () => {
  const baseline = await completedRun('p4-bad-input-');
  const root = tmpDir('p4-replay-');
  const fetchImpl = fakeModelFetch('{}');
  const attempt = name => replayAnalysis(baseline, { ...offline, outDir: path.join(root, name),
    model: 'local/test', modelBaseUrl: 'http://127.0.0.1:8080/v1', operatorSelected: true, fetchImpl });
  const marker = path.join(baseline, 'zhihu/100/answers.json.corrupt-1');
  fs.writeFileSync(marker, 'fixture');
  await assert.rejects(attempt('marker'), e => e.code === 'CAPTURE_INVALID');
  fs.unlinkSync(marker);
  const decision = readJson(baseline, 'source-group-selection-decision.json');
  const group = decision.selectedGroups[0];
  const id = group.questionId;
  group.questionId = [id];
  writeJson(baseline, 'source-group-selection-decision.json', decision);
  await assert.rejects(attempt('array-id'), e => e.code === 'BASELINE_INCOMPLETE');
  group.questionId = id;
  for (const [name, malformed] of [['array-group', [id]], ['numeric-group', Number(id)], ['different-group', '999']]) {
    group.groupId = malformed;
    writeJson(baseline, 'source-group-selection-decision.json', decision);
    await assert.rejects(attempt(name), e => e.code === 'BASELINE_INCOMPLETE');
    assert.equal(fetchImpl.calls.length, 0);
  }
  group.groupId = id;
  writeJson(baseline, 'source-group-selection-decision.json', decision);
  const file = path.join(baseline, 'zhihu/100/answers.json');
  const initial = fs.readFileSync(file);
  const edited = JSON.parse(initial);
  edited.answers[0].content = '同一编号但内容不同';
  fs.writeFileSync(file, JSON.stringify(edited));
  await assert.rejects(attempt('answer-change'), e => e.code === 'BASELINE_INCOMPLETE');
  fs.writeFileSync(file, initial);
  const coverage = path.join(baseline, 'coverage-state.json');
  const oldCoverage = fs.readFileSync(coverage);
  const state = readJson(baseline, 'orchestration-state.json');
  for (const [name, ref] of [['blank', '  '], ['unsafe', '/etc/private'], ['malformed', 'false-ref']]) {
    const originalRef = JSON.parse(oldCoverage).analysisCoverage.selectedCorpusSourceSet[0];
    const value = oldCoverage.toString('utf8').replaceAll(originalRef, ref);
    if (name === 'malformed') assert.equal(validateCoverageState(JSON.parse(value)).ok, true);
    fs.writeFileSync(coverage, value);
    writeJson(baseline, 'orchestration-state.json', { ...state, hashes: { ...state.hashes, coverageState: sha256(value) } });
    await assert.rejects(attempt(name), e => e.code === 'BASELINE_INCOMPLETE');
  }
  fs.writeFileSync(coverage, oldCoverage);
  writeJson(baseline, 'orchestration-state.json', state);
  fs.appendFileSync(coverage, ' ');
  await assert.rejects(attempt('changed'), e => e.code === 'BASELINE_INCOMPLETE');
  fs.unlinkSync(coverage);
  await assert.rejects(attempt('absent'), e => e.code === 'BASELINE_INCOMPLETE');
  assert.equal(fetchImpl.calls.length, 0);
});

test('filesystem diagnostics do not expose the output path', () => {
  const file = path.join(tmpDir('p4-bad-file-'), 'PRIVATE_PATH_CANARY');
  fs.writeFileSync(file, '');
  const result = spawnSync(process.execPath, [CLI, 'unused', '--out', file, '--json'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).ok, false);
  assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_PATH_CANARY/);
});

test('evaluation CLI usage and write failures do not echo local path arguments', async () => {
  const dir = await completedRun('PRIVATE_PATH_CANARY-');
  fs.writeFileSync(path.join(dir, EVAL_DIR), 'blocks the output directory');
  for (const name of ['replay-analysis', 'score-run', 'retrieval-ledger']) {
    const invoke = (...args) => spawnSync(process.execPath, [
      path.join(path.dirname(CLI), `${name}.mjs`), ...args,
    ], { encoding: 'utf8', timeout: 30_000 });
    const invalid = invoke('--json', dir, `--unknown=${dir}`);
    assert.equal(invalid.status, 2);
    assert.doesNotMatch(invalid.stdout + invalid.stderr, /PRIVATE_PATH_CANARY/);
    if (name === 'replay-analysis') continue;
    const extra = invoke(dir, dir);
    assert.equal(extra.status, 2);
    assert.doesNotMatch(extra.stdout + extra.stderr, /PRIVATE_PATH_CANARY/);
    const failed = invoke(dir, '--json');
    assert.equal(failed.status, 1);
    assert.match(JSON.parse(failed.stdout).error.code, /^(EEXIST|ENOTDIR)$/);
    assert.doesNotMatch(failed.stdout + failed.stderr, /PRIVATE_PATH_CANARY/);
  }
});

test('paired CLI compares two faithful arms and refuses changed source data', async () => {
  const baseline = await completedRun('p4-compare-base-');
  const root = tmpDir('p4-compare-');
  const single = path.join(root, 'single');
  const chunked = path.join(root, 'chunked');
  await replayAnalysis(baseline, { ...offline, outDir: single, runtime: runtime() });
  await replayAnalysis(baseline, { ...offline, outDir: chunked, analysisMode: 'chunked', runtime: chunkedRuntime() });
  const compare = () => spawnSync(process.execPath, [
    path.join(path.dirname(CLI), 'compare-replays.mjs'), single, chunked,
  ], { encoding: 'utf8', timeout: 30_000 });
  const good = compare();
  assert.equal(good.status, 0, good.stderr);
  const pair = JSON.parse(good.stdout);
  assert.equal(pair.single.multiSource, 0);
  assert.equal(pair.chunked.multiSource, 2);
  assert.equal(pair.single.calls, null);
  assert.equal(pair.chunked.quality, null);
  const resumed = path.join(root, 'resumed');
  const restored = await replayAnalysis(baseline, {
    ...offline, outDir: resumed, analysisMode: 'chunked', resumeFrom: chunked, runtime: chunkedRuntime(),
  });
  assert.equal(restored.info.checkpoints.reused, 2);
  const fromCheckpoint = spawnSync(process.execPath, [
    path.join(path.dirname(CLI), 'compare-replays.mjs'), single, resumed,
  ], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(fromCheckpoint.status, 0);
  const partial = JSON.parse(fromCheckpoint.stdout).chunked;
  assert.equal(partial.costScope, 'resumed_partial');
  assert.equal(partial.calls, null);
  assert.equal(partial.elapsedMs, null);
  fs.appendFileSync(path.join(chunked, 'zhihu', '100', 'answers.json'), ' ');
  const changed = compare();
  assert.equal(changed.status, 1);
  assert.equal(JSON.parse(changed.stdout).error, 'INVALID_REPLAY');
});

/** A runtime double for any corpus: one main claim per group, one family per claim. */
function genericRuntime() {
  return {
    runtimeId: T14_SYNTHESIS_RUNTIME_ID,
    model: T14_SYNTHESIS_MODEL,
    analyze: async ({ projection }) => ({ main: [{ tokenRef: tokensOf(projection)[0], statement: '远程访问需要正确配置。' }], minority: [], contradictory: [], expertEvidenceRichTokens: [] }),
    synthesize: async ({ claims }) => ({
      families: claims.map((c) => ({ aspect: '访问条件', anchorClaimId: c.claimId, members: [{ claimId: c.claimId, stance: 'ASSERTS' }] })),
      unresolvedClaimIds: [],
    }),
  };
}

test('RP3: a baseline clarification is answered with the baseline’s chosen groups', async () => {
  const plan = { schemaVersion: 1, queryVariants: ['家庭远程访问'], aspects: ['可达性'], entities: [], opposingFramings: [],
    terminologyVariants: [], sourceGroupIntents: [{ intent: '实际使用限制', constraints: [], groupKey: null }] };
  const adapter = (providerId) => ({ providerId, capability: 'search', authClass: 'official-secret', retrieve: () => ({
    ok: true, provider_id: providerId, capability: 'search', auth_class: 'official-secret', retrieved_at: '2026-10-10T00:00:00.000Z',
    items: ['100', '200'].map((id, i) => ({ identity: { kind: 'candidate', questionId: id },
      provenance: { route: 'offline-test', rank: i + 1, rankOrigin: 'fixture_order' }, facts: {}, source_url: null })),
    completeness: { status: 'unknown', evidence: { signal: 'absent' } } }) });
  const baseline = tmpDir('p4-replay-clar-');
  const common = { topic: '家庭 IPv6 远程访问有哪些限制？', workDir: baseline, runtime: genericRuntime(), captureAdapter, ...offline,
    seam: createProviderSeam({ adapters: [adapter('fixture-official'), adapter('fixture-global')] }) };
  const pending = await composeP1Research({ ...common, plan });
  assert.equal(pending.clarificationRequired, true, 'fixture must need a clarification');
  const done = await composeP1Research({ ...common,
    clarificationResponse: { schemaVersion: 1, binding: pending.clarificationRequest.binding, clarification: { forceGroupIds: ['200'] } } });
  assert.equal(done.ok, true, JSON.stringify(done));

  const outDir = path.join(tmpDir('p4-replay-'), 'single');
  const replay = await replayAnalysis(baseline, { outDir, runtime: genericRuntime(), ...offline });
  assert.equal(replay.ok, true, JSON.stringify(replay.info));
  assert.equal(replay.info.clarified, true);
  assert.deepEqual(readJson(outDir, 'source-group-selection-decision.json').selectedGroups.map((g) => g.questionId), ['200']);
});

test('RP4: unrecorded searches and a different selection are fidelity failures', async () => {
  const baseline = await completedRun('p4-replay-base-');
  const pool = readJson(baseline, 'retrieval-rounds/accumulated-pool.json');
  const dropped = pool.channels.shift();
  writeJson(baseline, 'retrieval-rounds/accumulated-pool.json', pool);
  const outDir = path.join(tmpDir('p4-replay-'), 'single');
  const replay = await replayAnalysis(baseline, { outDir, runtime: runtime(), ...offline });
  assert.equal(replay.ok, false);
  assert.deepEqual(replay.info.fidelity.unrecordedSearches, [{ providerId: dropped.channel.providerId, query: dropped.channel.query }]);
  assert.equal(readJson(outDir, REPLAY_INFO_FILENAME).fidelity.ok, false);

  // The baseline claims a group the recorded pool would never select.
  const other = await completedRun('p4-replay-base-');
  const decision = readJson(other, 'source-group-selection-decision.json');
  decision.selectedGroups = decision.selectedGroups.filter((g) => g.questionId === '100');
  writeJson(other, 'source-group-selection-decision.json', decision);
  const second = await replayAnalysis(other, { outDir: path.join(tmpDir('p4-replay-'), 'x'), runtime: runtime(), ...offline });
  assert.equal(second.ok, false);
  assert.equal(second.info.fidelity.selectionMatches, false);
});

test('RP5: an empty captured title is filled from the recorded search title and disclosed', async () => {
  const baseline = await completedRun('p4-replay-base-');
  const answersFile = path.join(baseline, 'zhihu', '200', 'answers.json');
  writeJson(path.dirname(answersFile), 'answers.json', { ...JSON.parse(fs.readFileSync(answersFile, 'utf8')), questionTitle: '' });
  const groups = readJson(baseline, 'multi-group-state.json');
  groups.groups['200'].artifactHashes.answersJson = sha256(fs.readFileSync(answersFile, 'utf8'));
  writeJson(baseline, 'multi-group-state.json', groups);
  const pool = readJson(baseline, 'retrieval-rounds/accumulated-pool.json');
  pool.candidates.find((c) => c.identity.questionId === '200').facts.title = '企业为什么还需要工程师？ - 知乎';
  writeJson(baseline, 'retrieval-rounds/accumulated-pool.json', pool);
  const outDir = path.join(tmpDir('p4-replay-'), 'single');
  const replay = await replayAnalysis(baseline, { outDir, runtime: runtime(), ...offline });
  assert.equal(replay.ok, true, JSON.stringify(replay.info));
  assert.deepEqual(replay.info.titleFilledFromSearch, ['200']);
  assert.equal(readJson(outDir, 'zhihu/200/answers.json').questionTitle, '企业为什么还需要工程师？');
  assert.equal(readJson(outDir, 'zhihu/100/answers.json').questionTitle, 'AI 编程工具会让初级程序员失业吗？');
});

test('RP6: refusals — non-empty output, unfinished baseline, CLI usage', async () => {
  const baseline = await completedRun('p4-replay-base-');
  const busy = tmpDir('p4-replay-busy-');
  fs.writeFileSync(path.join(busy, 'x'), 'x');
  await assert.rejects(() => replayAnalysis(baseline, { outDir: busy, runtime: runtime(), ...offline }), (e) => e.code === 'OUT_NOT_EMPTY');
  const pendingDecision = readJson(baseline, 'source-group-selection-decision.json');
  writeJson(baseline, 'source-group-selection-decision.json', { ...pendingDecision, verdict: 'clarify' });
  await assert.rejects(() => replayAnalysis(baseline, { outDir: path.join(tmpDir('p4-replay-'), 'y'), runtime: runtime(), ...offline }),
    (e) => e.code === 'BASELINE_INCOMPLETE');
  for (const args of [[], [baseline], [baseline, '--out'], [baseline, '--out', 'o', '--analysis', 'x'], [baseline, '--out', 'o', '--bogus']]) {
    const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
  }
});
