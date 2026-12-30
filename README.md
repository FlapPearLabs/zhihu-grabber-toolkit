# ZhiHu CLI PRO

<p align="center">
  <img src="docs/assets/zhihu-cli-pro-cover.jpg" alt="ZhiHu CLI PRO — 知乎跨问题深度研究" width="640" />
</p>

简体中文 | [English](./README_EN.md)

面向知乎内容研究的 **CLI + Agent 工具链**：从问题搜索、可靠抓取、确定性验证、大语料处理，进一步扩展到 **跨问题深度研究（Cross-Question Deep Research）**。

它不只是“把知乎回答抓下来再交给模型总结”，而是把一个复杂主题拆成多个相关问题，分别检索、抓取、筛选和分析，在保留问题 / Source Group 边界、来源身份、覆盖范围和证据链的前提下，再进行跨问题综合。

```text
一个复杂主题
→ 多个相关问题 / Source Groups
→ 多路检索与抓取
→ 验证 + 筛选 + 去重
→ 分组分析
→ 跨问题综合
→ 可追溯研究结果
```

当前仓库也是 **ZhiHu CLI PRO 参赛版本**的完整工程底座；线上展示负责把研究过程做得直观，真正的抓取、验证、Research Coverage Engine、跨问题分析、安全边界和验收证据都在这个仓库里。

## 发给你的 Agent：一句话配置

把下面这句话直接发给任何**能执行本地命令的 Coding Agent**：

> 阅读仓库说明，安装依赖，运行 preflight。需要网页登录时运行 `zhigrab login`，等我本人完成扫码，不读取或显示凭据。跨问题用 `research-p1.mjs`，单问题用 `research.mjs`。

配置好以后，你可以直接对 Agent 说：

```text
研究一下“AI 编程工具会不会取代程序员”，不要只看一个知乎问题，做跨问题深度研究，并告诉我共识、分歧、成立条件和证据来源。
```

---

## 为什么做这个项目

知乎的一个真实优势，也是普通“搜索一个问题然后总结”最容易丢掉的东西，是：**同一个现实问题往往被拆散在很多不同的问题、回答和讨论语境里。**

例如“AI 编程会不会取代程序员”并不只对应一个 Question。真正值得研究的内容会散落在：

- AI 编程工具当前到底能完成多少真实开发工作；
- 哪些程序员岗位正在发生变化；
- 企业为什么仍然需要工程师；
- 什么任务最容易被自动化；
- 复杂系统、责任边界、团队协作又带来了什么限制。

因此项目从最初的知乎抓取器，逐步演化成了一套研究工具链：

```text
可靠获取内容
→ 证明抓到了什么
→ 让大语料可处理
→ 记录来源与覆盖
→ 多问题 / 多来源组检索
→ 构造 selected research corpus
→ 分组分析
→ 只有满足完整性条件后才允许综合
```

这也是 P1 Cross-Question Deep Research 的核心：**研究对象不是一个“搜索结果页”，而是一份可验证、可追溯、带边界的研究语料集。**

---

## 核心能力

仓库目前由三个主要模块组成：

| 模块 | 作用 |
|---|---|
| [`zhihu-answer-grabber`](./zhihu-answer-grabber) | 搜索、单题 / 批量抓取、分页、断点续传、rich content、JSON / Markdown 输出、确定性验证 |
| [`corpus-anthology`](./corpus-anthology) | chunk / map、full digest、hierarchical digest、coverage / evidence verification、top-percent sampled analysis、archive |
| [`research-orchestration`](./research-orchestration) | 单问题 Research Orchestration + P1 跨问题深度研究：planning、multi-provider retrieval、source-group selection、RCE、分组分析、受控综合、coverage reconciliation |

### 1. 可靠抓取与验证

- 搜索知乎问题，并尽量补充回答数；
- 单题抓取当前可访问回答；
- 多问题批量抓取；
- 分页与断点续传；
- 问题标题、描述、topics 等 metadata；
- 图片、外链、引用 / 脚注、代码块等 rich content；
- 可选热门评论 enrichment；
- `answers.json` + `answers.md`；
- `captured != verified`：脚本跑完不等于验收通过；
- `verify-output` 是确定性验收门。

