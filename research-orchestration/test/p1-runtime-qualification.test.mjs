// SPDX-License-Identifier: AGPL-3.0-only
/**
 * test/p1-runtime-qualification.test.mjs
 *
 * Automatic selection is gated PER RUNTIME: only a runtime with a NAMED
 * `CAPABILITY_ISOLATION_AVAILABLE[runtime] = YES` in the approved scope may be
 * enabled, and `NO`/`UNKNOWN` fails closed as
 * `capability_isolation_unavailable` — no cross-runtime inference, no silent
 * fallback (docs/specs/v0.3-product-scope.md §5 / R2-4, §T5; the named YES
 * runtimes are listed in docs/specs/research-orchestration-scope.md §1).
 *
 * Selecting a model is what ENABLES a runtime, so the selection path is the
 * gate:
 *
 *   Q1  a provider/model with no named qualification is refused with
 *       `capability_isolation_unavailable` before any credential or transport
 *       is touched, and no run directory is created;
 *   Q2  the "any OpenAI-compatible endpoint" path (`--base-url`) is not an
 *       unqualified-runtime bypass: the same refusal, with zero model calls;
 *   Q3  the refusal names the refused runtime and the governing Spec, and does
 *       not invent a qualification rule of its own.
 *
 * Q8 onward exercise explicit operator choices, not canonical qualifications.
 * Fully offline: the HTTP transport is replaced, not model selection.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { composeP1Research } from '../lib/p1-runtime-composer.mjs';
import { stateFile } from '../lib/state.mjs';
import { fakeModelFetch, messagesOf } from './helpers/fake-model-transport.mjs';
import { PLAN, DOCS, captureAdapter, embeddingProvider, runner } from './helpers/p1-offline-run.mjs';
import { writeReport } from '../lib/report.mjs';

const TOPIC = 'AI 编程工具会取代程序员吗';
const SPEC = 'docs/specs/research-orchestration-scope.md';
const QUALIFICATION_CODE = 'capability_isolation_unavailable';

const tmpWork = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

/** A transport that answers every request with 400 and records the calls. */
function unreachableTransport() {
  let calls = 0;
  const fetchImpl = fakeModelFetch(() => {
    calls += 1;
    return { status: 400, body: { error: { message: 'fake: unauthorized' } } };
  });
  return { fetchImpl, calls: () => calls };
}

// Run the actual CLI, replacing only HTTP. An invalid plan stops the normal
// research path before any source search. The probe never starts a research run.
function runSelection(t, args, expected, env = {}) {
  const cwd = tmpWork('model-selection-');
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const helper = new URL('./helpers/fake-model-transport.mjs', import.meta.url).href;
  const cli = fileURLToPath(new URL('../bin/research-p1.mjs', import.meta.url));
  const preload = path.join(cwd, 'offline.mjs');
  fs.writeFileSync(preload, `
    import { fakeModelFetch } from ${JSON.stringify(helper)};
    const expected = ${JSON.stringify(expected)};
    const fake = fakeModelFetch(() => expected.tools ? {toolCall:true} : expected.reply);
    globalThis.fetch = async (url, init) => {
      const response = await fake(url,init);
      const { body, headers } = fake.calls.at(-1);
      if (String(url) !== expected.url || body.model !== expected.id || body.tools?.length ||
          (expected.keyless && headers.authorization !== undefined) ||
          (expected.key && headers.authorization !== 'Bearer ' + expected.key)) {
        process.exit(77);
      }
      process.stderr.write('REQUEST_OK\\n');
      return response;
    };
  `);
  const child = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, cli, ...args, '--json'], {
    cwd, timeout: 20_000, encoding: 'utf8',
    env: { ...process.env, CMD_API_KEY: '', RESEARCH_MODEL_API_KEY: '', RESEARCH_MODEL_CREDENTIAL_PROFILE: '',
      DEEPSEEK_API_KEY: '', ...env },
  });
  assert.ifError(child.error);
  assert.notEqual(child.status, 77, 'wrong model, endpoint, credential or tools');
  assert.doesNotMatch(child.stdout + child.stderr, /synthetic-key/);
  return { status: child.status, output: JSON.parse(child.stdout), calls: child.stderr.split('REQUEST_OK').length - 1,
    workCreated: fs.existsSync(path.join(cwd, 'work')) };
}

const cmdSpec = 'commandcode/deepseek/deepseek-v4.1-flash';
const cmdRequest = { url: 'https://api.commandcode.ai/provider/v1/chat/completions',
  id: 'deepseek/deepseek-v4.1-flash', key: 'synthetic-key-command', reply: '{"ok":true}' };

