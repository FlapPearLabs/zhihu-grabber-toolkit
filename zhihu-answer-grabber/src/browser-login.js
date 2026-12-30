// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigError, MissingLogin, loadConfig } from './config.js';
import { buildSignedHeaders } from './http.js';

const ORIGIN = 'https://www.zhihu.com';
const SIGN_IN = `${ORIGIN}/signin`;
const LOGIN_TIMEOUT = 180_000;

export class LoginError extends ConfigError {
  constructor(type, message) {
    super(message);
    this.errorType = type;
  }
}

function profilePath() {
  const root = process.env.ZAG_CONFIG_DIR || path.join(os.homedir(), '.zhigrab');
  return path.resolve(root, '.browser-profile');
}

export function hasProfile() {
  return fs.existsSync(profilePath());
}

function prepareProfile() {
  const dir = profilePath();
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = fs.lstatSync(dir);
    if (st.isDirectory() && !st.isSymbolicLink() &&
        (process.platform === 'win32' || (st.uid === process.getuid() && (st.mode & 0o077) === 0))) {
      return dir;
    }
  } catch (error) {
    if (!(error instanceof Error)) throw error;
  }
  throw new LoginError('profile_unsafe', '登录目录不可用。请检查目录权限，不要使用符号链接。');
}

async function launch(headless) {
  const directory = prepareProfile();
  const channels = process.platform === 'win32' ? ['msedge', 'chrome', undefined] : ['chrome', undefined];
  const { chromium } = await import('playwright-core').catch(() => {
    throw new LoginError('browser_unavailable', '缺少浏览器组件，请在 zhihu-answer-grabber 安装锁定依赖。');
  });
  for (const channel of channels) {
    try {
      return await chromium.launchPersistentContext(directory, {
        headless, channel, chromiumSandbox: true, timeout: 20_000,
      });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (!/not found|doesn't exist|not installed/i.test(error.message)) {
        throw new LoginError('browser_unavailable', '无法启动专用浏览器，请检查桌面环境并关闭其他正在使用该登录目录的进程。');
      }
    }
  }
  throw new LoginError('browser_unavailable', '请安装 Chrome、Windows Edge 或 Playwright Chromium 后重试。');
}

// Only the dedicated profile owns the login. Never export storageState or a
// Cookie header. Like preflight, local presence is not a server-side guarantee.
async function ready(context) {
  const names = new Set((await context.cookies(ORIGIN)).filter(c => c.value).map(c => c.name));
  return names.has('z_c0') && names.has('d_c0');
}

export async function closeProfile(context) {
  try {
    await context.close();
  } catch {
    throw new LoginError('profile_close_failed', '浏览器未能正常关闭，无法确认登录状态已保存。');
  }
}

async function signIn() {
  const context = await launch(false);
  let page;
  try {
    page = context.pages()[0] ?? await context.newPage();
    process.stderr.write('请在打开的知乎官方页面扫码并完成验证，登录成功后窗口会自动关闭（最多 3 分钟）。\n');
    await page.goto(SIGN_IN, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForURL(url => url.origin === ORIGIN && !/^\/(signin|login|account\/unhuman)(\/|$)/.test(url.pathname), {
      waitUntil: 'domcontentloaded', timeout: LOGIN_TIMEOUT,
    });
    if (!await ready(context)) {
      throw new LoginError('login_incomplete', '尚未完成登录，请重新运行 zhigrab login。');
    }
  } catch (error) {
    if (error instanceof LoginError) throw error;
    if (error?.name === 'TimeoutError') throw new LoginError('login_timeout', '登录等待超时，请重新运行 zhigrab login。');
    if (page?.isClosed()) throw new LoginError('login_cancelled', '登录窗口已关闭。');
    throw new LoginError('login_failed', '无法完成知乎登录，请检查网络和浏览器。');
  } finally {
    await closeProfile(context);
  }
}

export async function openProfile({ login = false } = {}) {
  if (login) await signIn();
  if (hasProfile()) {
    const context = await launch(true);
    let usable = false;
    try {
      usable = await ready(context);
      if (usable) return context;
    } catch {
      throw new LoginError('profile_unreadable', '无法检查浏览器登录状态。');
    } finally {
      if (!usable) await closeProfile(context);
    }
  }
  if (login) throw new LoginError('login_not_saved', '重新打开浏览器后登录状态不可用，请检查本机浏览器设置。');
  return null;
}

export function autoLogin() {
  if (process.env.ZAG_AUTO_LOGIN !== undefined) return process.env.ZAG_AUTO_LOGIN === '1';
  return Boolean(process.stdin.isTTY && process.stderr.isTTY && !process.env.CI);
}

// Only the browser sends the authenticated Cookie header. No exported session
// file, global browser profile or account data goes through the CLI.
async function browserGet(context, url, { referer, timeoutMs }) {
  if (new URL(url).origin !== ORIGIN) throw new TypeError('拒绝非知乎请求');
  const device = (await context.cookies(ORIGIN)).find(c => c.name === 'd_c0');
  if (!device?.value) throw new LoginError('login_required', '请运行 zhigrab login。');
  const headers = buildSignedHeaders({ cookies: { d_c0: device.value }, zse93: '101_3_3.0' }, url, { referer });
  delete headers.cookie;
  delete headers['user-agent'];
  const res = await context.request.get(url, { headers, timeout: timeoutMs, maxRedirects: 0 });
  try {
    const status = res.status();
    const body = [204, 205, 304].includes(status) ? null : await res.body();
    return new Response(body, { status, headers: res.headers() });
  } finally {
    await res.dispose();
  }
}

export async function withCaptureSession(run, readConfig = loadConfig, interactive = autoLogin()) {
  let config;
  try {
    config = readConfig();
  } catch (error) {
    if (!(error instanceof MissingLogin)) throw error;
    const saved = await openProfile();
    if (!saved && !interactive) throw error;
    return useBrowser(run, saved, interactive);
  }
  return run(config);
}

async function useBrowser(run, saved, interactive) {
  let context = saved ?? await openProfile({ login: true });
  let mayRenew = interactive && Boolean(saved);
  async function get(url, options) {
    if (!context) throw new LoginError('login_required', '请运行 zhigrab login。');
    const res = await browserGet(context, url, options);
    if (!mayRenew || res.status !== 401 || options.retries === 0) return res;
    mayRenew = false;
    const prior = context;
    context = null;
    await closeProfile(prior);
    context = await openProfile({ login: true });
    return browserGet(context, url, options);
  }
  try {
    return await run({ browserGet: get });
  } finally {
    // Never issue a second CLI result or mask a capture failure on cleanup.
    if (context) {
      try { await closeProfile(context); }
      catch (failure) {
        if (!(failure instanceof LoginError)) throw failure;
        process.stderr.write('警告：未能正常关闭专用浏览器，请在下次抓取前运行 preflight.mjs。\n');
      }
    }
  }
}