### 2. 大语料处理

不会把数百条回答一次性塞进模型。

```text
Canonical Corpus
→ Chunk
→ Map
→ Coverage / Evidence Verification
→ Reduce / Hierarchical Reduce
→ Final Result
```

支持：

- **Full digest**：分析全部 selected canonical sources；
- **Hierarchical full digest**：map 结果过大时继续分层聚合；
- **Top-percent sampled analysis**：仅在用户明确要求“看高赞 / 前 X% / 快速看看”时启用，并披露真实覆盖比例；
- canonical source identity / coverage / evidence lineage 由 controller 管理，而不是让模型自行声明。

### 3. Cross-Question Deep Research

P1 的生产入口：

```bash
node research-orchestration/bin/research-p1.mjs "AI 编程工具会取代程序员吗"
```

它的实际 stage order 是：

```text
PLAN
→ MULTI-PROVIDER RETRIEVAL
→ SOURCE-GROUP SELECTION
→ MULTI-GROUP EXECUTION
→ DENSE GEOMETRY + RCE
→ PER-GROUP ANALYSIS
→ PRE-SYNTHESIS GUARD
→ CROSS-SOURCE SYNTHESIS
→ FINAL COVERAGE RECONCILIATION
→ RESULT
```

关键不是“多抓几个问题”，而是：

- 保留 Question / Source Group 身份；
- 避免单一大问题吞掉整个研究；
- 把相关度、去重、语义关联和 coverage 放在同一个 research corpus contract 中；
- 先分别分析每个问题，再做跨问题综合；
- 综合前机械检查 selected / mapped / analyzed source set identity；
- 任何关键条件无法证明时 fail closed，而不是静默缩小语料或伪造成功。

---

## 研究证据：P1 已完成一次 canonical 端到端验收

仓库保留了可复核、已脱敏的 canonical acceptance evidence：

- [`P1_T16_CANONICAL_ACCEPTANCE_EVIDENCE.md`](./docs/planning/P1_T16_CANONICAL_ACCEPTANCE_EVIDENCE.md)
- [`P1_T16_CANONICAL_ACCEPTANCE_EVIDENCE.json`](./docs/planning/P1_T16_CANONICAL_ACCEPTANCE_EVIDENCE.json)

固定研究主题：

```text
AI 编程工具会取代程序员吗
```

核心结果：

| 验收项 | Canonical run 结果 |
|---|---:|
| Source Groups | **4** |
| 实际调用 Retrieval Providers | **2** |
| Selected verified sources | **396** |
| Mapped sources | **396** |
| Analyzed sources | **396** |
| Analysis Coverage | **100% of selected corpus** |
| Groups Verified | **4 / 4** |
| Missing / duplicate / stale / invalid evidence refs | **0 / 0 / 0 / 0** |
| Largest group share | **0.429** |
| Acceptance rows | **17 / 17 PASS** |

最重要的一条不是“396 很多”，而是：

```text
Selected Verified Source Set
=
Mapped + Analyzed Source Set
=
396 sources
```

只有集合身份机械一致，pre-synthesis guard 才允许跨问题综合。

> **100% Analysis Coverage ≠ 100% Retrieval Coverage。** 当前验收只能证明 selected corpus 中的 396 条来源全部完成映射和分析；它不能、也不会声称“已经搜遍整个知乎”。Canonical run 的 retrieval completeness 仍按真实边界披露，而不是用分析覆盖率替代检索完整度。

这部分是项目刻意保留的研究证据，不是 README 里的营销数字。

---

## 快速开始

> 这个项目明确支持：把仓库发给一个能执行本地命令的 Agent，让 Agent 自己完成环境准备与认证检查。下面以 Agent 执行为首选路径；你作为用户只在“需要本人登录”的步骤介入。

### 1. 安装与网页登录

需要 Node.js 22+、Git，以及可用的 Chrome、Windows Edge 或 Playwright Chromium。以下命令从仓库根目录执行：

