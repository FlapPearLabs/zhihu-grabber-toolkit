// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchQuestions } from '../src/official.js';

test('official search uses the documented Count, timestamp and Bearer headers only on the fixed service', async t => {
  const wire = t.mock.method(globalThis, 'fetch', async () => Response.json({ Code: 0, Data: { Items: [] } }));
  await searchQuestions('C++ & AI', 'fixture', { limit: 3 });
  const [url, options] = wire.mock.calls[0].arguments;
  const target = new URL(url);
  assert.equal(target.origin + target.pathname, 'https://developer.zhihu.com/api/v1/content/zhihu_search');
  assert.deepEqual(Object.fromEntries(target.searchParams), { Query: 'C++ & AI', Count: '3' });
  assert.equal(options.headers.Authorization, 'Bearer fixture');
  assert.match(options.headers['X-Request-Timestamp'], /^\d{10}$/);
  assert.equal(options.redirect, 'error');
});

for (const [name, response, reason] of [
  ['auth', () => Response.json({ Code: 20001, Message: 'PRIVATE_ECHO' }), /20001/],
  ['HTTP', () => new Response('PRIVATE_ECHO', { status: 401 }), /401/],
  ['non-JSON', () => new Response('PRIVATE_ECHO'), /JSON/],
  ['malformed identity', () => Response.json({ Code: 'PRIVATE_ECHO' }), /Code/],
  ['missing results', () => Response.json({ Code: 0, Data: {} }), /Items/],
]) {
  test(`official search: ${name} is a failure, never an empty hit or reflected response`, async t => {
    t.mock.method(globalThis, 'fetch', response);
    await assert.rejects(searchQuestions('test', 'fixture'), error => {
      assert.doesNotMatch(error.message, /PRIVATE_ECHO/);
      assert.match(error.message, reason);
      return true;
    });
  });
}
