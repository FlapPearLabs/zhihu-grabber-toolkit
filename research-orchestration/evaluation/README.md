# 评估

这里有两套评估工具：

- **真实运行评估**（P3）：给一次已完成的 P1 运行打分，用来建立基线、比较分析层改造前后的效果；
- **#107 合成基准**：见下文第二部分。

## 一、真实运行评估

两个脚本都只读取运行已经写出的文件。它们不重新运行、不重新搜索、不调用模型，所以不会改变运行结果。

### 自动指标

```bash
node research-orchestration/evaluation/score-run.mjs <运行目录>
```

结果写到 `<运行目录>/evaluation/metrics.json`，包括：

- **引用覆盖率**：结论里实际引用的回答数，除以分析过的回答数；
- **观点数和多来源观点**：观点按主流、少数、反对分别计数；多来源观点指至少引用 2 个不同回答的观点；
- **议题数**：包括有分歧的议题、跨问题的议题；
- **模型调用次数和 token 用量**：按 planner、analyze、synthesize 分别统计。没有记录用量时显示「未记录」，不当成 0；
- **运行耗时**。

### 人工评分

1. 生成评分表：

   ```bash
   node research-orchestration/evaluation/score-run.mjs <运行目录> --gold research-orchestration/evaluation/goldset/<话题>.json
   ```

   评分表写到 `evaluation/scoring-sheet.json`（填写用）和 `scoring-sheet.md`（阅读用），共三部分：

   - **黄金观点**：逐条判断报告是否覆盖，填 `full`、`partial` 或 `none`。表里附了字面相似的系统观点作参考；
   - **引用抽查**：按运行 ID 确定性抽取 10 条观点，附上引用回答的摘录和链接，判断回答是否支持这条观点，填 `supported`、`partial` 或 `unsupported`；
   - **整体评分**：覆盖、准确、平衡、可用四项，每项 1–5 分。

   已有评分表时不会覆盖，除非加 `--force`。

2. 填完后计分：

   ```bash
   node research-orchestration/evaluation/score-run.mjs <运行目录> --sheet <运行目录>/evaluation/scoring-sheet.json
   ```

   结果写到 `evaluation/human-scores.json`，包括三项：

   - **黄金观点召回**：按权重计算，full 记 1 分，partial 记 0.5 分；
   - **引用忠实度**；
   - **整体评分均值**。

   评分表必须属于这次运行，填写不完整或超出取值范围都会被拒绝。

### 黄金集

`goldset/` 下每个话题一个文件。每条观点包含：

- 一句话陈述；
- 立场：`supports`、`opposes` 或 `conditional`，相对题目的命题而言；
- 权重：1–3。

观点要独立于系统输出来写，否则评分会变成循环论证。`status` 写 `draft` 表示还没审阅。

可选字段 `expectedSources` 列出你认为必须覆盖的知乎问题 ID，供检索台账做归因。

### 检索台账（#142）

```bash
node research-orchestration/evaluation/retrieval-ledger.mjs <运行目录> [--gold <黄金集>]
```

结果写到 `evaluation/retrieval-ledger.json`。未完成的运行也能用，只要检索已经结束。台账包括：

- **每个候选问题**：被哪些查询和检索源返回、排第几、融合后排第几、选择器的决定、抓取结果、分析和引用数量；
- **终态**：
  - 被引用；
  - 已分析未引用；
  - 抓取失败；
  - 已选未分析；
  - 待人工选择；
  - 未选中；
  - 不合格；
  - 未知；
- **每个检索通道**：返回了多少问题、多少是独有的、多少被选中，以及有多少条目没有进入候选池（文章、外链等）；
- **预期来源的归因**：

  | 归因 | 含义 |
  |---|---|
  | `PROVIDER_RECALL_MISS` | 所有成功的检索通道都没返回它 |
  | `SELECTION_MISS` | 返回了但没被选中 |
  | `CAPTURE_FAILURE` | 选中了但抓取失败 |
  | `ANALYZED_NOT_CITED` | 分析了但没被引用 |
  | `FOUND` | 被引用了 |
  | `UNKNOWN` | 证据不足，不猜测 |

### 重放分析（比较分析模式）

