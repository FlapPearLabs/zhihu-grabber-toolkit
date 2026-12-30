// SPDX-License-Identifier: AGPL-3.0-only
// Private, append-only replay prefix. A checkpoint is input to the same
// validators as a fresh reply, never an authority for sources or coverage.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { sha256 } from '../lib/state.mjs';
import { assertArtifactSafe } from '../lib/rrf.mjs';
import { MAP_CLAIMS_SYSTEM_PROMPT, MERGE_CLAIMS_SYSTEM_PROMPT } from '../lib/research-prompts.mjs';

const DIRECTORY = '.chunked-checkpoints';
const digest = value => sha256(JSON.stringify(value));
const filename = index => `${String(index).padStart(8, '0')}.json`;

function baselineIdentity(baseline) {
  const captures = [...baseline.captures].map(([question, files]) => [question,
    [...files].map(([name, bytes]) => [name, createHash('sha256').update(bytes).digest('hex')])]);
  return digest([baseline.baselineRunId, baseline.planHash, baseline.corpusSourceSet, captures]);
}

function loadPrefix(from) {
  const dir = path.join(path.resolve(from), DIRECTORY);
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('No chunked checkpoints in --resume-from; nothing was sent to the model');
  }
  const names = fs.readdirSync(dir).filter(name => !name.endsWith('.tmp')).sort();
  if (!names.length) throw new Error('No committed chunked checkpoints to resume');
  return names.map((name, i) => {
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file);
    if (name !== filename(i + 1) || !stat.isFile() || stat.nlink !== 1) {
      throw new Error('Invalid chunked checkpoint file or gap in saved sequence');
    }
    let record;
    try {
      record = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      throw new Error('Unreadable chunked checkpoint');
    }
    if (!record?.output || !assertArtifactSafe(record.output).ok ||
        record.checksum !== digest([record.binding, record.output])) {
      throw new Error('Corrupt chunked checkpoint');
    }
    return record;
  });
}

function publish(dir, index, record) {
  const final = path.join(dir, filename(index));
  const temp = `${final}.tmp`;
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(record), 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, final);
}

const splitRecord = record => record?.output === 'split-batch';

export function createChunkedCheckpoints({ baseline, out, resumeFrom, splitTruncated }) {
  const prior = resumeFrom === null ? [] : loadPrefix(resumeFrom);
  // A parent's split marker and its child's truncation can both be the
  // latest event. Bind an unpaid split to the exact input, not the position.
  let pendingBinding = null;
  let legacyTruncation = false;
  if (splitTruncated && prior.length) {
    const receipt = path.join(resumeFrom, 'replay-info.json');
    if (fs.existsSync(receipt)) {
      const info = JSON.parse(fs.readFileSync(receipt, 'utf8'));
      if (Object.hasOwn(info, 'pendingSplitBinding')) {
        pendingBinding = info.pendingSplitBinding;
      } else {
        const last = info.usage?.at(-1);
        legacyTruncation = last?.label === 'analyze_batch' && last.failure === 'truncated' &&
          !(splitRecord(prior.at(-1)) && info.requestBudget?.exhausted);
      }
    }
  }
  const dir = path.join(out, DIRECTORY);
  const stats = { available: prior.filter(r => !splitRecord(r)).length, reused: 0, saved: 0 };
  const baselineKey = baselineIdentity(baseline);
  let truncated = null;
  return {
    stats,
    get pendingSplitBinding() { return truncated; },
    open(identity) {
      let chain = digest([1, baselineKey, identity, MAP_CLAIMS_SYSTEM_PROMPT, MERGE_CLAIMS_SYSTEM_PROMPT]);
      let position = 0;
      fs.mkdirSync(dir, { mode: 0o700 });
      return {
        // T13 visits windows serially. Revalidation and publication finish
        // before the next window, including for previously saved work.
        window(stage, groupId, input) {
          const index = position + 1;
          const binding = digest([chain, index, stage, groupId, input]);
          const old = prior[index - 1];
          if (old && old.binding !== binding) {
            throw new Error('Chunked checkpoint input, model or configuration mismatch');
          }
          if (splitRecord(old) && stage !== 'analyze_batch') throw new Error('Invalid merge split marker');
          return {
            previous: old?.output,
            split: splitRecord(old) || ((legacyTruncation || binding === pendingBinding) &&
              position === prior.length && stage === 'analyze_batch'),
            splitOnLength: splitTruncated && !old,
            markTruncated() { truncated = binding; },
            commit(output) {
              if (!assertArtifactSafe(output).ok) throw new Error('Unsafe chunked checkpoint output');
              const checksum = digest([binding, output]);
              publish(dir, index, { binding, output, checksum });
              chain = checksum;
              position++;
              if (output === 'split-batch') {
                truncated = null;
                stats.splits = (stats.splits ?? 0) + 1;
                return;
              }
              stats.saved++;
              if (old) stats.reused++;
            },
          };
        },
        finish() {
          if (position < prior.length) throw new Error('Unconsumed chunked checkpoint records');
        },
      };
    },
  };
}