test('Q8: explicit Command Code selection reaches the planner, no alternate model or credential', t => {
  const r = runSelection(t, ['合成话题', '--model', cmdSpec], cmdRequest,
    { CMD_API_KEY: cmdRequest.key, DEEPSEEK_API_KEY: 'synthetic-key-other' });
  assert.equal(r.calls, 1);
  assert.equal(r.output.error.type, 'planner_failed');
});

test('Q9: --check-model checks built-in and custom transports without creating a run', t => {
  for (const [args, req] of [
    [['--model', 'deepseek/deepseek-flash'], { id: 'deepseek-flash', url: 'https://api.deepseek.com/chat/completions' }],
    [['--model', 'local/abc', '--base-url', 'http://127.0.0.1:13412/v1'], { id: 'abc', url: 'http://127.0.0.1:13412/v1/chat/completions' }],
  ]) {
    const r = runSelection(t, ['--check-model', ...args], { ...req, reply: '{"ok":true}' },
      { RESEARCH_MODEL_API_KEY: 'synthetic-key-model' });
    assert.equal(r.status, 0, JSON.stringify(r.output));
    assert.equal(r.calls, 1);
    assert.equal(r.output.model, args[1]);
    assert.equal(r.workCreated, false);
  }
});

test('Q10: Command Code does not forward credentials to a user URL, accept tool use, or silently borrow other keys', t => {
  const args = ['--check-model', '--model', cmdSpec];
  const auth = { CMD_API_KEY: cmdRequest.key };
  const refused = runSelection(t, [...args, '--base-url', 'https://example.invalid/v1'], cmdRequest, auth);
  assert.equal(refused.calls, 0);
  assert.equal(refused.output.ok, false);
  const missing = runSelection(t, args, cmdRequest, { DEEPSEEK_API_KEY: 'synthetic-key-other' });
  assert.equal(missing.calls, 0);
  assert.match(missing.output.error.message, /CMD_API_KEY/);
  const research = runSelection(t, ['合成话题', '--model', cmdSpec, '--search-source', 'web'], cmdRequest);
  assert.equal(research.output.error.type, 'credential_unavailable');
  assert.equal(research.calls, 0);
  assert.equal(research.workCreated, false);
  const tools = runSelection(t, args, { ...cmdRequest, tools: true }, auth);
  assert.equal(tools.calls, 1);
  assert.equal(tools.output.ok, false);
  assert.notEqual(tools.status, 0);
});

