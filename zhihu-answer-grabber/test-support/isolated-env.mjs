// SPDX-License-Identifier: AGPL-3.0-only
import { after } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Missing-credential tests must stay offline even after a real `zhigrab login`.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhigrab-no-login-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

export function isolatedEnv(overrides) {
  return {
    ...process.env,
    ZAG_CONFIG_DIR: dir, ZAG_AUTO_LOGIN: '0',
    ZHIHU_COOKIE: '', ZHIHU_SECRET: '',
    ZHIHU_CLI_CONFIG: path.join(dir, 'absent.json'),
    ...overrides,
  };
}
