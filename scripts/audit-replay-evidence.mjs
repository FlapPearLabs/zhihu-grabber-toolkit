// SPDX-License-Identifier: AGPL-3.0-only
// Usage: node scripts/audit-replay-evidence.mjs <workDir>
// Claims and mentions count occurrences across categories; cited and rich counts use distinct answer IDs.
// multiSourceClaims counts claims with multiple distinct answers; reusedAnswers counts answers mentioned more than once.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readState, STAGE_COMPLETE } from '../research-orchestration/lib/state.mjs';
import { validateCompleteReuseClosure } from '../research-orchestration/lib/p1-reuse-closure.mjs';
import { buildSourceIndex } from '../research-orchestration/lib/report.mjs';

const text = x => typeof x === 'string' && x.trim().length > 0;
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const kinds = ['main', 'minority', 'contradictory'];

export function audit(groups, sources) {
  const result = { ok: false, groups: [] };
  if (!Array.isArray(groups) || !groups.length || !(sources instanceof Map)) return result;
  const seen = new Set();
  for (const g of groups) {
    const id = g?.groupId, question = g?.canonicalGroupIdentity?.questionId;
    const row = { main: 0, minority: 0, contradictory: 0, mentions: 0, cited: 0,
      rich: 0, richCited: 0, minorityAlsoContradictory: 0, multiSourceClaims: 0,
      reusedAnswers: 0, invalid: 0 };
    result.groups.push(row);
    if (!text(id) || seen.has(id) || !text(question) || !record(g?.claims)) row.invalid++;
    seen.add(id);
    const counts = new Map(), rich = new Set(), minority = new Set(), contrary = new Set();
    function answer(ref, richRef = false) {
      const obj = record(ref);
      const key = obj ? ref.sourceRef : ref;
      const source = text(key) && sources.get(key);
      if ((obj && (richRef || ('groupId' in ref && ref.groupId !== id))) ||
          !text(id) || !text(question) || !source || source.groupId !== id ||
          source.questionId !== question || !text(source.answerId)) {
        row.invalid++;
        return null;
      }
      return source.answerId;
    }
    const refs = g?.expertEvidenceRichRefs;
    if (!Array.isArray(refs)) row.invalid++;
    else for (const ref of refs) {
      const a = answer(ref, true);
      if (a !== null) rich.add(a);
    }
    for (const kind of kinds) {
      const claims = g?.claims?.[kind];
      if (!Array.isArray(claims)) { row.invalid++; continue; }
      row[kind] = claims.length;
      for (const claim of claims) {
        const list = claim?.sourceRefs;
        if (!Array.isArray(list) || !list.length) { row.invalid++; continue; }
        const answers = new Set();
        for (const ref of list) {
          row.mentions++;
          const a = answer(ref);
          if (a === null) continue;
          answers.add(a);
          counts.set(a, (counts.get(a) ?? 0) + 1);
          if (kind === 'minority') minority.add(a);
          if (kind === 'contradictory') contrary.add(a);
        }
        if (answers.size > 1) row.multiSourceClaims++;
      }
    }
    row.cited = counts.size;
    row.rich = rich.size;
    for (const [a, n] of counts) {
      if (rich.has(a)) row.richCited++;
      if (n > 1) row.reusedAnswers++;
      if (minority.has(a) && contrary.has(a)) row.minorityAlsoContradictory++;
    }
  }
  result.ok = result.groups.every(row => row.invalid === 0);
  return result;
}

function main() {
  const invalid = { ok: false, groups: [] };
  if (process.argv.length !== 3 || !text(process.argv[2])) return invalid;
  try {
    const workDir = resolve(process.argv[2]);
    const state = readState(workDir);
    if (state?.stage !== STAGE_COMPLETE) return invalid;
    const closure = validateCompleteReuseClosure({ workDir, state,
      boundPlanHash: state.p1FinalCoveragePlanHash });
    if (closure?.valid !== true) return invalid;
    const index = buildSourceIndex(workDir, closure.multiGroupState);
    return audit(closure.claims.groupRepresentations, index.sources);
  } catch {
    return invalid;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = main();
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
}
