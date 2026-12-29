// SPDX-License-Identifier: AGPL-3.0-only
/** 开放平台搜索只用于发现问题。question_answers 返回摘要，不作为回答全文。 */
const BASE = 'https://developer.zhihu.com/api/v1';

export async function searchQuestions(keyword, secret, { limit = 10 } = {}) {
  const url = new URL(`${BASE}/content/zhihu_search`);
  url.searchParams.set('Query', keyword);
  url.searchParams.set('Count', String(limit));
  for (let attempt = 0; ; attempt += 1) {
    let res;
    try {
      res = await fetch(url.toString(), {
        headers: {
          Authorization: `Bearer ${secret}`,
          'X-Request-Timestamp': String(Math.floor(Date.now() / 1000)),
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(20_000),
        redirect: 'error',
      });
    } catch (error) {
      if (!(error instanceof Error) || attempt >= 2) throw new Error('官方搜索网络失败');
      await new Promise((r) => setTimeout(r, 1000 * (2 ** attempt)));
      continue;
    }
    if (res.status >= 500 && attempt < 2) {
      await res.body?.cancel();
      await new Promise((r) => setTimeout(r, 1000 * (2 ** attempt)));
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`官方搜索失败: HTTP ${res.status}`);
    }
    let parsed;
    try { parsed = await res.json(); } catch { throw new Error('官方搜索返回非 JSON'); }
    if (parsed?.Code !== 0) {
      const code = Number.isSafeInteger(parsed?.Code) ? parsed.Code : 'unknown';
      throw new Error(`官方搜索返回错误: Code=${code}`);
    }
    if (!Array.isArray(parsed.Data?.Items)) throw new Error('官方搜索结果缺少 Items 数组');
    return parsed.Data.Items;
  }
}

export function extractQuestionId(item) {
  try {
    const url = new URL(String(item.Url || ''));
    if (!['www.zhihu.com', 'zhihu.com'].includes(url.hostname)) return null;
    const m = url.pathname.match(/^\/question\/(\d+)(?:\/|$)/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}
