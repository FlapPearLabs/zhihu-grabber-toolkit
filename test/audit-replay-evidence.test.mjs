// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { audit } from '../scripts/audit-replay-evidence.mjs';

const sources = new Map([
  ['ref-a', { questionId: 'question', groupId: 'private-group', answerId: 'answer-a' }],
  ['alias-a', { questionId: 'question', groupId: 'private-group', answerId: 'answer-a' }],
  ['ref-b', { questionId: 'question', groupId: 'private-group', answerId: 'answer-b' }],
  ['ref-c', { questionId: 'question', groupId: 'private-group', answerId: 'answer-c' }],
  ['foreign', { questionId: 'other', groupId: 'private-group', answerId: 'answer-a' }],
  ['wrong-group', { questionId: 'question', groupId: 'other-group', answerId: 'answer-a' }]
]);
const group = () => ({ groupId: 'private-group', canonicalGroupIdentity: { questionId: 'question' },
  expertEvidenceRichRefs: ['ref-a', 'alias-a', 'ref-c'], claims: {
    main: [{ sourceRefs: ['ref-a', 'ref-b'] }],
    minority: [{ sourceRefs: [{ sourceRef: 'alias-a', groupId: 'private-group', authorRef: 'private-author' }] }],
    contradictory: [{ sourceRefs: ['ref-a'] }]
  } });

test('reuse is valid; intersections count distinct answers, not keys or authors', () => {
  assert.deepEqual(audit([group()], sources), { ok: true, groups: [{
    main: 1, minority: 1, contradictory: 1, mentions: 4, cited: 2, rich: 2,
    richCited: 1, minorityAlsoContradictory: 1, multiSourceClaims: 1,
    reusedAnswers: 1, invalid: 0
  }] });
});

test('empty rich candidates and empty claim categories are valid', () => {
  const g = group();
  g.expertEvidenceRichRefs = [];
  g.claims.contradictory = [];
  g.claims.minority[0].sourceRefs = ['ref-c'];
  assert.deepEqual(audit([g], sources), { ok: true, groups: [{
    main: 1, minority: 1, contradictory: 0, mentions: 3, cited: 3, rich: 0,
    richCited: 0, minorityAlsoContradictory: 0, multiSourceClaims: 1,
    reusedAnswers: 0, invalid: 0
  }] });
});

test('object references allow missing or null authors and optional matching group IDs', () => {
  for (const ref of [
    { sourceRef: 'alias-a' },
    { sourceRef: 'alias-a', authorRef: null },
    { sourceRef: 'alias-a', groupId: 'private-group' },
    { sourceRef: 'alias-a', groupId: 'private-group', authorRef: null }
  ]) {
    const g = group();
    g.claims.minority[0].sourceRefs = [ref];
    assert.deepEqual(audit([g], sources), audit([group()], sources));
  }
});

test('repeated claims across categories count separately without becoming multi-source', () => {
  const g = group();
  const claim = { sourceRefs: ['ref-a'] };
  g.claims = { main: [claim], minority: [claim], contradictory: [claim] };
  assert.deepEqual(audit([g], sources), { ok: true, groups: [{
    main: 1, minority: 1, contradictory: 1, mentions: 3, cited: 1, rich: 2,
    richCited: 1, minorityAlsoContradictory: 1, multiSourceClaims: 0,
    reusedAnswers: 1, invalid: 0
  }] });
});

test('aliases and repeated mentions do not inflate distinct answers per claim', () => {
  const g = group();
  g.claims = { main: [{ sourceRefs: ['ref-a', 'alias-a', 'ref-a'] },
    { sourceRefs: ['ref-b', 'ref-b'] }], minority: [], contradictory: [] };
  const { ok, groups: [r] } = audit([g], sources);
  assert.equal(ok, true);
  assert.deepEqual([r.mentions, r.cited, r.multiSourceClaims, r.reusedAnswers, r.invalid],
    [5, 2, 0, 2, 0]);
});

test('invalid references do not contribute to reuse or multi-source counts', () => {
  const g = group();
  g.claims = { main: [{ sourceRefs: ['ref-a', 'wrong-group', 'foreign', 'unknown'] }],
    minority: [], contradictory: [] };
  assert.deepEqual(audit([g], sources), { ok: false, groups: [{
    main: 1, minority: 0, contradictory: 0, mentions: 4, cited: 1, rich: 2,
    richCited: 1, minorityAlsoContradictory: 0, multiSourceClaims: 0,
    reusedAnswers: 0, invalid: 3
  }] });
});

