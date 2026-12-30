---
name: zhihu-answer-grabber
description: 用户要求登录知乎抓取工具、搜索知乎问题、按链接或 ID 抓取单题或批量回答，或其他工作流需要知乎原始回答语料时使用。不用于仅讨论知乎、总结已粘贴正文或点赞、评论、关注等写操作。
metadata:
  agent_created: true
---

# zhihu-answer-grabber

## 任务

安全地搜索、抓取和验证知乎问题回答，交付经过验证的原始产物（`answers.json` + `answers.md`）。

## 触发边界

本 Skill 允许隐式调用（`agents/openai.yaml` 的 `allow_implicit_invocation: true`）：
用户自然语言一句话明确要求抓取一个知乎问题时，Agent 应自动选择本 Skill。**允许自动选择 ≠ 允许绕过 preflight 凭据门**——凭据不可用时仍必须停止并提示用户在本机修复。

**应当触发：**

- 用户明确提供知乎问题 URL 或纯数字问题 ID，并要求抓取、下载或获取回答。
- 用户明确要求批量抓取多个知乎问题。
- 用户明确要求通过知乎搜索定位问题，或本人扫码登录抓取工具。
- 另一工作流明确需要生成知乎原始语料。

**不应触发：**

- 用户只是讨论知乎平台。
- 用户说"知乎上有人认为……"（仅引用观点，无抓取意图）。
- 用户已提供正文，只要求总结正文。
- 用户询问一般知识。
- 用户只提到"知乎"但没有搜索或抓取意图。
- 用户要求点赞、评论、关注、代填身份验证或绕过验证码。

## 前置条件：凭据安全（硬性规则）

1. **绝不要求用户把完整 Cookie、Secret、Token 或登录凭证粘贴到聊天中。**
2. **绝不把凭据写入**：对话、日志、Markdown、JSON 产物、长期记忆、临时任务报告、Git。
3. Agent 只能通过 `<SKILL_ROOT>/scripts/preflight.mjs` 检查凭据是否已本地配置，**不得输出凭据内容**（值、长度、前缀、哈希均禁止）。
4. 缺少网页登录时暂停抓取；用户授权在本机扫码后，运行 `node "<SKILL_ROOT>/scripts/zhigrab.mjs" login --json`，等待用户本人在知乎页面完成验证，再复查 preflight。取消或失败后停止，绝不代填、不读取个人浏览器配置。
5. 不得替用户打开、展示或复制凭据文件内容。
6. 默认不修改代理环境变量；不写死任何端口、出口 IP 或网络环境判断。
7. 遇到 401/403 时，只输出经过验证的诊断候选，不得武断归因（见 `references/security.md`）。

## 主工作流

```
解析输入 → preflight --json → search --json（如需要）→ 确定 exact questionId
→ grab --json → verify-output → make-handoff（如需要）→ stats
→ 决定直接读取或路由 corpus-anthology → 交付结果
```

**机器契约总则（Agent 必须遵守）：**

- Agent **优先使用 `--json`** 调用 CLI，**不解析人类 stdout**（`✓` / 进度日志 / 中文错误文本一律不解析）。
- Agent **不调用 `search --grab`**。搜索后抓取统一走：`search --json` → 从 `candidates[]` 确定 exact `questionId` → `grab <questionId> --json`。即使用户说"搜索后抓第一条"，也取 `candidates[0].questionId` 后走统一 `grab(questionId)` 入口。
- Agent **不手工伪造 `verified: true`**，**不手工构造事实字段 handoff**。`verified` 只能由 `verify-output.mjs` 授予；handoff 只能由 `make-handoff.mjs` 生成。

### 1. 解析输入

| 用户意图 | Agent 执行 |
|---|---|
| “登录知乎抓取工具” | `login --json`，本人完成扫码；成功后重新运行预检 |
| "抓取 https://www.zhihu.com/question/123 的回答" | `grab 123 --json` |
| "抓这个问题 ID 123456 的所有回答" | `grab 123456 --json` |
| "批量抓这些问题"（多个链接/文件） | 逐行写入临时文件后 `batch <file> --json` |
| "搜一下知乎上 xxx，列出候选" | `search <关键词> --json` → 列 `candidates[]` 让用户选择 |
| "搜索后抓第一条" | `search --json` → 取 `candidates[0].questionId` → `grab <id> --json` |
| "看看抓了哪些" | `status --json` |

