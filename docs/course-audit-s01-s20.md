# 初始功能审计归档（2026-12-15）

以下内容记录开发前的差距。当前功能和配置见 [README](../README.md)，协作与运行时验证见 [集成测试](../test/runtime.test.mjs)。

核对日期为 2026-12-15。按中文课程各章的教学目标和 S20 的综合流程判断，生产实现的深入探索内容不计为必做项。核心已覆盖 4 课，部分覆盖 8 课，未实现 8 课。各章工作量不同，课数不能换算成开发进度。

最明显的断点是 S12。现有主 Agent 能把一个独立问题交给子 Agent。若要求两名队友先完成 A、再认领依赖 A 的 B，进程重启后还能接着做，当前没有地方保存这套关系。

| 课程原文 | 判断 | 当前代码证据 | 差距或验收要点 |
| --- | --- | --- | --- |
| [S01 Agent Loop](https://learn.shareai.run/zh/s01/) | 核心已覆盖 | [主循环](../src/index.ts#L133) 根据工具调用继续，回填结果后请求下一轮。 | 同一次提问能连续调用工具。下一次提问重新创建 messages，普通聊天记录不会保留。默认最多 6 轮。 |
| [S02 Tool Use](https://learn.shareai.run/zh/s02/) | 部分覆盖 | [工具分发](../src/tools.ts#L16) 统一处理 12 个内置工具。 | 缺少定点文本替换和 glob 模式查找。列目录只列一层，覆盖文件需要提交整份内容。 |
| [S03 Permission](https://learn.shareai.run/zh/s03/) | 部分覆盖 | [权限入口](../src/tools/buildTool.ts#L32) 依据允许名单判断，文件和命令另有约束。 | 缺少按参数返回允许、拒绝、询问三种决定的统一流程。命中询问规则时应等待用户决定。 |
| [S04 Hooks](https://learn.shareai.run/zh/s04/) | 部分覆盖 | [注册表](../src/hooks/registry.ts#L17) 只注册 beforeToolUse。 | 缺 UserPromptSubmit、PostToolUse、Stop。现有 SDK 日志回调无法让扩展通过同一注册表订阅这三个事件。 |
| [S05 TodoWrite](https://learn.shareai.run/zh/s05/) | 部分覆盖 | [待办](../src/tools/todoWrite.ts#L18) 可在会话内保存清单并切换状态。 | 连续 3 轮没有调用 todoWrite 时没有提醒。教学版用这条提醒让模型回到计划。 |
| [S06 Subagent](https://learn.shareai.run/zh/s06/) | 核心已覆盖 | [子任务入口](../src/index.ts#L59) 创建独立上下文和待办，限制再次委派，只回传最终文本。 | 子任务结束即返回。S15 所需的常驻队友另有生命周期。 |
| [S07 Skills](https://learn.shareai.run/zh/s07/) | 核心已覆盖 | [技能发现](../src/skills.ts#L47) 读取元数据，[加载工具](../src/tools/loadSkill.ts#L5) 按需读取正文。 | 目录通过工具描述传递，课程放在系统提示中。两种方法都避免首轮加载正文。 |
| [S08 Context Compact](https://learn.shareai.run/zh/s08/) | 部分覆盖 | [分级压缩](../src/compact.ts#L73) 有去重、旧输出缩短、模型摘要和紧急压缩。 | 缺长历史首尾裁剪、按单条工具结果预算立即落盘并返回可取回的引用，以及手动 compact 工具。当前通常保留最新结果，超大输出可能先撞上限。 |
| [S09 Memory](https://learn.shareai.run/zh/s09/) | 部分覆盖 | [记忆仓库](../src/memory.ts#L43) 有索引、按需读取、精确去重和压缩归档。 | 索引靠主动搜索。缺常驻索引、相关记忆自动选择、轮末提取稳定偏好和低频整理。归档工具记录不会自动提炼用户偏好。 |
| [S10 System Prompt](https://learn.shareai.run/zh/s10/) | 部分覆盖 | [提示组装](../src/prompt.ts#L53) 能按角色和实际工具筛选片段，缓存静态文本。 | 当前工具池和提示在一次提问开始时组装。缺工作区和记忆索引片段，以及运行中能力发生变化后的逐轮刷新。 |
| [S11 Error Recovery](https://learn.shareai.run/zh/s11/) | 核心已覆盖 | [错误恢复](../src/recovery.ts#L41) 支持输出扩容与续写、上下文超限压缩、429/529 退避与切换模型。 | 备用模型需要配置。测试覆盖文件追加后请求失败，重试没有重复追加。 |
| [S12 Task System](https://learn.shareai.run/zh/s12/) | 未实现 | [会话清单](../src/tools/todoWrite.ts#L12) 只有内容和状态等字段。 | 缺跨会话的任务 ID、负责人、依赖、领取和完成解锁。验收时让 B 依赖 A，重启后 A 未完成仍不能领取 B。 |
| [S13 Background Tasks](https://learn.shareai.run/zh/s13/) | 未实现 | [命令工具](../src/tools/executeCommand.ts#L19) 使用 spawnSync。 | 缺后台任务编号、状态和结果通知。慢命令运行时主循环应能继续，完成后只投递一次结果。 |
| [S14 Cron Scheduler](https://learn.shareai.run/zh/s14/) | 未实现 | [命令行](../src/cli.ts#L62) 等待用户输入。 | 缺定时任务创建、列出、删除、持久化、调度队列和空闲时自动交付。 |
| [S15 Agent Teams](https://learn.shareai.run/zh/s15/) | 未实现 | [子 Agent](../src/tools/subAgent.ts#L10) 同步等待委派结果。 | 缺常驻队友、独立收件箱、消息总线和主 Agent 消费消息的入口。 |
| [S16 Team Protocols](https://learn.shareai.run/zh/s16/) | 未实现 | 没有团队协议状态。 | 缺按 request_id 关联请求与回复、校验回复类型、计划审批和关机握手。 |
| [S17 Autonomous Agents](https://learn.shareai.run/zh/s17/) | 未实现 | 没有可领取的任务板和空闲队友。 | 缺工作、空闲、关闭三阶段。教学版每 5 秒优先查收件箱，再找待处理、无负责人、依赖已完成的任务，空闲 60 秒超时。 |
| [S18 Worktree Isolation](https://learn.shareai.run/zh/s18/) | 未实现 | [子任务配置](../src/index.ts#L59) 沿用主工作区。 | 缺按任务创建 Git worktree、绑定任务、工具切换工作目录、保留或移除及事件记录。上下文隔离仍允许两个 Agent 修改同一个文件。 |
| [S19 MCP Tools](https://learn.shareai.run/zh/s19/) | 未实现 | [工具池](../src/tools.ts#L32) 来自固定的内置工具集合。 | 缺 MCP 连接、发现、命名和调用。教学版用模拟服务，验收重点是连接后下一轮就能看到 mcp__server__tool。 |
| [S20 Comprehensive Agent Turn](https://learn.shareai.run/zh/s20/) | 部分覆盖 | [主循环](../src/index.ts#L133) 已串起单任务的工具、压缩和恢复。 | 综合流程缺输入与停止事件、定时和后台通知、任务板、团队收件箱、工作区切换及工具池逐轮刷新。 |

## 用 S17 检验依赖关系

1. S12 保存 A、B 以及 B 对 A 的依赖。A 完成前，两个队友都不能认领 B。
2. S15、S16 让队友有自己的收件箱，能在空闲时收到消息，并正确回复关机请求。
3. S17 让两个队友发现同一个已解锁的 B，只有一方取得所有权。教学版演示 owner 检查，并发安全需要单独验证。
4. S18 让被认领的任务使用绑定的工作区。S20 把上述行为接回同一轮执行，验证消息不丢、工具不重复执行。

S13–S14 处理异步结果和定时工作，S19 负责外部工具发现。这几部分可以独立检验。

## 核对范围

本次核对了课程正文、当前项目的源码与测试。运行 npm test，33 项通过。现有测试主要验证单 Agent 及一次性委派，尚未覆盖上述团队协作场景。未运行课程示例服务或线上模型。
