// SPDX-License-Identifier: AGPL-3.0-only
import { LoginError } from './browser-login.js';

export function chooseSearchSource(source = 'auto') {
  if (source === 'auto' || source === 'official') return 'official';
  throw new TypeError('--search-source 仅支持 auto、official');
}

// Fail closed for legacy callers without opening a browser.
export async function searchWeb() {
  throw new LoginError('invalid_input', '不支持网页搜索，请使用知乎开放平台搜索 Key。');
}