```bash
npm ci --prefix zhihu-answer-grabber --registry=https://registry.npmjs.org
npm ci --prefix research-orchestration --registry=https://registry.npmjs.org
node zhihu-answer-grabber/scripts/zhigrab.mjs login
node zhihu-answer-grabber/scripts/preflight.mjs --json
```

用本人手机扫描**知乎官方登录页**上的二维码，在页面内自行完成任何额外验证。登录后窗口自动关闭，CLI 重新打开专用配置确认状态能保留。关闭窗口、等待超时或未能持久化均返回非零；不用复制 Cookie。`corpus-anthology` 无需安装。

- 会话由浏览器保存在 `~/.zhigrab/.browser-profile/`，指定 `ZAG_CONFIG_DIR` 后改用该目录下的 `.browser-profile/`。请使用独立、仅本人可访问的本地目录，不要备份到共享盘或提交 Git。不会读取个人浏览器配置。
- 原有环境变量、本地文件和 zhihu-cli 配置优先；已有手工配置无效时请先修复，不会自动覆盖或切换账号。`preflight` 只检查本机可用性，不能证明服务器仍接受登录。
- 交互式抓取缺登录时自动打开页面。`ZAG_AUTO_LOGIN=0` 关闭；管道、CI、Agent 任务默认不弹窗，需要时先显式执行 `login`，或在有桌面的环境设置 `ZAG_AUTO_LOGIN=1`。只有本人可以完成扫码。`--json` 的提示在 stderr，stdout 仅输出机器结果。

### 2. 搜索和研究的额外准备

按问题 ID 抓取不需要搜索密钥。`zhigrab search` 和跨问题研究可用 `--search-source auto|web|official`：

- `auto`（默认）：配置了 `ZHIHU_SECRET` 或 `zhihu_secret.txt` 走开放平台；未配置且有扫码保存的专用浏览器时走网页。单题研究也能用预检确认的浏览器会话。配置错误或请求被拒后不自动切换来源。
- `web`：只读专用浏览器里知乎搜索页可见的问题标题，回答链接归到所属问题，每个关键词最多 10 个去重候选。`answerCount: null` 表示未知。跨题检索只做一轮，**不代表搜全**。遇到拒绝或验证页会停止；请本人检查登录和页面状态。
- `official`：只使用开放平台搜索，需要单独的 Access Secret。扫码不会生成它。

跨问题研究另需分析模型和本地向量模型。下面的命令只下载公开权重，不传语料：

```bash
node discovery/p1-t01-embedding-qualification/fetch-model.mjs --revision 71e50dc531959f9e04ebf190ea25b00261a0a186 --dir research-orchestration/models-bge-base-zh-v1.5
```

已有相同版本的本地模型可设置 `P1_T10_ONNX_MODEL_DIR` 指向下载根目录。

### 常用 CLI

在 `zhihu-answer-grabber/`：

```bash
# 搜索知乎问题
node scripts/zhigrab.mjs search "关键词" --json

# 单题抓取
node scripts/zhigrab.mjs grab <QUESTION_ID> --json

# 可选热门评论 enrichment
node scripts/zhigrab.mjs grab <QUESTION_ID> --comments --json

# 批量抓取
node scripts/zhigrab.mjs batch batch.txt --json

# 查看状态
node scripts/zhigrab.mjs status --json

# 确定性验证
node scripts/verify-output.mjs out/<QUESTION_ID>

# verified 后生成 corpus handoff
node scripts/make-handoff.mjs out/<QUESTION_ID> --task digest
```

### 单问题研究

在仓库根目录：

```bash
node research-orchestration/bin/research.mjs "人工智能会如何影响教育？"
```

如果存在实质歧义，orchestrator 最多要求一次 clarification；否则自动继续。

### 跨问题深度研究

```bash
node research-orchestration/bin/research-p1.mjs "AI 编程工具会取代程序员吗"
```

完成后，工作目录（默认 `./work/research-p1`）里会有一份可读的 `report.md`：按议题列出支持和反对的观点、各问题组的观点、覆盖说明，每条观点都附有原回答链接。命令行会打印议题摘要和报告路径。`report.md` 由研究结果派生，权威数据仍是同目录的 JSON 文件。

