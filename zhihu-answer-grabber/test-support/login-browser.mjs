// SPDX-License-Identifier: AGPL-3.0-only
// A separate browser process is the trust boundary. Only a synthetic signed-in
// flag survives a restart; no real site, browser profile or network is used.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

globalThis.fetch = async url => {
  if (new URL(url).hostname !== 'developer.zhihu.com') throw new Error('unexpected network request');
  return Response.json({ Code: 0, Data: { Items: [{
    Title: '本地样例', ContentType: 'question', Url: 'https://www.zhihu.com/question/123',
  }] } });
};
chromium.launchPersistentContext = async (directory, options) => {
  if (!directory.startsWith(process.cwd() + path.sep)) throw new Error('outside fixture');
  const flag = path.join(directory, 'fixture-ready');
  const scenario = process.env.LOGIN_SCENARIO;
  let signedIn = fs.existsSync(flag);
  const expired = signedIn && scenario === 'expired' && fs.readFileSync(flag, 'utf8') !== 'renewed';
  let closed = false;
  let destination;
  const page = {
    url: () => destination,
    locator() {
      return {
        first() { return this; },
        waitFor: async () => {},
        evaluateAll: async () => [
          { href: 'https://www.zhihu.com/question/123/answer/777?ref=PRIVATE_FIXTURE', title: '同一个问题' },
          { href: 'https://www.zhihu.com/question/123', title: '重复的标题' },
          { href: 'https://external.invalid/question/5', title: '外部来源' },
          { href: 'https://www.zhihu.com/question/9876543210987654321', title: '第二个问题' },
        ],
      };
    },
    async goto(url) {
      if (new URL(url).pathname === '/search' && signedIn) {
        destination = scenario === 'challenge' ? 'https://www.zhihu.com/account/unhuman' : url;
        return { status: () => scenario === 'forbidden' ? 403 : 200 };
      }
      if (options.headless || new URL(url).origin !== 'https://www.zhihu.com' ||
          new URL(url).pathname !== '/signin') throw new Error('invalid login navigation');
      if (scenario === 'cancel') {
        closed = true;
        throw new Error('PRIVATE_FIXTURE');
      }
      if (scenario === 'forbidden') throw new Error('must not prompt on 403');
      if (scenario === 'timeout') {
        const error = new Error('PRIVATE_FIXTURE');
        error.name = 'TimeoutError';
        throw error;
      }
      signedIn = scenario !== 'incomplete';
    },
    async waitForURL(matches) {
      if (!matches(new URL('https://www.zhihu.com/'))) throw new Error('wrong destination');
    },
    isClosed: () => closed,
  };
  return {
    pages: () => [page],
    cookies: async () => signedIn ? [
      { name: 'z_c0', value: 'PRIVATE_FIXTURE' }, { name: 'd_c0', value: 'device' },
    ] : [],
    request: {
      async get(url, { headers, maxRedirects }) {
        if (!signedIn || headers.cookie || maxRedirects !== 0 || new URL(url).origin !== 'https://www.zhihu.com') {
          throw new Error('invalid session request');
        }
        const answers = url.includes('/answers?');
        const qid = new URL(url).pathname.split('/')[4];
        const second = qid === '9876543210987654321';
        const body = answers
          ? { data: [{ id: second ? '44' : '33', content: second ? '<p>企业需要工程师审核代码。</p>' : '<p>自动化可以减少重复劳动。</p>' }], paging: { is_end: true } }
          : { id: qid, title: second ? '工程师的工作' : '离线测试', answer_count: 1 };
        return {
          status: () => expired ? 401 : scenario === 'forbidden' ? 403 : 200, headers: () => ({}),
          body: async () => Buffer.from(JSON.stringify(body)), dispose: async () => {},
        };
      },
    },
    async close() {
      if (signedIn && scenario !== 'volatile' && !options.headless) fs.writeFileSync(flag, expired ? 'renewed' : 'ready');
    },
  };
};