test('reject malformed, missing, cross-group and empty claim references', () => {
  for (const refs of [[], null, undefined, [''], ['unknown'], ['foreign'], ['wrong-group'], [null],
    [{}], [{ sourceRef: 'ref-a', groupId: 'wrong', authorRef: 'private-author' }],
    [{ sourceRef: 'ref-a', groupId: null }], [{ sourceRef: 'wrong-group', groupId: 'private-group' }]]) {
    const g = group();
    g.claims.main[0].sourceRefs = refs;
    const result = audit([g], sources);
    assert.equal(result.ok, false);
    assert.equal(result.groups[0].invalid, 1);
    assert.doesNotMatch(JSON.stringify(result), /private|unknown|foreign|ref-a|wrong-group/);
  }
});

test('reject missing or mismatched source group and question IDs', () => {
  for (const field of ['groupId', 'questionId']) {
    for (const value of [undefined, null, '', 'other']) {
      const index = new Map(sources);
      index.set('ref-b', { ...sources.get('ref-b'), [field]: value });
      const result = audit([group()], index);
      assert.equal(result.ok, false);
      assert.equal(result.groups[0].invalid, 1);
    }
  }
});

test('reject rich references from another group or question and malformed candidates', () => {
  for (const refs of [['wrong-group'], ['foreign'], ['unknown'], [42], [null],
    [{ sourceRef: 'ref-a' }], null, undefined]) {
    const result = audit([{ ...group(), expertEvidenceRichRefs: refs }], sources);
    assert.equal(result.ok, false);
    assert.equal(result.groups[0].invalid, 1);
  }
});

test('reject unknown groups, duplicate groups and missing inputs', () => {
  const unknown = { ...group(), groupId: 'unknown-group' };
  const result = audit([unknown], sources);
  assert.equal(result.ok, false);
  assert.equal(result.groups[0].invalid, 7);
  assert.equal(result.groups[0].cited, 0);
  assert.equal(result.groups[0].rich, 0);
  const duplicate = audit([group(), group()], sources);
  assert.equal(duplicate.ok, false);
  assert.deepEqual(duplicate.groups.map(r => r.invalid), [0, 1]);
  assert.deepEqual(audit([], sources), { ok: false, groups: [] });
  assert.deepEqual(audit([group()], null), { ok: false, groups: [] });
});

test('preserve group ordering and keep answer reuse local to each group', () => {
  const other = { groupId: 'other-group', canonicalGroupIdentity: { questionId: 'question' },
    expertEvidenceRichRefs: [], claims: { main: [], minority: [],
      contradictory: [{ sourceRefs: ['wrong-group'] }] } };
  const result = audit([other, group()], sources);
  assert.equal(result.ok, true);
  assert.deepEqual(result.groups.map(r => [r.main, r.mentions, r.reusedAnswers]),
    [[0, 1, 0], [1, 4, 1]]);
  assert.doesNotMatch(JSON.stringify(result), /private|other-group|question|answer-a|ref-a/);
});

const path = name => fileURLToPath(new URL('../' + name, import.meta.url));
const run = (...args) => spawnSync(process.execPath,
  [path('scripts/audit-replay-evidence.mjs'), ...args], { encoding: 'utf8', env: {} });

test('CLI audits only the public legacy checkpoint', () => {
  const p = run(path('research-orchestration/test/fixtures/p1-legacy-checkpoint'));
  assert.equal(p.status, 0);
  assert.equal(p.stderr, '');
  const result = JSON.parse(p.stdout);
  assert.equal(result.ok, true);
  assert.deepEqual(result.groups.map(r => [r.main, r.minority, r.invalid]), [[1, 1, 0], [1, 1, 0]]);
});

test('CLI emits one JSON decision and exits 1 on invalid input', () => {
  for (const args of [[], [''], ['a', 'b'], [path('research-orchestration/test/fixtures/nonexistent-checkpoint')]]) {
    const p = run(...args);
    assert.equal(p.status, 1);
    assert.equal(p.stderr, '');
    assert.equal(p.stdout, JSON.stringify({ ok: false, groups: [] }) + '\n');
  }
});