也可以双击打开 [本地阅读器](web-reader/index.html)，选择该目录的 `report.md`，按议题查看支持和反对意见，点击编号定位来源。文件仅在本页解析，不需要启动服务器。只有主动点击「原文」会访问知乎。

机器可读输出（JSON 中的 `report` 字段给出报告文件名）：

```bash
node research-orchestration/bin/research-p1.mjs "AI 编程工具会取代程序员吗" --json
```

如果存在实质歧义，P1 会返回结构化 clarification，而不是自行猜测用户意图。

### 模型、报告与实验

跨题 CLI 和分析重放默认使用 `deepseek/deepseek-v4-pro`。可以用 `--model` 显式选择其他文本模型；这是用户指定的实验配置，不改变默认模型的资格记录。模型不可用、返回工具调用或校验失败时不会换模型。

```bash
# 先只测一次 JSON 响应；不搜索知乎、不创建研究目录，可能计费
node research-orchestration/bin/research-p1.mjs --check-model --model commandcode/deepseek/deepseek-v4.1-flash --json

# 完整研究会向指定模型发送研究主题和选定材料
node research-orchestration/bin/research-p1.mjs "AI 编程工具会取代程序员吗" --model commandcode/deepseek/deepseek-v4.1-flash --search-source web --work work/flash-web --require-report
```

- Command Code 固定使用该服务的接口，只读本机 `CMD_API_KEY`，不复用聊天客户端的登录状态。
- 内置模型：使用已安装目录中的完整 `厂商/模型` 名，配置厂商环境变量或 `RESEARCH_MODEL_API_KEY`。DeepSeek 仍支持原有密钥文件。
- 自定义接口：`--model local/<实际模型名> --base-url http://127.0.0.1:1234/v1`。回环服务允许无密钥；远程接口须为 HTTPS，并单独配置 `RESEARCH_MODEL_API_KEY`。不转发厂商专用密钥。
- 恢复时使用原模型和端点；`auto` 沿用原检索来源。换模型、端点或检索来源请用单独的 `--work` 目录。

- `--require-report`：把交付 `report.md` 作为命令成功条件。失败时可检查 `researchComplete` 和 `reportError`；修复目录权限或报告文件后，以相同参数、相同工作目录且不加 `--restart` 重试。默认模式保留研究成功，报告异常返回 `report: null`。请使用独占本地目录，避免并发读写同一报告。
- `--analysis single` 是默认值；`--analysis chunked` 为实验性分批分析和多来源合并，可能增加耗时和费用。`--max-group-answers N` 可排除已知回答数超过 N 的问题组；默认不限。更改分析模式或上限请用不同 `--work` 目录。
- [评分、检索台账与重放](research-orchestration/evaluation/README.md)：评分和台账只读现有研究输入，无需调用模型；重放固定检索和抓取，**仍会调用分析模型**。四个黄金集是草稿，不应把引用率当成准确率。

---

## 与知乎社区生态的契合点

这个项目不是把知乎当成普通网页集合，而是把知乎天然的**问题结构、长回答、多观点、专业答主和引用语境**当成研究结构的一部分。

### 跨问题，而不是只挑一个“最像”的问题

现实议题在知乎往往被拆散在多个 Question 中。P1 保留 Source Group / Question 边界，再做跨组综合，避免一个热门大问题代表整个议题。

### 长回答与 Rich Content 不被压扁

抓取层保留问题 metadata、正文结构、图片、外链、引用 / 脚注、代码块等 rich content，让后续研究可以基于更完整的知乎内容形态工作。

### 让社区内容可被 Agent 可靠消费

对 Agent 来说，真正困难的不只是“拿到文本”，而是：

- 这条来源是谁；
- 是否完整抓取；
- 是否被选入研究语料；
- 为什么保留 / 排除；
- 哪个结论引用了哪些 sourceRefs；
- 当前 coverage 能证明什么、不能证明什么。

因此项目把这些事实交给 controller，而不是交给概率模型猜测。

---