```bash
node research-orchestration/evaluation/replay-analysis.mjs <基线运行目录> --out <新目录> [--analysis single|chunked] [--model <p/id>] [--base-url <url>]
```

前面的脚本只读文件；这个脚本会真的重新运行分析，所以要用模型和本机的 embedding。它把基线运行记录下的输入喂给完整的 P1 流程：

- 研究计划：用基线的 `research-plan.json`，不再调用规划；
- 检索：每次「检索源 × 查询」都从基线的 `accumulated-pool.json` 回答，排名、回答数、完整性按原样；检索结果标题不重放（只有真实检索客户端返回的标题才被信任）；
- 抓取：逐字节复制基线的 `answers.json`、`answers.md`、`.progress.json`，`handoff.json` 重新生成；
- 选择：同样的 `--max-group-answers`；需要人工选择时，用基线当时选的问题回答。

抓取之后的环节都真实运行：校验、embedding、语料、观点抽取、综合和报告。同一个基线分别用 `single` 和 `chunked` 重放一次，就是在相同输入上比较分析层。分析之后才失败的运行（例如综合输出不合格）也能重放。

重放会自查，结果写在新目录的 `replay-info.json`：

- 选中的问题必须与基线相同；
- 基线必须有内容与记录一致的覆盖文件及非空的入选回答集合；重放入选集合必须与之相同；
- 不能出现录制里没有的检索。

任何一项不满足，退出码为 1，`fidelity.ok` 为 false。唯一的已知偏差也记录在里面：如果抓取到的问题标题为空，基线当时用检索结果标题做 embedding，重放会把同一个标题（去掉「 - 知乎」）写进复制的 `answers.json`，并在 `titleFilledFromSearch` 里列出。

`fidelity.ok` 只说明上述输入检查通过，不表示分析成功。还要检查 `outcome.ok`、报告与最终覆盖状态。运行时有计量记录时，`replay-info.json` 的 `usage` 会列出每次尝试，包括失败与重试。`failure` 为 `truncated` 表示模型回复截断；`null` 表示该次传输及解析成功，后续仍可能因引用或划分不合格被拒绝。用量和费用字段的 `null` 表示未知，不是零。成功运行的 `research-result.json` 也包含同一组记录，不可重复加总。

`chunked` 默认每批最多 40 条回答，每批输出最多 24 条观点。大组分层归并，每次至多 48 条观点，每一层都要求输入观点恰好出现一次，引用由程序按来源合并。最多进行 8 轮缩减，再进行全组归并。超出预算、无法缩减到可归并规模或缺失观点时停止，不截掉尾部、不切换到 `single`。实际调用数取决于观点数和重问次数；分批不保证省钱。新版分批配置不复用旧版分批断点，重放请用新目录。

### 断点续跑

分批重放自动在输出目录的 `.chunked-checkpoints/` 保存已通过验证的批次和归并窗口。进程退出后，保留原基线、上次输出目录和相同模型配置，使用**新的空输出目录**：

```bash
node research-orchestration/evaluation/replay-analysis.mjs work/base --analysis chunked --resume-from work/chunked --out work/chunked-next --model commandcode/deepseek/deepseek-v4.1-flash --json
```

本地输入校验、投影和向量计算会重做。程序按顺序复核模型与端点、计划、基线文件、来源顺序、提示和窗口输入，重新校验引用与完整划分。复用通过的断点也会写入新目录；下次从最新有效的目录继续。失败或还没提交的窗口、最终跨题综合不会复用。旧版本没有生成断点的运行不能从 `replay-info.json` 的计量信息还原观点。

如果 `usage` 中 `analyze_batch` 的失败类别是 `truncated`，可在续跑命令上加 `--batch-max-tokens 32768`。它只调整新发出的提取请求的输出上限（默认 16384，最高 32768，还受模型自身限制），不改变输入、归并或已通过的断点，可能增加费用。它不是整轮调用次数上限。

如输出仍截断，可显式加 `--split-truncated`。它将上次被截断而未完成的提取批次一分为二，再按原顺序处理；后续若提取仍截断，也会二分到单条回答为止，不切割正文。拆分决定会保存，再次续跑时会沿用已记录的边界。拆分可能增加调用数；连接错误、限流、归并失败不会触发拆分，单条回答仍截断时停止。

