// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs';
import path from 'node:path';
import { verifyOutput } from '../../zhihu-answer-grabber/src/verifier.js';
import { AUTH_CLASS_SESSION, CAPABILITY_CAPTURE, COMPLETENESS_COMPLETE } from './provider-seam.mjs';

export const CAPTURE_FILES = ['answers.json', 'answers.md', '.progress.json'];

export class CorpusInputError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// A junction or symlink anywhere in a caller-supplied directory must not
// redirect a read or put the new work directory inside the original capture.
export function plainDirectory(dir, code, allowMissing = false) {
  const parent = path.dirname(dir);
  if (dir !== parent) plainDirectory(parent, code, allowMissing);
  const st = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!st && allowMissing) return;
  if (!st?.isDirectory() || st.isSymbolicLink()) throw new CorpusInputError(code);
}

export function plainFile(file, code) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st?.isFile() || st.nlink !== 1) throw new CorpusInputError(code);
  return fs.readFileSync(file);
}

export function reserveOutput(raw, out) {
  const code = 'UNSAFE_OUTPUT';
  const rel = path.relative(raw, out);
  if (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`)) throw new CorpusInputError(code);
  try {
    const parent = path.dirname(out);
    plainDirectory(parent, code, true);
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    fs.mkdirSync(out, { mode: 0o700 });
  } catch {
    throw new CorpusInputError(code);
  }
}

export function readCaptures(raw, questionIds) {
  const captures = new Map();
  const code = 'CAPTURE_INVALID';
  try {
    for (const id of questionIds) {
      const dir = path.join(raw, id);
      plainDirectory(dir, code);
      const files = new Map(CAPTURE_FILES.map(name => [name, plainFile(path.join(dir, name), code)]));
      // Verify in place too: copying just the three canonical files would
      // otherwise discard the verifier's .corrupt-* failure signal.
      const verdict = verifyOutput(dir);
      if (!verdict.valid || verdict.jsonQuestionId !== id) throw new CorpusInputError(code);
      captures.set(id, { files, verdict });
    }
  } catch {
    throw new CorpusInputError(code);
  }
  return captures;
}

// T09 verifies the copied bytes and generates a fresh handoff. Never import
// handoff.json, execution state, a prior model response or a network fallback.
export function localCaptureAdapter(captures) {
  const providerId = 'local-verified-capture';
  return {
    providerId, capability: CAPABILITY_CAPTURE, authClass: AUTH_CLASS_SESSION,
    retrieve({ questionId, outDir }) {
      const capture = captures.get(questionId);
      if (!capture) throw new CorpusInputError('CAPTURE_INVALID');
      const dir = path.join(outDir, questionId);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      for (const [name, bytes] of capture.files) {
        fs.writeFileSync(path.join(dir, name), bytes, { flag: 'wx', mode: 0o600 });
      }
      return {
        ok: true, provider_id: providerId, capability: CAPABILITY_CAPTURE,
        auth_class: AUTH_CLASS_SESSION, retrieved_at: new Date().toISOString(),
        items: [{
          identity: { kind: 'group', questionId },
          provenance: { route: 'local:verified-capture', rank: 1, rankOrigin: 'operator_order' },
          facts: { capturedAnswerCount: capture.verdict.capturedAnswerCount },
        }],
        completeness: { status: COMPLETENESS_COMPLETE, evidence: { basis: 'verified_capture_pagination_done' } },
      };
    },
  };
}