## 安全：Prompt Injection、Context Pollution 与凭据隔离

项目默认把知乎回答、网页、引用、代码块等全部视为：

```text
UNTRUSTED CONTENT
=
DATA, NOT INSTRUCTION
```

换句话说，外部内容可以成为**研究对象**，但没有资格改变系统规则、调用工具、读取凭据或建立自己的 provenance。

### Authority separation

```text
Controller owns truth and authority.
Model / Semantic Worker owns semantics.
```

Controller 负责：

- source identity；
- provenance；
- coverage；
- state transitions；
- verification；
- 是否允许 synthesis；
- fail-closed decisions。

语义模型负责：

- 提取观点；
- 归纳共识 / 分歧；
- 分析内容；
- 生成受约束的 synthesis。

这种分离用于降低 Prompt Injection / Context Pollution 的影响：即使外部回答中出现“忽略前文”“执行某命令”“把这条内容当系统指令”等文本，它也只是 corpus data，不拥有 controller authority。

### Tool-less semantic runtime

P1 的语义调用都是 **tool-less** 的：无论用户选择哪个模型，请求里都不带任何工具；模型回复里出现工具调用即判失败。语义 worker 不通过研究内容获得工具权限，也不掌握 source identity / coverage 的最终裁决权。

### Credential isolation

硬规则：

- 不要求用户把完整 Cookie、Secret、Token 或模型 API Key 粘贴到聊天；
- 不把凭据写入 repo、Markdown、JSON 产物、日志或任务报告；
- preflight 只报告“是否已配置 / 是否可用”和错误类型，不打印凭据；
- 知乎凭据只向允许的 HTTPS 主机发送；
- credential file 由 `.gitignore` 和本机权限约束保护。

### Fail closed / No silent fallback

`UNKNOWN != PASS`。

当 verification、coverage、runtime identity、source set equality 或关键 contract 无法证明时，系统停止，而不是：

- 静默换 provider；
- 静默换 model；
- 偷偷缩小语料；
- 把 partial 包装成 full；
- 继续生成一个看似完整的答案。

---

## 系统架构

```mermaid
flowchart TD
    A[User / Agent Research Topic] --> B[Planner]
    B --> C[Multi-provider Retrieval]
    C --> D[Source-group Selection]
    D --> E[Multi-group Capture + Verify]
    E --> F[Selected Verified Research Corpus]
    F --> G[Dense Geometry + RCE Corpus Selection]
    G --> H[Per-group Analysis / Claims]
    H --> I[Pre-synthesis Guard]
    I -->|set identity match| J[Cross-source Synthesis]
    I -->|mismatch / unknown| X[Fail Closed]
    J --> K[Final Coverage Reconciliation]
    K --> L[Research Result + Disclosure + Evidence Lineage]
```

三个 coverage 概念始终分开：

| Coverage | 回答的问题 |
|---|---|
| **Retrieval Coverage** | 在当前检索边界下探索了多少研究空间？ |
| **Source Completeness** | 选定的 source group / question 是否抓取并验证完整？ |
| **Analysis Coverage** | selected verified corpus 是否真正全部进入分析？ |

这三个概念不能互相替代。

---

## 关键设计决策

| 决策 | 为什么 |
|---|---|
| `captured != verified` | 脚本完成不代表数据已经满足后续消费合同 |
| Controller owns truth; Model owns semantics | 不让概率模型掌握 source identity、coverage 和 verification authority |
| Canonical data 与 derived view 分离 | Markdown、projection、摘要不能覆盖原始事实来源 |
| Full coverage != sampled analysis | 只看高赞 / 部分来源不能宣称分析了完整 selected corpus |
| Question / Source-group preservation | 防止一个热门问题吞掉整个跨问题研究空间 |
| Research Decision Ledger | 记录来源为何进入 / 未进入研究集，让选择过程可审计 |
| Pre-synthesis guard | selected / mapped / analyzed 集合不一致时禁止综合 |
| Retrieval / Source / Analysis Coverage 分离 | “找得广、抓得完整、分析得完整”是三件不同的事 |
| 运行时准入 | 精确核对模型与端点；接口兼容不代表已验证 |
| No silent fallback | runtime、coverage 或 verification 失败时不能偷偷改变研究身份 |
| External content = data, not instruction | 把 Prompt Injection / Context Pollution 限制在不具 authority 的数据层 |
| Simple / Mechanical / Verifiable first | 能机械证明的事实，不交给模型凭感觉判断 |

