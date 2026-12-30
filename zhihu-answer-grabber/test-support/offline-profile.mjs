// SPDX-License-Identifier: AGPL-3.0-only
// Opt-in integration fixture: an isolated Chromium process visits only local
// route responses. The session is stored by Chromium, not a mock or a CLI file.
import { chromium } from 'playwright-core';
import path from 'node:path';
import os from 'node:os';

const launch = chromium.launchPersistentContext.bind(chromium);
chromium.launchPersistentContext = async (directory, options) => {
  if (!directory.startsWith(path.join(os.tmpdir(), 'zhigrab-qa-'))) throw new Error('not a test profile');
  const context = await launch(directory, { ...options, headless: true, serviceWorkers: 'block', offline: true });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://www.zhihu.com') return route.abort();
    if (url.pathname === '/search') {
      const query = url.searchParams.get('q');
      if (query === '拒绝') return route.fulfill({ status: 403, body: 'offline' });
      if (query === '无结果') return route.fulfill({ contentType: 'text/html', body: '<main><p class="EmptyState">empty</p></main>' });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<main>
        <h2><a href="/question/123/answer/1001">问题<strong>一</strong></a></h2>
        <h2><a href="/question/123">重复</a></h2>
        <h3><a href="/question/456">问题二</a></h3>
        <h2 style="display:none"><a href="/question/777">隐藏</a></h2>
        <h2><a href="https://example.invalid/question/678">外站</a></h2>
      </main>` });
    }
    if (url.pathname === '/signin') {
      return route.fulfill({
        contentType: 'text/html',
        body: `<script>
          document.cookie='d_c0=fixture; Secure; Path=/; Max-Age=300';
          document.cookie='z_c0=fixture; Secure; Path=/; Max-Age=300';
          location.replace('/');
        </script>`,
      });
    }
    return route.fulfill({ contentType: 'text/html', body: '<p>Signed in offline</p>' });
  });
  return context;
};
