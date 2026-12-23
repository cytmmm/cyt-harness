# CYT Harness 与 DeepSeek Harness

CYT 在本地改代码时，把改动、测试结果、恢复和回退集中在一次任务里。DeepSeek Harness（dsh）适合把 Agent 接入不同客户端、模型提供方与工具生态。选择取决于你需要验收一项具体修改，还是搭建可扩展的 Agent 平台。

对照范围为 CYT 的 `codex/agent-delivery` 工作区与 DeepSeek 官方 [9e7a095](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/README.md)。CYT 跑了本地回归和真实模型任务。dsh 依据该提交的源码、官方测试和使用指南分析，未运行相同模型的对照实验。以下结论不用于判断两边谁更快、更省 Token 或成功率更高。

| 任务 | CYT 这次的表现 | dsh 对应实现 | 判断 |
| --- | --- | --- | --- |
| 修复一个失败的测试 | 识别验证命令，把失败信息交回模型，改动后核对同一命令的新结果 | [Shell 集成测试](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/shell/tool-bash/tests/integration.spec.ts#L199)明确检查非零退出码会写入工具结果 | 双方都能反馈错误。CYT 对常见检查有专门的复验约束，其他命令的失败处理更保守 |
| 模型直接说已完成 | [验收逻辑](../src/agent/acceptance.ts)核对可识别的文件目标、最新内容和所需检查，缺证据会要求补做 | [主循环](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/core/agent-loop/src/agent.ts#L568)在没有工具调用时返回 completed | CYT 的默认流程对指定修改有额外检查。dsh 的 completed 表示该轮结束，不能据此推断所有插件都没有验收机制 |
| 中断后继续 | 检查点继承文件版本，文件不符会停止并指出路径。已记录而结果不明的副作用需确认 | [持久化策略](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/session/session-checkpoint-policy/src/index.ts)覆盖模型和工具调度，[取消测试](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/core/agent-loop/tests/cancel.spec.ts)覆盖中止过程 | 两者都考虑中断。CYT 易于查看本次文件改动，dsh 将持久化和取消语义独立实现 |
| 规划、并行及后台执行 | 待办随反馈变化。同轮只读操作可并行，改动按顺序执行。支持隔离候选、后台任务及 CI 跟进 | [待办快照](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/todo/tool-todo/src/index.ts)、[并行调度参数](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/core/agent-loop/src/agent.ts#L570)、[后台执行测试](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/shell/tool-bash/tests/background.spec.ts) | dsh 并行策略可配置。CYT 的顺序规则易理解，频繁写入时并行度有限 |
| 复盘与决策 | `/result` 查看验证记录与差异。已通过检查的任务可按项目召回，候选未通过测试时不推荐 | [架构说明](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/docs/architecture.md)说明会话日志、工具和主循环均可替换 | CYT 面向个人日常交付。dsh 可按团队工作流替换整套策略 |
| 客户端和集成 | 中文终端、CLI、TypeScript API、MCP、技能与 hooks | [用户指南](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/docs/user/guide/index.zh.md)包含 Web、桌面、Python SDK、CLI、跨会话通信和插件开发 | dsh 在界面、跨语言接入与插件生态方面有明显优势 |

## CYT 实测

在项目根目录构建后运行 `node --env-file-if-exists=.env scripts/evaluate.mjs`。脚本调用本机配置的模型，会消耗额度。每项使用独立临时目录，按实际文件结果判断，记录一次运行的数据。模型用量未配置单价，未估算费用。

| 样例 | 结果 | 用时 | 请求 | Token |
| --- | --- | ---: | ---: | ---: |
| 先复现失败，修复后复验 | 通过 | 5.509 秒 | 4 | 6,119 |
| 修复运算错误 | 通过 | 3.770 秒 | 4 | 3,936 |
| 跨文件重构 | 通过 | 4.341 秒 | 4 | 4,684 |
| 补测试文件 | 通过 | 4.187 秒 | 3 | 3,542 |
| 跨进程中断续跑 | 通过 | 4.616 秒 | 4 | 5,345 |

第一项从 `a-b` 开始，要求先运行失败的测试，检查回执后再用独立进程复验，并比对测试文件原文。补测试样例只检查文件内容。续跑由脚本主动触发，检查第一次写入没有重复。这五项小任务不能证明大型仓库的自主完成率、恢复率、平均干预次数或零误报。

## 仍然存在的差距

- **理解任务**。CYT 使用中英文规则推断文件目标和检查种类，复杂指令会误判或漏判。文件回读只证明内容与工具记录一致。测试通过也无法证明覆盖全部业务场景。
- **项目规模**。符号分析使用 TypeScript 编译器，按需扫描可读的 JS/TS 源文件。动态调用、已删除符号、路径别名、其他语言和大型 monorepo 都可能需要进一步核对。每次涉及源码的改动都可能增加扫描开销。
- **后台运行**。CYT 在当前 Runtime 内跟进进程，终端关闭后不会持续监控 CI。dsh 的[模型请求重试插件](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/llm/llm-retry/src/index.ts)会持久化重试安排，CYT 的请求退避仍在进程内执行。
- **发布成熟度**。CYT 此次验证覆盖本地样例与安装包。dsh 官方[安全说明](https://github.com/deepseek-ai/deepseek-harness/blob/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/SAFETY.md)标注 developer preview。当前证据不支持对任一方给出生产环境可靠性保证。
