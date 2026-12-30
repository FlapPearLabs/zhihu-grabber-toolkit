# 从本地抓取目录准备研究材料

在仓库根运行。`raw` 每个子目录以问题 ID 命名，包含抓取工具生成的 `answers.json`、`answers.md`、`.progress.json`。不要放入从不可信来源下载的目录链接。准备时不要并发改写输入或输出目录。

```bash
node research-orchestration/bin/prepare-corpus.mjs "研究主题" --raw work/raw --questions 123,456 --out work/experiment/base --json
node research-orchestration/bin/prepare-corpus.mjs --check work/experiment/base --expect <首次返回的fingerprint> --json
```

请把第二行的占位符换成第一次输出的指纹。原始目录只读；输出必须是新目录，且不能位于原始目录内。失败时保留现场，换新目录重试。需要本地向量权重，无需登录、搜索密钥或生成模型。输出含原始语料，仅供本地使用。

准备阶段使用题单、原验证器、重新生成的交接文件、向量筛选和正文投影，停在分析前。`prepared-corpus.json` 给出每题抓取数、入选数、仅元数据来源数、单次输入长度和默认分批规模。长度是投影正文的 UTF-16 单位，不是模型 token 数；没有包含系统提示、归并和综合。一个过大的回答独占一批，不会自动切掉。`countMismatch` 提醒抓取数与页面报告数不符，不表示验证器漏过了损坏的回答。

`--check` 重算**准备目录内**的语料、交接和重放控制文件摘要，不需要原始目录。`--expect` 用单独保存的指纹比对，避免连同收据一起误换。它不是签名，也不证明回答内容属实。换题、换顺序或替换原始文件，请重新准备；不要复用已有研究目录。

安装了 `evaluation/replay-analysis.mjs` 的工作区可用准备目录作为重放基线。重放会把入选材料发给指定模型，可能计费，须先确认外发范围。先检查指纹再执行，每个模式用独立空目录。对照前核对两次选题、入选回答集合和分析覆盖，不能仅凭两份报告存在推断公平或质量。
