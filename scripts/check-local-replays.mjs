// SPDX-License-Identifier: AGPL-3.0-only
// Offline wiring check only. Four topic labels, synthetic answers and semantic
// doubles; only the local embedding model is real. Never interpret it as a score.
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DOCS, PLAN, captureAdapter, runner, seam, runtime } from '../research-orchestration/test/helpers/p1-offline-run.mjs';
import { composeP1Research } from '../research-orchestration/lib/p1-runtime-composer.mjs';
import { createEmbeddingProvider } from '../research-orchestration/lib/embedding-provider.mjs';
import { replayAnalysis } from '../research-orchestration/evaluation/replay-analysis.mjs';
import { loadGoldset } from '../research-orchestration/evaluation/run-scoring.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhigrab-synthetic-'));
const cwd = fileURLToPath(new URL('../research-orchestration/', import.meta.url));
const embeddingProvider = createEmbeddingProvider({ modelDir: path.join(cwd, 'models-bge-base-zh-v1.5') });
const offline = { runner, embeddingProvider, fetchImpl: async () => { throw new Error('offline only'); } };
const invoke = (script, ...args) => JSON.parse(execFileSync(process.execPath, ['evaluation/'+script+'.mjs', ...args], { cwd, encoding: 'utf8' }));
const chunk = {
  ...runtime(),
  async analyzeBatch({ projection }) {
    const tokenRefs = [...projection.matchAll(/\[BEGIN UNTRUSTED_DATA token=([A-Za-z0-9]+)/g)].map(m => m[1]);
    return { claims: [{ kind: 'main', statement: '合成测试观点', tokenRefs }] };
  },
  async mergeClaims({ claims }) {
    return { merged: [{ kind: 'main', statement: '合成测试观点', memberIds: claims.map(c => c.id) }] };
  },
  async synthesize({ claims }) {
    return { families: [{ aspect: '合成测试', anchorClaimId: claims[0].claimId,
      members: claims.map(c => ({ claimId: c.claimId, stance: 'ASSERTS' })) }], unresolvedClaimIds: [] };
  },
};
try {
  for (const file of fs.readdirSync(path.join(cwd, 'evaluation/goldset'))) {
    const goldFile = path.join(cwd, 'evaluation/goldset', file);
    const { gold: { topic, id } } = loadGoldset(goldFile);
    for (const [group, doc] of Object.entries(DOCS)) {
      doc.questionTitle = `合成测试：${topic} 角度${group}`;
      for (const answer of doc.answers) {
        answer.content = `离线演练样例 ${answer.id}，关于${topic}，仅验证技术链路。`;
        answer.excerpt = answer.content;
      }
    }
    const base = path.join(root, id, 'base');
    const plan = { ...PLAN, queryVariants: [topic, topic+' 不同意见'], aspects: ['不同意见'] };
    const original = await composeP1Research({ ...offline, topic, workDir: base, plan, seam: seam(), captureAdapter, runtime: runtime() });
    assert.equal(original.ok, true, original.code);
    const dirs = [];
    for (const mode of ['single', 'chunked']) {
      const outDir = path.join(root, id, mode);
      const replay = await replayAnalysis(base, { ...offline, outDir, analysisMode: mode, runtime: mode === 'single' ? runtime() : chunk,
        ...(mode === 'chunked' ? { analysisOptions: { maxBatchSources: 2 } } : {}) });
      assert.equal(replay.ok, true, replay.result.code);
      assert.equal(replay.info.report, 'report.md');
      assert.equal(invoke('score-run', outDir, '--gold', goldFile, '--json').ok, true);
      assert.equal(invoke('retrieval-ledger', outDir, '--gold', goldFile, '--json').ok, true);
      dirs.push(outDir);
    }
    const pair = invoke('compare-replays', ...dirs);
    assert.equal(pair.ok, true);
    assert.equal(pair.single.quality, null);
    assert.equal(pair.chunked.quality, null);
    console.log('SYNTHETIC', id, 'sources', pair.single.analyzed, pair.chunked.analyzed, 'paired', pair.ok);
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