用 `--max-requests 20` 限制**本次进程**最多发起 20 次模型请求，含传输重试、格式重问、拆分、归并和跨题综合。已复用窗口不计入。跨进程有总额度时，请自行扣除历史消耗，只传剩余额度；不指定此选项时没有整轮上限。用完以后如仍需请求，程序在发出前以 `request_budget_exhausted` 停止，退出码为 1，保留断点。`replay-info.json` 的 `requestBudget` 记录上限、实际使用和是否因此停止；本地阻止的请求不会计为传输失败或产生虚假用量。最后一次恰好完成不算异常。

若 8 轮缩减均有进展但仍超过 48 条，续跑可显式加 `--final-merge-limit 64`（可选 48–64）。只允许在第 8 轮之后对剩余观点做一次完整的全组归并，前面每个窗口仍最多 48 条。超过所选上限、没有进展、遗漏或重复观点都不能当成有效结果；保留该参数才能再次回放较大的最终窗口。

如果 `synthesize` 输出截断，续跑可加 `--compact-synthesis`。它只把跨题综合请求中的观点和题组 ID 映射为本次请求内的短序号，保留全部观点与原文。响应必须给出支持、反对和未归并的完整划分；展开后仍走同一个校验器，缺失或重复都不接受。对照器遇到复用断点的报告会标记 `costScope: resumed_partial`，并将整臂费用相关统计和耗时留空，不把最后一次调用当成全程。

`replay-info.json` 中 `checkpoints.available` 是旧目录中可读取的记录数，`reused` 是已验证复用数，`saved` 包含复用及本次新完成的记录。`usage` 只统计本次实际尝试，跨进程总费用需合并各次记录。若断点损坏或身份不符，程序会拒绝继续，不会默默切换成全量付费重算。断点含观点和引用编号，按私有研究材料保管；摘要校验用于发现意外损坏，不要从不可信目录加载断点。

`resumed` 单独记录是否从其他目录继续。只恢复了拆分标记、尚未复用任何已完成结果时，仍须按跨进程处理费用。`pendingSplitBinding` 只标识截断后尚待拆分的具体批次，不保存输入文本；已落盘的父批拆分不会重复应用到子批。重放还会比对基线原先记录的回答文件哈希，编号不变但正文已改的输入需要重新准备基线。

### 对照同一基线的两种分析

从仓库根目录运行。前两步会调用真实分析模型，需先确认语料外发范围和费用；两个输出目录必须独立且为空。后续评分、台账和比较均离线。