test('Q11: web-only search and an explicit model reach analysis, synthesis, report and bound resume', async t => {
  const workDir = tmpWork('web-model-run-');
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const searches = [];
  const fetchImpl = fakeModelFetch(body => {
    const { user } = messagesOf(body);
    const tokens = [...user.matchAll(/\[BEGIN UNTRUSTED_DATA token=([A-Za-z0-9]+)/g)].map(m => m[1]);
    if (tokens.length) return JSON.stringify({
      main: tokens.map((tokenRef, i) => ({ tokenRef, statement: `主题观点${tokens.length}-${i}` })),
      minority: [], contradictory: [], expertEvidenceRichTokens: [],
    });
    const { claims } = JSON.parse(user);
    return JSON.stringify({
      families: [{ aspect: '岗位', anchorClaimId: claims[0].claimId,
        members: claims.map(({ claimId }) => ({ claimId, stance: 'ASSERTS' })) }],
      unresolvedClaimIds: [],
    });
  });
  const options = {
    workDir, topic: TOPIC, searchSource: 'web', operatorSelected: true,
    model: 'fixture/text', modelBaseUrl: 'http://127.0.0.1:13412/v1',
    fetchImpl, captureAdapter, embeddingProvider,
    runner(name, args) {
      if (name !== 'zhihu-web-search') return runner(name, args);
      searches.push(args[0]);
      const candidates = Object.values(DOCS).map(({ questionId, questionTitle }) => ({
        questionId, title: questionTitle, answerCount: null, url: `https://www.zhihu.com/question/${questionId}`,
      }));
      return { status: 0, stdout: JSON.stringify({ ok: true, source: 'web', candidates }) };
    },
  };
  const result = await composeP1Research({ ...options, plan: PLAN });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(searches, PLAN.queryVariants);
  assert.deepEqual(fetchImpl.calls.map(c => c.body.model), ['text', 'text', 'text']);
  writeReport(workDir);
  assert.match(fs.readFileSync(path.join(workDir, 'report.md'), 'utf8'), /主题观点/);
  assert.equal((await composeP1Research({ ...options, searchSource: 'auto' })).ok, true);
  assert.equal((await composeP1Research({ ...options, searchSource: 'official' })).ok, false);
  assert.equal(fetchImpl.calls.length, 3);
  assert.deepEqual(searches, PLAN.queryVariants);
});

test('Q12: local endpoint works without an authorization header; remote endpoints require a dedicated key', t => {
  const args = ['--check-model', '--model', 'local/abc', '--base-url'];
  const local = runSelection(t, [...args, 'http://127.0.0.1:13412/v1'], {
    url: 'http://127.0.0.1:13412/v1/chat/completions', id: 'abc', keyless: true, reply: '{"ok":true}',
  }, { DEEPSEEK_API_KEY: 'synthetic-key-other' });
  assert.equal(local.status, 0);
  assert.equal(local.calls, 1);
  const remote = runSelection(t, [...args, 'https://example.invalid/v1'], {});
  assert.equal(remote.calls, 0);
  assert.equal(remote.output.error.type, 'credential_unavailable');
});

test('Q13: a partially rejected web round cannot trigger capture or analysis', async t => {
  const workDir = tmpWork('web-partial-');
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const calls = [];
  const fetchImpl = fakeModelFetch('unexpected');
  const result = await composeP1Research({
    workDir, topic: TOPIC, plan: PLAN, searchSource: 'web', operatorSelected: true,
    model: 'fixture/text', modelBaseUrl: 'http://127.0.0.1:13412/v1', fetchImpl, embeddingProvider,
    runner(name) {
      calls.push(name);
      if (calls.length > 1) return { status: 1, stdout: '{"ok":false,"error":{"type":"web_search_failed"}}' };
      const candidates = [{ questionId: '100', title: '岗位影响', url: 'https://www.zhihu.com/question/100' }];
      return { status: 0, stdout: JSON.stringify({ ok: true, source: 'web', candidates }) };
    },
  });
  assert.equal(result.code, 'retrieval_failed');
  assert.deepEqual(calls, ['zhihu-web-search', 'zhihu-web-search']);
  assert.equal(fetchImpl.calls.length, 0);
});

test('Q1: a provider/model with no named qualification is refused, with no run created', async () => {
  const workDir = tmpWork('p1-qualification-unknown-');
  const { fetchImpl, calls } = unreachableTransport();

  const out = await composeP1Research({
    topic: TOPIC,
    workDir,
    model: 'unknownvendor/some-model',
    fetchImpl,
  });

  assert.equal(out.ok, false, 'an unqualified runtime must not be enabled');
  assert.equal(out.code, QUALIFICATION_CODE, `expected the capability-isolation refusal, got ${JSON.stringify(out)}`);
  assert.equal(calls(), 0, 'a refused runtime must never reach the transport');
  assert.equal(
    fs.existsSync(stateFile(workDir)),
    false,
    'a refused runtime must not create a run checkpoint',
  );
});

test('Q2: a custom OpenAI-compatible endpoint is not an unqualified-runtime bypass', async () => {
  const workDir = tmpWork('p1-qualification-endpoint-');
  const { fetchImpl, calls } = unreachableTransport();

  const out = await composeP1Research({
    topic: TOPIC,
    workDir,
    model: 'antigravity/claude-sonnet-4-6',
    modelBaseUrl: 'http://127.0.0.1:8045/v1',
    fetchImpl,
  });

  assert.equal(out.ok, false, 'a base URL must not enable an unqualified runtime');
  assert.equal(out.code, QUALIFICATION_CODE, `expected the capability-isolation refusal, got ${JSON.stringify(out)}`);
  assert.equal(calls(), 0, 'a refused runtime must never reach the endpoint');
  assert.equal(fs.existsSync(stateFile(workDir)), false);
});

test('Q3: the refusal names the runtime and the governing Spec', async () => {
  const workDir = tmpWork('p1-qualification-reason-');
  const out = await composeP1Research({
    topic: TOPIC,
    workDir,
    model: 'antigravity/claude-sonnet-4-6',
    modelBaseUrl: 'http://127.0.0.1:8045/v1',
    fetchImpl: unreachableTransport().fetchImpl,
  });

  assert.equal(out.ok, false);
  const details = String(out.details ?? '');
  assert.match(details, /antigravity-api-tool-less/, 'the refusal must name the refused runtime identity');
  assert.match(details, /CAPABILITY_ISOLATION_AVAILABLE/, 'the refusal must name the governing criterion');
  assert.ok(details.includes(SPEC), `the refusal must point at ${SPEC}`);
  assert.doesNotMatch(details, /127\.0\.0\.1|8045/, 'the refusal must not echo the configured endpoint');
});

test('Q4: the same provider label with a DIFFERENT model is not qualified', async () => {
  const workDir = tmpWork('p1-qualification-sibling-model-');
  const { fetchImpl, calls } = unreachableTransport();

  const out = await composeP1Research({
    topic: TOPIC,
    workDir,
    model: 'deepseek/unqualified-model',
    fetchImpl,
  });

  assert.equal(out.ok, false, 'a sibling model must not inherit the runtime qualification');
  assert.equal(out.code, QUALIFICATION_CODE, `expected the capability-isolation refusal, got ${JSON.stringify(out)}`);
  assert.equal(calls(), 0, 'an unqualified model must never reach the transport');
  assert.equal(fs.existsSync(stateFile(workDir)), false, 'refusal must precede the checkpoint');
});

test('Q5: a qualified model pointed at an operator endpoint is not qualified', async () => {
  const workDir = tmpWork('p1-qualification-model-endpoint-');
  const { fetchImpl, calls } = unreachableTransport();

  const out = await composeP1Research({
    topic: TOPIC,
    workDir,
    model: 'deepseek/deepseek-v4-pro',
    modelBaseUrl: 'https://example.invalid/v1',
    fetchImpl,
  });

  assert.equal(out.ok, false, 'the qualification is bound to the actual endpoint, not only the label');
  assert.equal(out.code, QUALIFICATION_CODE, `expected the capability-isolation refusal, got ${JSON.stringify(out)}`);
  assert.equal(calls(), 0, 'an unqualified endpoint must never reach the transport');
  assert.equal(fs.existsSync(stateFile(workDir)), false, 'refusal must precede the checkpoint');
  assert.doesNotMatch(String(out.details ?? ''), /example\.invalid/, 'the refusal must not echo the configured endpoint');
});

test('Q6: the refusal happens before ANY run artifact is created', async () => {
  const workDir = tmpWork('p1-qualification-no-artifacts-');
  const { fetchImpl, calls } = unreachableTransport();

  const out = await composeP1Research({
    topic: TOPIC,
    workDir,
    model: 'deepseek/deepseek-v4-pro',
    modelBaseUrl: 'https://example.invalid/v1',
    fetchImpl,
  });

  assert.equal(out.ok, false);
  assert.equal(calls(), 0);
  assert.deepEqual(fs.readdirSync(workDir), [], 'no state, events or result may be written before the gate passes');
});

/**
 * The PUBLIC entrypoint (bin/research-p1.mjs) must reach the same gate and must
 * expose no way to inject a runtime object. Only `--model` / `--base-url` are
 * forwarded, and the composer gates them. The injected-`runtime` seam is the
 * deterministic test / evidence seam (P2A T14 harness, fake runtimes), where the
 * CALLER owns the object and its qualification — it is not reachable from the CLI.
 */
test('Q7: the public CLI has no runtime-injection path and is gated', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const cli = path.join(repoRoot, 'research-orchestration', 'bin', 'research-p1.mjs');

  const workDir = tmpWork('p1-qualification-cli-');
  const r = spawnSync(process.execPath, [
    cli, 'synthetic topic', '--work', workDir, '--model', 'unknownvendor/some-model', '--json',
  ], { encoding: 'utf8', timeout: 120_000 });

  assert.notEqual(r.status, 0, `the CLI must fail closed, got status ${r.status}: ${r.stderr}`);
  const payload = JSON.parse(r.stdout);
  assert.equal(payload.ok, false);
  assert.equal(payload.error?.type, QUALIFICATION_CODE, `expected the capability-isolation refusal, got ${r.stdout}`);
  assert.deepEqual(fs.readdirSync(workDir), [], 'the CLI must not write artifacts for a refused runtime');

  // Structural guard: the CLI forwards only model selection, never a runtime
  // object, so it cannot skip the gate that lives at the composition boundary.
  const source = fs.readFileSync(cli, 'utf8');
  assert.doesNotMatch(source, /composeP1Research\(\{[\s\S]*?\bruntime\s*:/,
    'the public CLI must not pass an injected runtime to the composer');
});