**脚本定位（不依赖 cwd）：** `<SKILL_ROOT>` = 本 Skill 所在目录（含 `SKILL.md` 的目录，Agent 加载 Skill 时已知其位置）。**所有脚本一律用 `"<SKILL_ROOT>/scripts/<脚本>.mjs"` 的绝对路径调用**，不得假设当前工作目录恰好是 Skill 目录。`cwd` 仍用于：默认 `out/` 输出位置、本地凭据目录（或 `ZAG_CONFIG_DIR`）、用户项目工作目录——与脚本位置互不相关。wrapper（`zhigrab.mjs`）会用 `import.meta.url` 自动定位自己的 `src/cli.js`（可用 `ZAG_DIR` 覆盖），但 Agent 必须先能调到 wrapper 本身，因此统一用绝对路径：

```bash
node "<SKILL_ROOT>/scripts/zhigrab.mjs" <命令> [参数] --json
```

### 2. 安全预检（每次抓取前必须执行）

```bash
node "<SKILL_ROOT>/scripts/preflight.mjs" --json
```

输出形如：

```json
{
  "schemaVersion": 1,
  "cookie": { "configured": true, "usable": true, "source": "local_file", "error": "none" },
  "secret": { "configured": false, "usable": false, "error": "missing" }
}
```

- 需要网页登录但 `cookie.configured: false` → 暂停，按上方登录流程恢复。`source: browser` 表示专用浏览器本地状态，不代表开放平台授权或服务器已接受请求。
- `cookie.configured: true` 但 `cookie.usable: false` → 凭据存在但无法被 loader 使用（如 symlink、权限过宽、缺 `z_c0`/`d_c0`），停止抓取，按 `cookie.error` 类型修复。
- 其余情况 → 继续。
- 该脚本只输出布尔值与错误类型，绝不输出凭据内容（值/长度/前缀/哈希均禁止）。

**凭据需求矩阵（决定需要检查哪个字段）：**

| 操作 | Cookie | Secret |
| --- | ---: | ---: |
| `grab <链接/ID>` | 必须 | 不需要 |
| `batch` | 必须 | 不需要 |
| `search --search-source official` | 不需要 | 必须 |
| `search --search-source web` | 必须是专用浏览器登录 | 不需要 |

- 默认 `auto`：已配置 Secret 时走官方搜索；未配置且有专用浏览器时走网页。需要特定来源时显式传 `--search-source`。按返回的 `source` 报告来源。
- 网页只取可见问题候选，回答数未知不等于零。403、限流或额外验证时停止，不改用其他来源重试。
- 若需要的字段 `usable: false`，按 `error` 类型修复后重试，**不得绕过预检继续**。

### 3. 执行抓取（机器契约）

```bash
node "<SKILL_ROOT>/scripts/zhigrab.mjs" grab <问题链接或ID> --json
node "<SKILL_ROOT>/scripts/zhigrab.mjs" batch <file.txt> --json
node "<SKILL_ROOT>/scripts/zhigrab.mjs" search <关键词> --json
node "<SKILL_ROOT>/scripts/zhigrab.mjs" status --json
```

**`grab --json` 输出语义：**

```json
{
  "schemaVersion": 1,
  "ok": true,
  "command": "grab",
  "stage": "captured",
  "questionId": "123",
  "questionTitle": "……",
  "capturedAnswerCount": 247,
  "artifacts": { "json": "out/123/answers.json", "markdown": "out/123/answers.md", "progress": "out/123/.progress.json" },
  "verified": false,
  "warnings": []
}
```

- `stage: "captured"` = 抓取阶段结束、产物已写入，**不代表验收通过**。
- `verified: false` 是 grab 的合法输出；**grab 从不自行把 verified 置为 true**。只有 `verify-output.mjs` 能授予。
- 错误时输出结构化 JSON：`{ "ok": false, "error": { "type": "configuration_error|invalid_input|network_error|http_error|question_metadata_identity_conflict|unknown_error", "message": "..." } }`。

