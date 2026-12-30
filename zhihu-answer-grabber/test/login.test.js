// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const preflight = fileURLToPath(new URL('../scripts/preflight.mjs', import.meta.url));
const fixture = new URL('../test-support/login-browser.mjs', import.meta.url).href;

function sandbox(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'zhigrab-login-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  return (args, overrides = {}, script = cli) => {
    const result = spawnSync(process.execPath, ['--import', fixture, script, ...args, '--json'], {
      cwd, encoding: 'utf8', timeout: 15000,
      env: {
        ...process.env, ZAG_CONFIG_DIR: cwd, ZHIHU_COOKIE: '', ZHIHU_SECRET: '',
        ZHIHU_CLI_CONFIG: path.join(cwd, 'absent.json'), ZAG_AUTO_LOGIN: '0', ...overrides,
      },
    });
    assert.ifError(result.error);
    assert.ok(!`${result.stdout}${result.stderr}`.includes('PRIVATE_FIXTURE'));
    assert.ok(!`${result.stdout}${result.stderr}`.includes(cwd));
    return { exit: result.status, json: JSON.parse(result.stdout) };
  };
}

test('login persists a dedicated profile usable by a later preflight without search authorization', t => {
  const run = sandbox(t);
  const login = run(['login']);
  assert.equal(login.exit, 0);
  assert.deepEqual(login.json, { schemaVersion: 1, ok: true, command: 'login', source: 'browser' });
  const state = run([], {}, preflight);
  assert.deepEqual(state.json.cookie, { configured: true, usable: true, source: 'browser', error: 'none' });
  assert.equal(state.json.secret.usable, false);
});

test('grab opens login once if needed and later grabs reuse the session without a visible window', t => {
  const run = sandbox(t);
  const first = run(['grab', '123'], { ZAG_AUTO_LOGIN: '1' });
  assert.equal(first.exit, 0);
  assert.equal(first.json.capturedAnswerCount, 1);
  assert.equal(first.json.questionTitle, '离线测试');
  const second = run(['grab', '123', '--out-dir', 'second'], { LOGIN_SCENARIO: 'cancel' });
  assert.equal(second.exit, 0);
  assert.equal(second.json.stage, 'captured');
  assert.equal(second.json.verified, false);
});

for (const [scenario, expected] of [
  ['cancel', 'login_cancelled'], ['timeout', 'login_timeout'],
  ['incomplete', 'login_incomplete'], ['volatile', 'login_not_saved'],
]) {
  test(`login: ${scenario} does not report saved credentials`, t => {
    const result = sandbox(t)(['login'], { LOGIN_SCENARIO: scenario });
    assert.equal(result.exit, 1);
    assert.equal(result.json.error.type, expected);
  });
}

test('non-interactive missing configuration and invalid input never request login', t => {
  const run = sandbox(t);
  assert.equal(run(['grab', '123']).json.error.type, 'configuration_error');
  assert.equal(run(['grab', 'bad'], { ZAG_AUTO_LOGIN: '1' }).json.error.type, 'invalid_input');
  assert.equal(run(['search', 'topic'], { ZAG_AUTO_LOGIN: '1' }).json.error.type, 'configuration_error');
  assert.equal(run(['search', 'topic', '--search-source', 'web']).json.error.type, 'configuration_error');
  assert.equal(run(['search', 'topic', '--search-source', 'wrong']).json.error.type, 'invalid_input');
  assert.equal(run(['login', '--comments']).json.error.type, 'invalid_input');
  assert.equal(run([], {}, preflight).json.cookie.configured, false);
});

test('a saved profile can renew on 401, but a 403 does not launch a login', t => {
  const run = sandbox(t);
  assert.equal(run(['login']).exit, 0);
  const refused = run(['grab', '123'], { LOGIN_SCENARIO: 'forbidden', ZAG_AUTO_LOGIN: '1' });
  assert.equal(refused.json.error.type, 'http_error');
  assert.match(refused.json.error.message, /403/);
  const renewed = run(['grab', '123'], { LOGIN_SCENARIO: 'expired', ZAG_AUTO_LOGIN: '1' });
  assert.equal(renewed.json.questionTitle, '离线测试');
  assert.equal(renewed.json.capturedAnswerCount, 1);
});

test('search can enrich answer counts with the saved profile, without prompting', t => {
  const run = sandbox(t);
  const options = { ZHIHU_SECRET: 'PRIVATE_FIXTURE', ZAG_AUTO_LOGIN: '1', LOGIN_SCENARIO: 'cancel' };
  assert.equal(run(['search', '测试'], options).json.candidates[0].answerCount, null);
  assert.equal(run(['login']).exit, 0);
  assert.equal(run(['search', '测试'], options).json.candidates[0].answerCount, 1);
});

test('without a platform key, search uses the saved browser session and only unique Zhihu questions', t => {
  const run = sandbox(t);
  assert.equal(run(['login']).exit, 0);
  const result = run(['search', '主题']);
  assert.equal(result.exit, 0);
  assert.equal(result.json.source, 'web');
  assert.deepEqual(result.json.candidates.map(c => [c.questionId, c.title, c.answerCount]), [
    ['123', '同一个问题', null], ['9876543210987654321', '第二个问题', null],
  ]);
  assert.equal(result.json.candidates[0].url, 'https://www.zhihu.com/question/123');
  assert.equal(run(['search', '主题', '--search-source', 'official']).json.error.type, 'configuration_error');
  const blocked = run(['search', '主题', '--search-source', 'web'], { LOGIN_SCENARIO: 'forbidden', ZHIHU_SECRET: 'PRIVATE_FIXTURE' });
  assert.equal(blocked.exit, 1);
  assert.match(blocked.json.error.message, /403/);
  const challenge = run(['search', '主题'], { LOGIN_SCENARIO: 'challenge' });
  assert.equal(challenge.json.error.type, 'web_search_failed');
  assert.equal(challenge.json.candidates, undefined);
});
