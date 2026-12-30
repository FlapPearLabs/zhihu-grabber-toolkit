#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import { checkPrepared, prepareCorpus } from '../lib/prepared-corpus.mjs';
import { CorpusInputError } from '../lib/local-captures.mjs';

const HELP = `本地语料准备（不搜索、不抓取、不调用生成模型）
  node research-orchestration/bin/prepare-corpus.mjs <主题> --raw <抓取根目录> --questions <ID,ID> --out <新目录> [--json]
  node research-orchestration/bin/prepare-corpus.mjs --check <准备目录> [--expect <指纹>] [--json]

每个问题目录应含 answers.json、answers.md、.progress.json。需要本地向量模型。
输出为含原始回答的私有重放基线，不是研究报告。后续重放前应检查指纹。`;

function parse(argv) {
  const options = {};
  const args = argv.filter(a => a !== '--json');
  const topic = args[0]?.startsWith('--') ? undefined : args.shift();
  const keys = topic ? ['--raw', '--questions', '--out'] : ['--check', '--expect'];
  while (args.length) {
    const key = args.shift();
    const value = args.shift();
    if (!keys.includes(key) || options[key] || !value?.trim() || value.startsWith('--')) {
      throw new CorpusInputError('USAGE');
    }
    options[key] = value;
  }
  if (!topic && options['--check']) return { check: options['--check'], expected: options['--expect'] };
  if (!topic || keys.some(k => !options[k])) throw new CorpusInputError('USAGE');
  return { topic, raw: options['--raw'], questionList: options['--questions'], out: options['--out'] };
}

const args = process.argv.slice(2);
const json = args.includes('--json');
if (args.includes('--help')) {
  console.log(HELP);
} else {
  try {
    const opts = parse(args);
    const data = opts.check ? checkPrepared(opts.check, opts.expected) : await prepareCorpus(opts);
    if (json) console.log(JSON.stringify({ ok: true, ...data }));
    else {
      console.log(opts.check ? '输入检查通过' : `已准备 ${data.selected}/${data.captured} 条，尚未分析。`);
      console.log(`指纹：${data.fingerprint}`);
    }
  } catch (error) {
    const code = error instanceof CorpusInputError ? error.code : 'PREPARATION_FAILED';
    if (json) console.log(JSON.stringify({ ok: false, error: { code } }));
    else console.error(`${code}\n${HELP}`);
    process.exitCode = code === 'USAGE' || code === 'INVALID_SCOPE' ? 2 : 1;
  }
}