**搜索工作流（禁止默认自动抓第一条）：**

1. 执行 `search <关键词> --json`，解析 `candidates[]`（已标准化：提取问题 ID、去重、过滤非知乎 URL、清除终端控制字符）。
2. **列出候选标题与问题 ID，让用户选择**；不得仅因排序第一就认为它是目标问题。
3. 用户确定后，**用 exact questionId 调 `grab <id> --json`**；Agent 不调用 `search --grab`（该标志仅保留给人类终端用户）。

### 4. 检查退出码与 JSON

- JSON 模式 stdout 是**单一合法 JSON 文档**（可直接 `JSON.parse`），不混入人类日志。
- `ok: true` 只表示命令执行成功（如抓取完成写入产物）；是否通过完整验收看 `verified` / `verify-output` 结果。
- 退出码 `0` = 命令成功；非 `0` = 失败，**不得向用户声称抓取完成**。

### 5. 验证产物（每次抓取后必须执行）

```bash
node "<SKILL_ROOT>/scripts/verify-output.mjs" out/<问题ID>
```

输出结构化 JSON（`valid: true|false`），校验项见 `references/verification.md`。**只有 `valid === true` 才能报告"抓取完成"**。`valid: false` 时按 warnings 逐条修复后重跑，不得绕过。

### 6. 生成 handoff（如需要路由 corpus-anthology）

```bash
node "<SKILL_ROOT>/scripts/make-handoff.mjs" out/<问题ID> --task digest
```

- **只接受 `verify-output` 返回 `valid: true` 的产物**；未通过验证时拒绝生成并列出原因。
- `verified: true` 与 `answerCount` / `questionId` 均由代码从已验证产物构建，**不手工填写**。
- 输出 `out/<问题ID>/handoff.json`（相对路径），直接交给 corpus-anthology（`verify.mjs --handoff` 校验）。

### 7. 统计规模

```bash
node "<CORPUS_ROOT>/scripts/stats.mjs" out/<问题ID>/answers.md
```

`<CORPUS_ROOT>` = corpus-anthology Skill 所在目录（Agent 加载该 Skill 时已知其位置），同样用绝对路径调用，不依赖 cwd。

评估文件大小，决定第 8 步的读取策略。

### 8. 决定直接读取或路由 corpus-anthology

- **可安全直接读取**：文件不大，能在不明显占用当前上下文的情况下读取（估算正文不超过当前上下文预算约 20%）。
- **无法获得上下文预算时**：使用保守阈值（如总字符 ≤ 40KB / ≈400 行）作为回退，并明确说明这只是启发式规则。
- **超过阈值**：必须调用 `corpus-anthology`（handoff 见 `references/handoff-schema.md`），**不得**为生成 Top 3–5 总结而直接读取数十 MB 的 `answers.md`。

### 9. 交付结果

- 用 `present_files` 呈现 `answers.md` 和 `answers.json`。
- 输出结构化总结：问题标题、已验证回答总数（来自 `verify-output` 的 `answers` 字段）、验证结果（`valid`）、规模、按赞数排序的 Top 3–5 高赞样本要点（来自轻量读取或 corpus-anthology 的 popular-sample 产物）。
- 若抓取数与问题页显示总数不一致，按 `references/verification.md` 的数量不一致处理规则输出（不得使用"其余一定是被折叠"类无证据解释）。

## 参考

- `references/usage.md` — 命令参数、输出字段、错误处理
- `references/security.md` — 凭据安全与 401/403 诊断
- `references/verification.md` — 产物验证与数量不一致处理
- `references/handoff-schema.md` — 与 corpus-anthology 的衔接契约

## 边界

- 只做读取操作（抓取/搜索/查进度），不做点赞、评论、关注等写操作。
- 不绕过验证码/人机验证；默认 1.5–4s 限速，不改造为高频抓取。
- 本 Skill 不负责大型语料摘要（由 corpus-anthology 承担），只交付经过验证的原始产物。