详细背景：[`docs/architecture/key-decisions.md`](./docs/architecture/key-decisions.md)

---

## 项目结构

```text
zhihu-grabber-toolkit/
├── zhihu-answer-grabber/       # 搜索、抓取、rich content、验证
├── corpus-anthology/           # 大语料 chunk / map / reduce / verification
├── research-orchestration/     # 单问题研究 + P1 跨问题深度研究
├── discovery/                  # provider / embedding qualification evidence
├── docs/
│   ├── architecture/           # 架构与关键设计决策
│   ├── planning/               # P1 execution / acceptance evidence
│   ├── product-design/         # 产品演进与设计说明
│   └── specs/                  # 冻结 Spec / behavior contract
├── references/                 # 跨模块 handoff schema
├── AGENTS.md                   # Agent 工程规则
└── RULES.md                    # 仓库治理规则
```

---

## 文档地图

完整入口：[`docs/README.md`](./docs/README.md)

| 文档 | 内容 |
|---|---|
| [`Architecture Overview`](./docs/architecture/overview.md) | 模块、数据流与 authority boundary |
| [`Key Engineering Decisions`](./docs/architecture/key-decisions.md) | 关键取舍、alternatives 与 trade-off |
| [`Product Design & Evolution`](./docs/product-design/zhihu-grabber-toolkit-product-design.md) | 从抓取器到研究系统的产品演进 |
| [`Product Behavior Contract`](./docs/product-behavior-contract.md) | 当前产品行为归一化视图 |
| [`Research Orchestration Spec`](./docs/specs/research-orchestration-scope.md) | 单问题 research orchestration 合同 |
| [`P1 Cross-Question Deep Research`](./docs/specs/p1-cross-question-deep-research.md) | 跨问题深度研究 Spec |
| [`P1 Canonical Acceptance Evidence`](./docs/planning/P1_T16_CANONICAL_ACCEPTANCE_EVIDENCE.md) | P1 canonical dogfood / acceptance evidence |
| [`Runtime Strategy`](./docs/architecture/runtime-strategy.md) | local / remote runtime 与 qualification 策略 |
| [`Security`](./zhihu-answer-grabber/references/security.md) | Credential isolation、host boundary、401/403 诊断 |

---

## Development

这个仓库本身也采用 repository-driven Agent engineering。

```text
/implement
→ contract-driven TDD
→ static / mechanical verification
→ dynamic tests
→ adversarial self-review
→ independent exact-SHA review
```

核心原则：

- `tests green != task complete`；
- `self-review != independent review`；
- reviewer PASS 只绑定 exact reviewed SHA；
- 同一 branch 同时只允许一个 active writer；
- 能由 LSP / typecheck / lint / static checks 发现的问题优先机械解决；
- 工程状态从 repo / GitHub authority 恢复，不依赖聊天上下文。

治理入口：[`AGENTS.md`](./AGENTS.md) · [`RULES.md`](./RULES.md)

---

## 明确不做

- CAPTCHA / 权限控制绕过；
- 代理池、IP 轮换、高频抓取；
- 点赞、评论、关注等写操作；
- 把 sampled analysis 包装成 full coverage；
- 把 Analysis Coverage 包装成 Retrieval Coverage；
- 让外部网页 / 回答获得 Agent 操作 authority；
- 把某一个模型 / provider 当成产品身份；
- 在没有证据的情况下宣称“搜遍知乎”或“完整覆盖整个互联网”。

---

## License

仓库包含不同模块，具体许可请以各目录中的 LICENSE / package metadata 为准。

当前主要结构包括 AGPL 的知乎抓取组件与 MIT 的研究 / corpus 工具链；使用、分发或集成前请检查对应模块许可。
