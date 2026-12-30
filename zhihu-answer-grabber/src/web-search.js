// SPDX-License-Identifier: AGPL-3.0-only
import { autoLogin, closeProfile, hasProfile, LoginError, openProfile } from './browser-login.js';
import { hasSearchSecret, MissingLogin } from './config.js';
import { humanDelay } from './http.js';

const ORIGIN = 'https://www.zhihu.com';
const TITLES = 'main :is(h2, h3, .ContentItem-title) a[href*="/question/"]:visible';

export function chooseSearchSource(source = 'auto') {
  if (source === 'web' || source === 'official') return source;
  if (source !== 'auto') throw new TypeError('--search-source 仅支持 auto、official、web');
  return !hasSearchSecret() && hasProfile() ? 'web' : 'official';
}

function questions(links) {
  const found = new Map();
  for (const link of links) {
    if (!URL.canParse(link.href, ORIGIN)) continue;
    const url = new URL(link.href, ORIGIN);
    if (url.origin !== ORIGIN || url.username || url.password) continue;
    const qid = /^\/question\/([1-9]\d{0,19})(?:\/answer\/\d+)?\/?$/.exec(url.pathname)?.[1];
    const title = link.title?.replace(/\s+/gu, ' ').trim();
    if (!qid || !title || found.has(qid)) continue;
    found.set(qid, { Title: title, Url: `${ORIGIN}/question/${qid}`, ContentType: 'question' });
    if (found.size === 10) break;
  }
  return [...found.values()];
}

// Read only the result titles the logged-in user can see. Do not follow
// links, export session state, or treat the first page as exhaustive.
async function visibleResults(context, keyword) {
  const page = context.pages()[0] ?? await context.newPage();
  const url = new URL('/search', ORIGIN);
  url.searchParams.set('type', 'content');
  url.searchParams.set('q', keyword);
  const response = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  const status = response?.status();
  if (status !== 200 && status !== 401) {
    throw new LoginError('web_search_failed', `知乎网页搜索未成功（HTTP ${status ?? '未知'}），已停止。`);
  }
  const current = new URL(page.url());
  if (current.origin === ORIGIN && (status === 401 || /^\/(signin|login)(\/|$)/.test(current.pathname))) {
    throw new LoginError('login_required', '请在本机运行 zhigrab login 后重新搜索。');
  }
  const onResults = u => u.origin === ORIGIN && u.pathname === '/search' && u.searchParams.get('q') === keyword;
  if (!onResults(current)) throw new LoginError('web_search_failed', '未进入知乎搜索结果页，请在浏览器中检查登录状态。');
  const titles = page.locator(TITLES);
  await page.locator(`${TITLES}, main .EmptyState:visible`).first().waitFor({ timeout: 15_000 });
  const links = await titles.evaluateAll(nodes => nodes.map(a => ({ href: a.href, title: a.innerText })));
  if (!onResults(new URL(page.url())) || (!links.length && !await page.locator('main .EmptyState:visible').count())) {
    throw new LoginError('web_search_failed', '未能确认搜索结果，不能判定为无匹配问题。');
  }
  const items = questions(links);
  if (links.length && !items.length) throw new LoginError('web_search_failed', '未能识别有效的知乎问题链接。');
  return items;
}

export async function searchWeb(keyword) {
  const interactive = autoLogin();
  // Pace requests before launching the profile. A restored startup tab can
  // be replaced while idle; navigate as soon as the browser is ready.
  if (hasProfile()) await humanDelay();
  for (const login of [false, true]) {
    if (login && !interactive) break;
    const context = await openProfile({ login });
    if (!context) continue;
    try {
      return await visibleResults(context, keyword);
    } catch (error) {
      if (error instanceof LoginError) {
        if (error.errorType === 'login_required' && !login && interactive) continue;
        throw error;
      }
      throw new LoginError('web_search_failed', '未能读取知乎搜索结果，请检查网络或在知乎页面完成验证。');
    } finally {
      await closeProfile(context);
    }
  }
  throw new MissingLogin('网页搜索需要本人登录，请运行 zhigrab login 后用 preflight.mjs --json 检查。');
}