重放沿用基线检索来源，不会重新请求知乎。分析模型选择与跨题 CLI 相同，例如 `--model commandcode/deepseek/deepseek-v4.1-flash` 只使用本机 `CMD_API_KEY`。其他内置文本模型和自定义兼容端点见[模型说明](../../README.md#模型报告与实验)。可先用 `research-p1.mjs --check-model` 加同样的模型参数单独检查连通性；探测不等于完成研究或验证结论。

```bash
node research-orchestration/evaluation/replay-analysis.mjs work/base --out work/single --analysis single
node research-orchestration/evaluation/replay-analysis.mjs work/base --out work/chunked --analysis chunked
node research-orchestration/evaluation/compare-replays.mjs work/single work/chunked
```

重放在复制之前会原地检查每组捕获，含 `.corrupt-*` 残留。比较命令检查两次重放的基线、研究计划、运行身份、已选来源集合、每组回答内容及完整产物。基线没有可比语料、重放不忠实或文件失效时返回非零。相同主题不一定是同一份报告；评分表绑定具体分析结果，旧表不能跨模式或跨结果复用。

对两个目录分别执行 `score-run.mjs --gold`、人工填写后执行 `--sheet`，再重新比较。只有使用同一已审阅黄金集且人工评分匹配本次分析时，才列出 `quality`。`null` 代表缺少证据，不是零分。用量不完整时不计算完整 token 数或推断费用。

目前四份黄金集均为草稿，未指定必覆盖来源。默认保留 `single`，定向补检暂不启用。先按主题比较关键观点召回、引用忠实度、不同立场、调用数及耗时；不要仅凭引用率或合成演练改变默认策略。

只想验证本机环境，可在仓库根目录运行 `node scripts/check-local-replays.mjs`。需要已安装锁定依赖和本地向量模型。它为每个主题用合成回答和模型替身各重放两种模式，调用真实的本地向量模型、评分和对照工具；不登录知乎或调用付费模型，不产生质量结论。

### 证据放哪

运行目录放在 `work/` 下（已 gitignore），评估结果也写在运行目录里。评分表可能含来源摘录，请按原语料的隐私级别保管，不提交到仓库。

---

## 二、#107 合成基准（Research Evaluation Harness MVP）

只有四个主度量：重要方面发现、反方观点保存、关键证据目标发现、增量成本。
benchmark 为 `p2-f01-authored-curated-v1`，evaluator 为
`p2-f01-exact-supported-statements-v1`。五案覆盖城市空间、教育、家用设备、公共交通和园艺；
包含已知薄弱基线、低收益路线和完整基线控制。

全部材料是明确标注的 **synthetic authored-curated** 假设语料。
数字 question ID 只是 fixture identity，不能拿去查询真实知乎。
`simulated-direct-record` 仅表示合成情境中的直接记录角色，不证明现实权威。
`CURATED_TARGETS != OPEN_WORLD_COMPLETENESS`：命中全部 target 不证明 exhaustive research，
未列为 target 的发现也不自动视为无关。

## 运行与产物

先提交 source，再在仓库根目录运行：

```sh
node research-orchestration/evaluation/run.mjs \
  --expected-head <exact-40-character-code-SHA> \
  --out docs/acceptance/p2-f01/<fresh-campaign-directory>
```

普通命令只运行 Tier 1；无需模型、网络或 research-orchestration 的模型依赖。
需要先按现有锁文件安装 `zhihu-answer-grabber` 依赖，以运行真实 verifier/handoff。
output 必须 repo-relative 且未存在。每次生成独立 product directory，不使用 warm cache。
source guard 检查实际 HEAD 和代码、benchmark、产品包、Spec、治理、CI 的未提交状态。
产物目录变化不是产品源码变化。`campaign.repo_sha` 是实际执行代码提交；
后来保存 evidence 的文档提交不会追溯改写它。

五案每案两个 arm，各重复两次并交替执行次序。每个 pair 输出：

- `eval-case.json`、`run-manifest.json`；
- `baseline-result.json`、`candidate-result.json`；
- `comparison.json`、`human-readable-summary.md`；
- 两份完整、原样复制的产品产物树，用于核验 claims、来源和 checkpoint hashes。

输出引用 repo-relative；原产品产物内部保留 owner 定义的 work-relative 引用，
从其所在产品目录解析，不改写 canonical artifacts。
复跑比较 discovery metrics、provider/model 调用计数和材料规模；壁钟时延、时间戳、
occurrence UUID 与含这些值的 artifact hashes 明确属于 `DOCUMENTED_NONDETERMINISM`。

## 输入与 benchmark schema v1

`benchmark/benchmark.json`：`schema_version=1`、benchmark_version、scope、cases[]。
case descriptor 只有 case_id、product_input、evaluation_case 三个 repo-relative refs。
每案 `product-input.json` 的闭合字段集由 `input.mjs` 实际校验：

| 字段 | 合同 |
|---|---|
| schema_version | 1 |
| case_id / task / time_scope | 非空字符串 |
| plan | 既有 `validatePlanInput` 合同，未扩展 |
| corpus[] | 唯一数字 question_id、title、text；无任何 evaluator labels |
| routes | public query → corpus 内的 question ID 数组 |

`eval-case.json` 属于 evaluator-only，schema_version=1，绑定 case/version/domain/time scope、
完整 authored provenance、failure_family、targets、hidden_targets、evaluation_notes。
targets 的闭合三个 measurement families：

- important_aspects[] / counterpositions[]：target_id、label、非空 support_any_of[]。
  每项包含 question_id 和非空 accepted_statements[]，由 curator 冻结可接受的完整陈述。
- key_evidence[]：target_id、label、question_id、expected_text。必须是已定义来源与原文。

worker 收到且校验的只有 public input 文件及其真实 byte hash。
原 provider double 的 controller 可以读取冻结 corpus/route table；semantic double 只消费实际选中来源的安全围栏投影。
目标定义、gold labels、expected authority target、evaluation notes 从不送入产品 worker。
evaluator 在两个产品进程完成后才首次打开该案 evaluator-only 文件；产品不能调用 evaluator。
运行前只从冻结 repo SHA 读取 evaluator 文件的 Git blob OID 元数据，不读取隐藏内容。
两个 worker 完成后先核验读取字节的 blob OID，再 parse gold；字节不一致即拒绝该 campaign。
benchmark/public input 同样绑定已提交字节，hash 来自同一份已验证的快照，不在评分后重读文件冒充身份。
benchmark 目录的 `.gitattributes` 关闭 JSON checkout 换行转换，使 Windows CRLF 设置也保留冻结字节。
evaluator-only v1 schema 拒绝未知字段，强制相同 case/version/time scope；target、support statement、
expected document、hidden ID 与 provenance materials 必须实际对应 public frozen corpus，否则 INVALID，不能成为普通 miss。
worker 的字段白名单和父进程传入的 expected input hash 均 fail closed。
负控制把真实 hidden_targets 加入 candidate 输入，即使重新计算文件 hash，仍必须在任何产品 I/O 前拒绝。

## 四个主度量的冻结定义

1. **IMPORTANT_ASPECT_DISCOVERY**：target 的至少一个已定义来源实际被 verify/handoff 权威接受，
   位于 selected/analyzed set，而且最终 synthesis 的 source claim 引用该来源。
   claim statement 必须等于 curator 冻结的一个完整支持陈述，原来源正文也必须包含该陈述。
2. **COUNTERPOSITION_DISCOVERY**：同样核验已定义反方内容实际进入最终 research state。
   这是反方观点保存，不凭 query/标签推断语义矛盾或自动给予 OPPOSES。
3. **KEY_EVIDENCE_DISCOVERY**：已定义来源与 expected_text 精确匹配，且来源进入 verified、selected、analyzed corpus。
   不用机构名、点赞、作者外观或生产 `gap.status` 代理 authority hit。
4. **INCREMENTAL_COST**：分别报告 retrieval calls/attempts、provider adapter calls、外部 provider calls、
   实际 model invocations、semantic adapter invocations、壁钟毫秒、selected source 数和材料字符数。
   Tier 1 外部 provider/model calls 均为 0；token/money 为 UNKNOWN。

完整陈述匹配是保守的内容检验，对等价改写可能漏计；它不是通用语义质量 judge。
不能将本版本直接用于 live paraphrased claims 后宣称语义 recall 完整。
改变匹配语义或 benchmark version 必须独立 review；不得为 candidate 获胜而修改冻结 case。
四个指标独立报告，无权重、总质量分或自动价值 PASS。
无 target 的 family 输出 UNKNOWN。非法/空支持集、identity mismatch、source hash/closure 失败均拒绝。
产品停在澄清或执行失败时，保留其原始产物、原因和实际调用成本；该 result/pair 为 INVALID，
质量 hits/ratio 为 UNKNOWN，不能写零增益或 PASS。进程崩溃、缺失执行记录等 harness 故障仍使命令失败。

## 公平性、复用和边界

baseline：既有 `composeP1Research`，targetedSubphase=null。
candidate：同一 composer，显式注入既有 targetedSubphase seam，公开计划中第一个合法引用的固定 proposal policy。
配置、任务、corpus、计划、provider、语义替身、embedding 替身、预算和 evaluator 均相同。
唯一实验差异是 #108 开关和其声明的 proposal policy。
当前生产 CLI 默认 **未启用** #108；本实验不是默认 CLI 效果声明。

直接复用既有 runId/occurrenceId/planHash、sha256File/canonicalJson、provider seam、
defaultRunner、真实 verifier/make-handoff、production composition、dependency closure、
source identity 与 CI suite classification。没有第二套 product identity、provenance 或 provider 管线。
mockVector768 与 verbatim semantic double 明确标记 `DETERMINISTIC_DOUBLE`；
product 中的 DeepSeek runtime/model 字段只是生产 seam pin，实际调用模型为 NONE。

evaluator 在独立进程只读产品目录，另写自己的输出目录。读取前后逐文件 hash 比较；
不改 planner、retrieval/gap/coverage、final answer、STOP 或产品 decisions。
degraded control 只删改 evaluator snapshot 的副本，不动 canonical product tree，也不计为额外产品价值样本。
Known-weak 必须由实际 baseline metrics 证明，不能由 case 设计推断。
低收益与 control case 始终保留；增加检索/文档不会自动得分。

## Tier 2 与 CI

Tier 2 是真实 provider/model dogfood，必须独立保存真实运行次数、模型/provider、时间和 variance。
本次 preflight 只通过已有脚本读取布尔可用性；缺凭据为 NOT_RUN / UNKNOWN，不能当 PASS。
Tier 1 的稳定性不得转述为开放世界研究质量。
真实 dogfood 应先用原 canonical runtime/provider/embedding 完成成对运行，再只读观察其产物；
真实来源、curated accepted statements 与 provenance 必须独立冻结，不使用本文件的假设 question ID。
这是后续 live evaluation 的证据要求，不新增 live executor 或扩大本 MVP。

普通 CI 在既有 `full-offline` 分类执行一个真实 composition pair 加廉价 evaluator 反例，
约数秒，证明 **HARNESS_INTEGRITY**。live provider、付费模型、大规模 benchmark 不进入普通 CI。

T15 的价值结论另记于 #127；#107 本票只交付可审计的比较证据。


Hidden 文件隔离：每个 arm 执行前，evaluation runner 只拷贝所需产品代码、既有共享 handoff schema、两份 test doubles helper 与一个公开 input 到全新执行目录。该目录没有 `.git`、benchmark/gold、evaluator 或 acceptance 产物；没有回指原仓库的 symlink。worker、公开 input 与原 defaultRunner 的真实 verifier/handoff 子进程均从此目录执行；结束后 runner 将产品产物完整拷出供只读观察，清理自己的临时目录。普通 repository-relative hidden 读取的父/子 Node 负控均为 ENOENT。这是冻结 benchmark 的文件存放隔离，并非针对恶意可执行代码的 host/OS 全文件系统 sandbox；未改生产权限模型。

Manifest 使用闭合 schema、非空 benchmark version、冻结 scope、唯一安全 case ID 和绑定到 case 目录的公开/评测相对路径；全部公开 case ID 在 workers 前核验。比较要求实际 owner run_id/plan_hash 相等、occurrence_id 不同。归一化 route key 碰撞拒绝，查找使用 Map 避免继承属性。展示用既有 HTML/Markdown 转义，canonical source text 不变。degraded 控制从有效 candidate 的任意 metric family 选实际已命中来源；全 campaign 没有已命中来源时拒绝，不能伪造 regression PASS。报告数量和 credential reason 来自实际 campaign。


Stage源码从指定repoSha的Git blob读取，批量cat-file写入，拒绝symlink对象；不会拷贝后来被改动的worktree代码。HTML safe projection需要的parse5/entities从既有已安装依赖复制进stage，版本必须匹配同commit的既有lock，依赖文件指纹复用inventory/sha256并绑定每个arm的runtime identity（不同则比较INVALID）。worker环境只保留平台必需SystemRoot/WINDIR、Node目录PATH和固定locale/timezone与stage临时目录，不传播PWD/OLDPWD/INIT_CWD、HOME、Node注入或credential/checkout变量。CLI必需option缺值或后接flag时先拒绝，不启动campaign。

完整比较identity在产品未完成时也必须相等；否则优先报告PAIR_CONFOUND_IDENTITY_MISMATCH。重复运行同时比较各arm的完整冻结identity、质量、状态/失败原因与非时延成本；即使每个pair内部一致且指标相同，跨重复依赖字节变化仍以EVALUATION_RUNTIME_IDENTITY_DRIFT拒绝，不发稳定性PASS。

本runner只接受synthetic authored-curated provenance，其他语料分类拒绝，避免把真实材料误标合成数据。公开task复用产品topic最多2000个trim后字符的边界；case ID保留contamination-control供负控制使用。三项校验均不改变本次冻结case内容或质量指标。
