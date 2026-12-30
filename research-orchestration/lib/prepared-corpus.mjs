// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { explicitQuestions } from './explicit-questions.mjs';
import { composeP1Research } from './p1-runtime-composer.mjs';
import { CorpusInputError, localCaptureAdapter, plainDirectory, plainFile, readCaptures, reserveOutput } from './local-captures.mjs';
import { projectionBudget } from './projection-budget.mjs';

const RECEIPT = 'prepared-corpus.json';
const CONTROLS = [
  'orchestration-state.json', 'research-plan.json', 'source-group-selection-decision.json',
  'retrieval-rounds/accumulated-pool.json', 'multi-group-state.json', 'coverage-state.json',
];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function captureId(captures) {
  return digest(JSON.stringify([...captures].map(([id, { files }]) =>
    [id, ...[...files].map(([name, bytes]) => [name, digest(bytes)])])));
}

function controls(dir, ids) {
  const files = [...CONTROLS, ...ids.map(id => `zhihu/${id}/handoff.json`)];
  return files.map(name => {
    const file = path.join(dir, name);
    plainDirectory(path.dirname(file), 'INPUT_CHANGED');
    return [name, digest(plainFile(file, 'INPUT_CHANGED'))];
  });
}

// This is a local consistency receipt, not an authenticity claim. Keeping
// the printed fingerprint separately also detects a replaced receipt.
function fingerprint(dir, summary) {
  return digest(JSON.stringify([summary, controls(dir, summary.questionIds)]));
}

export function checkPrepared(input, expected) {
  const dir = path.resolve(input);
  try {
    plainDirectory(dir, 'INPUT_CHANGED');
    const { fingerprint: recorded, ...summary } = JSON.parse(plainFile(path.join(dir, RECEIPT), 'INPUT_CHANGED'));
    const ids = summary.questionIds;
    if (!Array.isArray(ids) || !ids.length || !ids.every(id => typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id)) ||
        new Set(ids).size !== ids.length || summary.status !== 'prepared' ||
        (expected !== undefined && expected !== recorded) || fingerprint(dir, summary) !== recorded ||
        captureId(readCaptures(path.join(dir, 'zhihu'), ids)) !== summary.captureId) {
      throw new CorpusInputError('INPUT_CHANGED');
    }
    return { status: 'intact', fingerprint: recorded };
  } catch {
    throw new CorpusInputError('INPUT_CHANGED');
  }
}

export async function prepareCorpus({ topic, raw, questionList, out, embeddingProvider }) {
  let scope;
  try {
    scope = explicitQuestions(topic, questionList);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new CorpusInputError('INVALID_SCOPE');
  }
  const source = path.resolve(raw);
  const workDir = path.resolve(out);
  const captures = readCaptures(source, scope.questionIds);
  const preparationId = captureId(captures);
  reserveOutput(source, workDir);
  const result = await composeP1Research({
    ...scope, topic, workDir, embeddingProvider, preparationId,
    captureAdapter: localCaptureAdapter(captures),
  });
  if (!result.prepared) throw new CorpusInputError(result.code ?? 'PREPARATION_FAILED');
  const groups = await projectionBudget(result.corpus, result.manifest, workDir, captures);
  const summary = {
    schemaVersion: 1, status: 'prepared', runId: result.runId,
    questionIds: scope.questionIds, captureId: preparationId, groups,
    captured: groups.reduce((sum, group) => sum + group.captured, 0),
    selected: groups.reduce((sum, group) => sum + group.selected, 0),
    analyzed: 0, modelCalls: 0,
  };
  const receipt = { ...summary, fingerprint: fingerprint(workDir, summary) };
  fs.writeFileSync(path.join(workDir, RECEIPT), `${JSON.stringify(receipt, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  return receipt;
}
