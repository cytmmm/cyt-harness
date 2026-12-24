# ![CYT Harness](docs/images/banner.svg)

<p align="center">
  <strong>在终端里和 AI 一起写代码。随时调整方向，回到关键步骤，或同时比较三种方案。</strong>
</p>

<p align="center">
  <a href="#源码启动">快速开始</a> ·
  <a href="#平行世界">对比方案</a> ·
  <a href="#个人习惯与项目规则">CYT DNA</a> ·
  <a href="#使用手册">使用手册</a>
</p>

![按 Ctrl+L 打开任务时间轴，选中第 5 步并按 b 从这里继续](docs/images/timeline.gif)

**想从写完 `math.cjs` 的那一步继续？** 按 <kbd>Ctrl+L</kbd>，选中第 5 步的 ◆，按 <kbd>b</kbd>。对话和待办会回到那一刻，后来写的测试文件仍留在磁盘上。

[查看静态截图](docs/images/timeline.png) · [常用操作](#常用操作) · [了解文件回退](#运行中补充要求与回顾任务)

## 源码启动

> **版本提示**　[内测版 v0.2.0-beta.3](https://github.com/cytmmm/cyt-harness/releases/tag/v0.2.0-beta.3) 已包含演示中的功能。动图和截图使用本地示例数据。

准备 **Node.js 22.13 或更高版本**。在仓库根目录执行以下命令，最后一行应输出 `3`，无需模型密钥。

```sh
npm ci
npm run build
npm start -- /calc 1 + 2
```

**开始对话**　参考 [.env.example](.env.example)，在本地 `.env` 或环境变量中设置 `DEEPSEEK_API_KEY`，然后运行 `npm start`。默认模型为 `deepseek-flash`。进入终端后可以试试这句话。

> 读一下 package.json，告诉我这个项目怎么启动、怎么跑测试。先不要改文件。

使用兼容 Chat Completions 的服务时，设置 `AI_PROVIDER=compatible`、`AI_BASE_URL`、`AI_MODEL` 和服务要求的 `AI_API_KEY`。[查看模型配置](#模型选择)

启动后直接输入任务，无需完成设置向导。没有模型密钥时可先输入 `/calc 1 + 2` 试用。在系统终端运行 `cyt setup`（源码版用 `npm start -- setup`），可按需检查模型连接和选择允许自动运行的测试。用 `/permissions project` 查看授权，`/permissions reset-project` 撤销。详见[首次使用](docs/onboarding.md)。

运行中按 **Ctrl+O** 展开执行明细和用量统计，**Ctrl+P** 暂停或继续，**Esc** 停止。交付后按 **Ctrl+G** 查看本次结果、对照差异或确认回退。详见[终端操作](docs/terminal.md)。

### 安装内测版

<details>
<summary><strong>从 GitHub Release 安装、检查或回退版本</strong></summary>

从 [GitHub Release](https://github.com/cytmmm/cyt-harness/releases/tag/v0.2.0-beta.3) 下载同一版本的安装包和 `SHA256SUMS`，进入下载目录执行以下命令。

```sh
shasum -a 256 -c SHA256SUMS
npm install -g ./cyt-harness-0.2.0-beta.3.tgz
cyt /calc 1 + 2
```

结果应为 `3`。用 `cyt --help` 和 `cyt --version` 核对安装。

运行 `cyt init` 选择模型，也可直接执行 `cyt init deepseek` 或 `cyt init compatible 模型名称 http://localhost:11434/v1`。设置写入 `~/.cyt/model.json`，设置 `AI_PROVIDER` 或 `AI_BASE_URL` 时优先使用环境配置。密钥从环境变量读取。`cyt doctor` 只做本地检查，进入交互界面后可用 `/doctor`。在环境变量中配置 `DEEPSEEK_API_KEY` 后运行 `cyt`。

回退时下载目标版本的两个文件，核对校验和后用对应文件名重新安装。

</details>

## 一次修复如何验收

以“修复加法”为例，`/result` 会说明哪个测试命令执行到了哪些文件的改动行。日期测试即使通过，若没有执行到加法的改动位置，任务仍会显示待验证。有获授权的匹配用例时会继续检查。可通过 `/result diff` 对照修改内容。只有完成核对且记录了新格式证据的任务能使用交付记录中的提交入口，提交仍需确认。

| 看到的状态 | 可以据此判断什么 |
| --- | --- |
| 通过 · node --test math.test.cjs → 执行到 math.cjs:1 | 命令成功，运行时记录显示执行到了该行的改动位置。仍需看断言是否验证目标结果 |
| 通过 · 未确认覆盖改动 | 命令成功，但缺少执行到改动位置的记录 |
| 待验证 | 尚有实现文件没有对应的通过证据，或原有测试也被修改。此类结果不进入成功经验 |
| 需重验 | 之后又有文件写入，旧结果已经失效 |

复杂改动会先生成包含目标、约束、交付物、步骤依赖和验收条件的计划。用户中途改变要求时会重新规划。普通问答和简单单文件修改沿用原来的请求流程。跨文件改动、重构、接口和性能任务在交付前会单独请求同一个模型审查，规划和审查共用本次预算。审查时提供原始要求、补充、项目规则、验收项、实际差异、写入顺序、写入模式和检查输出。对本机 Node、Python 和 Go 命令明确指定且获准读取的测试文件，还会在核对原文后提供断言代码。执行者的结论和对话历史留在执行会话中。对于成功执行且没有额外参数的本地 Node 或 Python 前台脚本，审查可核对允许读取的脚本路径、调用轮次与同期文件变化。遇到并发命令时会注明来源不确定。

在 `/result` 里，同一条命令失败后再通过，会标出对应的失败编号。检查记录列出轮次、累计写入次数、结果和输出指纹。历史记录用于追溯，当前验收以最新有效证据为准。用 `/resume` 继续任务时，旧检查会显示为「需重验」。用户限定只运行一次的命令仍受此限制。明确指定且允许读取的测试文件发生变化时，原通过记录失效。

`/result` 逐项列出证据。文件目标可以回读确认为「已写入」，测试、构建、lint 和类型检查分别核对本次同类命令的通过记录，功能验收还需要对应改动位置的执行证据。接口与性能验收要求在相应测试输出中找到审查引用的完整原文，例如 `GET /orders 200` 或 `P95 80 ms`。程序会核对常见的请求路径、状态码和带单位的阈值。无法读取差异、缺少实测值或证据已过期时会列出待验证原因。具体缺陷会交回执行会话修正，修正后重新审查，重复提交相同差异和检查记录时停止。

本机执行获准的测试时，CYT 会尝试把本次运行记录与当前源码对应。可按项目在 `HARNESS_COMMANDS` 中配置准确的命令，例如 `[["python3","-m","unittest","discover"],["go","test","./..."]]`。每条命令仍按原始参数授权。

| 项目 | 测试命令示例 | 能核对的证据 |
| --- | --- | --- |
| JavaScript | `node --test math.test.mjs` | V8 记录改动位置是否被执行 |
| TypeScript | `node --test math.test.mts` | 需要 Node 支持原生 TS。编译产物需可读，并提供能核对源码的 source map 和 `sourcesContent` |
| Python | `python3 -m unittest discover`、`python3 -m pytest -q`、`pytest -q` | 临时 `sitecustomize.py` 用标准库跟踪主进程及 Python 线程。需要解释器启用 site，单独启动的子进程不计入 |
| Go | `go test ./...` | 以可读的根模块 `go.mod` 匹配覆盖区块，使用临时 Go 缓存及覆盖文件，同一行有未执行区块时保留待验证 |

可以说「修复 math.cjs，不要修改原测试，仅运行 node --test math.test.cjs」。文件工具会保护识别到的测试文件，前台、后台和自动复验都会核对指定命令及完整参数。说「仅运行一次」时，检查失败也会记为一次尝试。指定的检查与项目默认命令冲突时，会提示跳过默认命令。自然语言限制适用于可识别的表达，脚本本身的读写能力取决于其运行环境。

默认模式也会回读本次改动对应的、获准读取且由命令明确指定的测试文件。验收前原文已变，原记录就会失效。复杂任务单独验收“保留原测试”时，CYT 会核对通过命令明确指定、允许读取的测试原文和任务写入记录。用户与审查均未指定文件名时，只有一个可确认的原测试文件且没有测试写入记录，才会补全路径。多个候选、曾改动后还原或缺少原文时会显示待验证。

Node 测试只执行到部分改动时，CYT 会显示仍未覆盖的行，并检查已授权的其他测试命令。除了同目录同名测试，CYT 还能从有读取权限的指定测试文件中识别直接指向实现的相对路径 `import` 或 `require`。导入关系只用于选测试，实际执行记录决定覆盖结果。同一版本的多条测试记录可合并验证同一行的不同分支。写入会使旧证据失效。

可在可信项目中设置 `HARNESS_BOUNDARY_TESTS=1` 开启独立边界验证，默认关闭。设置了 `HARNESS_ALLOWED_TOOLS` 时还需列出 `boundaryTests`、`executeCommand` 和 `readFile`。该能力只适用于本机 `node --test` 指定且可读取的原测试、同步 CommonJS 导出函数和 JSON 参数与返回值。支持以字面量引用当前目录及子目录内已授权的 `.cjs` 与 `.json`，例如 `require('./config.cjs')`。发送给模型的内容包括相关依赖。动态加载、循环引用、上级目录和外部包不支持。依赖原文或权限变化时，原证据失效。原测试通过且缺少部分覆盖时，模型根据要求和原断言提出边界输入与预期值，单独进程运行并核对输出。原命令通过记录与补充断言分别保留在检查点，附加模型调用共用预算。原测试被改写、读取被拒或明确禁测时不补跑。模型生成的预期也可能有误。

采集目录在命令结束后清理，检查点保留命令、结果、文件和行号。JavaScript 和 TypeScript 删除调用参数或对象选项时，能配对的调用必须实际执行。Python 只有函数被调用才会把修改后的函数签名计入覆盖，单独的分支头会核对分支内的执行行。Python 按行采集，无法区分同一行内的所有分支。纯类型改动、无法配对的删除、过期构建、容器执行和缺少覆盖记录的情况可能保留待验证。执行到某行不能证明断言覆盖全部需求。运行记录适用于可信本地项目，无法防止测试本身伪造输出或记录。


在终端直接说「看看这个功能实现得怎么样」会进入只读评审。遇到「你来点评一下这个项目，哪里值得优化？」这类容易混淆的项目请求，CYT 会用当前模型单独判断意图。分类请求只包含这次用户原话，没有工具、项目文件和对话历史，计入同一任务预算。程序校验分类结果和原文依据，无法核实或意图不确定时先只读分析。若分类器认为需要修改，交互终端会要求确认，未获确认时保持只读。确认后仍按项目权限和实际改动验收。「帮我把加法算错的问题处理一下」会按修复处理。仅按下 `/` 显示常用操作，继续输入可搜索全部命令，`/help all` 查看完整清单。

可以直接问「刚才为什么失败」「刚才改了什么」，记录从当前工作区和权限对应的本地历史读取。「继续上次任务」或「恢复昨天没做完的任务」会核对现场再接续未完成的任务。「撤销刚才的修改」会在交互终端展示差异，确认后才写回。


输入「先运行 node --test sum.test.cjs，根据失败信息修复 math.cjs，保留测试并复验」。终端会展示步骤、改动文件、验证结果和用时。验证失败后，Agent 会拿到错误信息并继续定位，文件内容变化会让旧结果失效。授权被拒、预算用尽或相同操作再次失败时，终端会说明停下的原因。

| 想做什么 | 入口 |
| --- | --- |
| 看交付依据、完整差异 | `/result`、`/result diff`，可加 run-编号 |
| 只查看或回退指定文件 | `/result diff latest -- src/a.ts "docs/说明 1.md"` 或 `/result undo latest -- src/a.ts`。可将 latest 换成 run-编号 |
| 提交或撤销最近任务 | 交互终端用 `/result commit latest 提交说明` 或 `/result undo`，均需审批。提交仅处理目标文件，拒绝夹带此前的改动，提交失败可能保留暂存内容 |
| 看入口、依赖、调用方、相关文档 | `/project`、`/project add`、`/project impact src/math.ts` |
| 查已验证的历史修改 | `/project history 关键词`，按项目和工具权限过滤。模型自动召回可用 `HARNESS_AUTO_MEMORY=0` 关闭 |
| 看历史、恢复、管理档案 | `/history list`、`/history show`、`/history resume auto`、`/me` |
| 跟进后台构建或 Actions | 交互终端用 `/jobs run npm run build` 或 `/jobs ci 运行编号`。用 `/jobs list` 查看任务，`/jobs show`、`/jobs wait`、`/jobs stop` 后接任务编号 |

用户要求禁止修改文件，同时明确指定检查命令时，CYT 仅允许执行已预授权且参数完全匹配的前台检查。在本机执行时会复制可读取的项目文件到临时目录，忽略隐藏项、链接和敏感路径。相对路径下的写入发生在副本，绝对路径和网络仍受本机权限控制。检查失败会保留原因和待验证状态。普通只读评审仅向模型提供只读范围内的工具。macOS 和 Linux 的 auto、trusted 模式可直接运行工作区内的普通 `find` 查询，如 `find . -maxdepth 2 -type f -name "*.ts"`。查询允许浏览根目录的 `.github`、`.gitlab` 和 `.circleci`，禁止跟随链接、删除、写文件和执行外部程序。strict 模式仍需完整命令授权。查询命令受限时，CYT 会提示模型改用可用的文件工具继续分析。可选资料读取失败时，CYT 保留已读取的内容并继续评审。重复查询没有新进展时，已有资料可用于收尾。缺少指定文件或没有可核实的资料时，CYT 会保存进度并提示提供相对路径或脱敏片段。

自动验收识别常见的测试、构建、类型检查和 lint 命令。修复代码时，即使没有明确要求测试，也会从 `HARNESS_COMMANDS` 选择唯一的测试、匹配文件名的用例或唯一的全套测试进行复验。明确跳过测试时停用自动测试和对应写后钩子。缺少可用测试证据的行为改动会保留为「待验证」，不会作为成功案例召回。已有测试同时变更时也可能需要独立核对。其他情况交给模型按当前权限处理。文件回读只确认内容与写入记录相符。报告会区分文件回读和命令通过。自动进度关闭后不再保存新的交付记录。

开启自动记忆并允许项目分析、文件读取和记忆读写时，主会话在项目档案中保存 JS/TS 导出和相对导入索引。每次扫描按内容摘要复用分析结果，移除已消失的文件，依据当前引用关系查找受影响模块和测试。自动召回已验证经验时还会核对文件版本。设置 `HARNESS_AUTO_MEMORY=0` 关闭自动记忆，`/data clear memory` 可预览清理范围。

`projectInfo` 支持 JS/TS 符号分析。允许该工具时，代码任务可将项目元数据和相关引用提供给模型。默认只向模型提供常用文件操作、搜索、命令、待办和按需加载入口。模型通过 `loadTools` 选择其他工具，首次加载会增加一次模型往返。详见[工具按需加载](docs/tool-discovery.md)。后台通知依赖当前终端进程，CI 跟进需要已登录的 GitHub CLI。

[查看与 DeepSeek Harness 的对比和任务实测](docs/deepseek-harness-comparison.md)

## 常用操作

| 想做什么 | 在 CYT 终端里操作 |
| --- | --- |
| 随时插嘴 | 任务运行时输入新要求，按 <kbd>Enter</kbd> 重新规划。<kbd>Ctrl+P</kbd> 暂停或继续 |
| 看昨天的进展 | `/brief` 汇总改动、待办、Git 状态和 CI 结果 |
| 查文件为什么改过 | `/echo math.cjs` 查看关联任务、提交说明和潜在引用 |
| 排查一次失败 | `/blackbox` 查看模型请求、工具回执和耗时，`/lessons save 解决办法` 记下经验 |
| 换电脑继续 | `/pack 登录重构` 生成工作胶囊，复制到目标项目后用 `/unpack 登录重构` 预览 |
| 叫出终端伙伴 | `/buddy on` 开启 ASCII 伙伴，`/buddy name 小墨` 给它取名 |

输入 `/` 搜索命令，输入 `@` 选择文件。按 <kbd>Ctrl+R</kbd> 搜索历史，按 <kbd>Ctrl+T</kbd> 查看任务进度。

## 平行世界

同一个问题，CYT 会从同一份工作区快照出发，分别尝试**最小改动、可维护性、性能**三种方案。三个模型会话各自计费。配置唯一的预授权测试命令后，每个副本都会运行测试。

先生成方案，再查看 B 改了什么。

```text
/parallel run 优化缓存命中率
/parallel diff B
```

确认差异后，用 `/parallel apply B` 应用方案 B，或用 `/parallel merge A B` 合并互不重叠的改动。放弃全部方案用 `/parallel discard`。

**应用前请核对测试结果。** 未配置测试命令时，CYT 会标注未运行测试。写入按文件逐一审批，中断后可能保留部分修改。

<details>
<summary><strong>快照范围、测试权限、评分与合并</strong></summary>

三个方案从同一份工作区快照出发，分别侧重最小改动、可维护性和性能。快照跳过项目隐藏项、链接和特殊文件，复制根目录已安装的 node_modules（保留依赖内链接），不自动安装缺失的依赖。模型可使用受限的文件工具。配置唯一预授权测试命令（如 `HARNESS_COMMANDS=[["node","--test"]]`）后，CYT 在各副本中运行测试。原有写后测试规则仍生效。项目脚本沿用命令权限，本机执行时可访问副本外的文件。没有配置时显示未运行测试，未运行的方案仍可选，执行失败的方案不可应用。

`/parallel` 仅在候选测试通过且有改动位置执行证据时显示评分与推荐，综合文件数、用量和结果文件体积。评分用于辅助比较，无法判断业务正确性。`/parallel merge A B` 合并不重叠的逐行修改，在临时项目重新执行已配置测试，确认差异后写回。`/parallel discard` 丢弃整组。候选差异含修改前后全文、模型回答和可能的报错，按项目明文保存在 CYT_HOME 下的 parallel.json，应用或丢弃后删除。应用前检查原文和禁写规则，逐文件经过写入审批。中途拒绝、写入或测试失败可能保留部分修改。

</details>

## 个人习惯与项目规则

输入 `/dna`，就能看到哪些习惯跟着你走，哪些规则只在当前项目生效。图中「回答用中文，先给结论」跨项目生效。「禁止修改 vendor」和缓存排查经验只用于当前项目。

![CYT DNA 终端截图，分区展示个人偏好、项目禁写规则和缓存经验](docs/images/dna.png)

| 想记住什么 | 输入示例 |
| --- | --- |
| 个人偏好 | `/dna add 默认用简洁中文回答` |
| 项目约定 | `/rules add project 每次修改代码后运行测试`，确认后用 `/rules save project` 保存 |
| 失败经验 | `/lessons add 缓存 => 先检查系统提示的固定前缀` |
| 可复用流程 | 出现流程建议后，用 `/workflow save release project 检查版本发布条件` 保存 |

也可以直接说「以后都用中文回答」。看到候选规则后，用左右方向键选择保存范围，按 <kbd>Enter</kbd> 确认。

<details>
<summary><strong>CYT DNA、失败记忆与语义检索</strong></summary>

`/dna` 按个人和项目分别展示偏好、规则、重复次数与可复用流程。用 `/dna add 默认用简洁中文回答` 直接保存个人习惯。用 `/dna show 编号` 查看来源，`/dna edit 编号 新内容` 修改，`/dna disable 编号` 停用，`/dna enable 编号` 启用，`/dna delete 编号` 删除。`/dna export` 和 `/dna import JSON` 沿用个人档案的迁移格式。

`/lessons add 缓存 => 先检查系统提示的固定前缀` 保存项目经验。提问包含关键词时，CYT 会显示提醒并将经验作为参考追加到本轮消息。旧失败规则按词匹配。主会话内置工具失败后，`/lessons save 解决办法` 可把最近失败的工具名与解决办法关联，再次调用时终端会显示提醒。候选仅在内存中保存工具名。用 `/lessons` 查看记录，`/lessons search 缓存` 搜索。关闭自动记忆后停止自动提醒与候选记录，已加入历史的内容仍随会话保留。`/dna`、`/lessons` 和 `/parallel` 仅供普通模式使用。

`/dna` 会从已有任务中找出反复出现的常见要求并显示冲突和偏好变化，用户确认后才生效。`/lessons` 关联同一任务后续成功记录并分析常见错误。`/lessons find 问题描述` 将问题和已启用的经验发送给所选模型进行语义检索，按模型用量计费。

</details>

<details>
<summary><strong>规则管理、导入导出与写入限制</strong></summary>

输入“以后都用中文回答”或“这个项目禁止修改 db 目录”后，终端会显示候选规则。用左右方向键选择仅本次、保存到项目、保存到个人或忽略，再按 Enter。候选只保存在当前进程中。确认后，规则会在后续请求中生效。已有对话仍可能包含原始要求。

| 命令 | 行为 |
| --- | --- |
| `/rules`、`/rules show 编号` | 查看状态、原始来源、作用域和重复次数 |
| `/rules add project 每次修改代码后运行测试` | 提出一条候选规则 |
| `/rules save project`、`/rules save personal` | 确认规则，作用于项目或所有项目 |
| `/rules once`、`/rules ignore` | 丢弃候选，不写入档案 |
| `/rules create personal 默认用中文回答` | 直接创建已确认规则，可用于单次命令 |
| `/rules edit 编号 新内容`、`/rules disable 编号`、`/rules enable 编号`、`/rules delete 编号` | 修改、停用、启用或删除 |
| `/stats` | 查看重复纠正率、各类请求完成次数、平均耗时、用量、缓存命中率和费用 |
| `/profile`、`/profile export`、`/profile import JSON` | 查看目录、导出个人档案、合并个人规则和技能。导入规则默认停用 |

`CYT_HOME` 默认指向 `~/.cyt`，个人档案为 `profile.json`。项目档案和统计按工作区真实路径的哈希分别放在 `projects/` 下，避免对新克隆的项目自动信任其中的指令。项目文件记忆继续保存在 `.harness-memory/`。档案、使用记录和检查点保存在本地明文文件中。导入导出仅包含个人规则与技能，跨设备迁移需要手动传输。

偏好和失败经验作为提示使用。明确的“禁止修改 db 目录”约束 `writeFile` 和 `editFile`，不约束外部脚本或 MCP 服务。确认“每次修改代码后运行测试”后，每次文件工具写入成功都会触发 `executeCommand`。须在 `HARNESS_COMMANDS` 中授权唯一的测试命令，如 `[["node","--test"]]`。测试失败时报告错误，写入仍然保留。重复纠正率统计同一作用域中去除空格和常用标点后重复的已记录要求，不能衡量语义相近的纠正或任务质量。

</details>

<details>
<summary><strong>可复用流程</strong></summary>

主 Agent 成功结束且有至少两次符合条件的工具调用时，会提议保存流程。`/workflow` 可查看工具顺序和说明。`/workflow save release project 检查版本发布条件` 保存后可用 `/release 本次目标` 调用，`/workflow ignore` 放弃候选。保存时可将 `project` 改为 `personal`。流程只保留通用步骤，参数由模型根据本次目标决定，所有工具继续经过权限检查。工作区已有同名技能优先。

</details>

## 使用手册

[交互终端](#交互终端) · [任务回顾](#运行中补充要求与回顾任务) · [模型选择](#模型选择) · [权限与工具](#权限与工具) · [恢复与项目数据](#恢复与项目数据) · [开发与发布](#开发与发布)

### 交互终端

<details>
<summary><strong>输入、快捷键、审批与中断</strong></summary>

在终端运行 `npm start`。输入 `/` 按命令名或中文用途检索，如 `/计算`。用 `↑ ↓` 选择、`Tab` 补全，`Esc` 收起。`/model `、`/todo ` 等命令后输入空格可以浏览子命令。选择带参数的命令后补全参数，再按 Enter 执行。

- 输入 `@` 选择工作区文件或进入子目录。选择只插入路径，目录列表与后续读取分别经过权限检查。`/read @` 可选择文件并在本地查看。
- `Ctrl+R` 搜索会话历史，Enter 回填，Esc 返回原草稿。`Ctrl+J` 换行，`Ctrl+U` 清空，`Ctrl+A / E` 到行首或末尾。
- `Ctrl+T` 或 `/tasks` 展开任务进度与队友，可用 PgUp、PgDn 翻页。主会话生成期间按 Enter 可提交补充要求。
- `/help` 查看操作，`/exit` 或 `Ctrl+D` 退出。`CYT_REDUCED_MOTION=1` 关闭波形动画。

普通问答会逐段显示。交付任务默认显示当前步骤、执行中的工具、审批、错误和最终结果，成功的工具调用汇总为计数。设置 `HARNESS_VERBOSE=1` 可查看逐次工具回执、待验收草稿和缓存详情。审批框默认拒绝，`Y` 允许一次，`N` 或 `Esc` 拒绝。定点编辑可查看增删行，长内容用 `PgUp` 和 `PgDn` 翻页。运行中按 `Esc` 或 `Ctrl+C` 可中断模型请求，已执行的工具操作仍然有效。

</details>

<details>
<summary><strong>状态栏、缓存命中率与流式输出</strong></summary>

状态栏显示当前模型、累计用量、缓存命中率和最近一次请求的消息字节数相对压缩触发线的比例。缓存命中率按有缓存统计的请求计算，用累计命中输入 Token 除以这些请求的累计输入 Token。详细模式在每次回答下方列出本次命中和未命中数量。兼容接口默认请求流式用量，不支持 `stream_options` 的服务可设 `HARNESS_STREAM_USAGE=0`。状态栏只累计前台模型的用量，未提供用量时显示 `—`。不支持流式响应的服务可设置 `HARNESS_STREAM=0`。单次参数和管道模式保留纯文本输出。程序调用可用 `ask(input, { stream: true, onEvent })` 接收流式文本、工具状态、用量和运行通知。

</details>

<details>
<summary><strong>本地命令</strong></summary>

| 命令 | 用途 |
| --- | --- |
| `/calc 12 * 3`、`/time Asia/Shanghai` | 计算和查询时间 |
| `/ls`、`/read notes.txt` | 浏览工作区和读取文件 |
| `/write notes.txt 正文`、`/append notes.txt 补充`、`/overwrite notes.txt 新正文` | 新建、追加和显式覆盖，含空格的文件名加双引号 |
| `/exec python3 "my script.py"` | 在工作区执行命令，支持带空格的参数 |
| `/search TypeScript 官方文档` | 用 Bing 搜索网页，返回标题、来源和摘要 |
| `/fetch https://example.com` | 提取静态网页标题和正文，不执行页面脚本 |
| `/http HEAD https://example.com` | 请求 HTTP API，默认 GET，支持 HEAD、POST、PUT、PATCH、DELETE，网址后可附 JSON 请求体 |
| `/grep buildTool` | 逐行搜索工作区，返回文件路径、行号和原文 |
| `/permissions`、`/permissions auto`、`/permissions strict`、`/permissions trusted` | 查看或切换本次会话的命令权限 |
| `/todo`、`/todo add 内容`、`/todo start 1`、`/todo done 1`、`/todo clear` | 查看和编辑会话清单 |
| `/skills`、`/skill 技能名` | 查看目录和指定正文 |
| `/memory save 标题 原文`、`/memory search 关键词`、`/memory read 编号` | 保存、搜索和读取记忆 |
| `/agent 任务说明` | 调用模型执行一次独立委派，只返回结论 |
| `/exit` | 退出交互模式并关闭运行时 |

</details>

### 运行中补充要求与回顾任务

在交互终端按 <kbd>Ctrl+L</kbd> 打开时间轴。用左右键切换任务，上下键选择步骤。

| 按键 | 操作 | 对文件的影响 |
| --- | --- | --- |
| <kbd>v</kbd> | 回放已记录的事件 | 保留当前文件 |
| <kbd>b</kbd> | 从 ◆ 标记处接续对话和待办 | 保留当前文件 |
| <kbd>r</kbd> | 回退已记录的文件改动 | 核对文件内容后逐项恢复 |

回退覆盖主工作区内已记录的文本改动。前后台命令会对比执行前后的可读 UTF-8 文本，记录新增、修改和删除，失败或取消也会核对。后台命令在任务结束后写入时，旧任务回到待验证。快照无法区分同时发生的外部编辑，回退前请核对预览。发现目标文件又有变化时停止，跨文件恢复中断可能只完成一部分。

快照排除隐藏项、依赖和构建目录、链接、二进制、识别出的凭据与未授权读取的文件。目录结构、权限、Git 暂存区、独立工作区和外部服务操作无法通过这份记录恢复。

<details>
<summary><strong>随时插嘴、任务时间轴与 AI 黑匣子</strong></summary>

普通文本任务运行期间，在输入框写下补充要求并按 Enter。CYT 请求取消当前模型调用与支持取消的工具，带着待核对操作重新规划。Ctrl+P 暂停或继续。已完成的操作保留，无取消能力的外部进程可能继续执行。需要停止时按 Esc，尚未接收的文字会回到输入框。审批时先处理授权，命令与切换私密模式的请求请单独提交。

**`/timeline`**　按时间列出自动保存的任务。用 `/timeline run-编号` 展开事件，复制其中的 `/timeline run-编号 步骤号` 在交互会话中从完整工具轮接续。恢复对应对话和待办，保留磁盘现状。按 Ctrl+L 打开时间轴，左右选任务、上下选步骤、v 回放、b 接续、r 回退文件。`/timeline rewind run-编号 步骤号` 会核对原文，`/timeline compare 编号A 编号B` 比较两次任务的文件结果。压缩后的旧步骤可能只有事件摘要。

**`/blackbox`**　查最近任务的模型请求、工具状态、写入、补充要求、耗时与用量。可加 run-编号。`/blackbox replay run-编号 1 4` 从第一个事件开始四倍速播放，包含工具参数与回执，Esc 停止。`/blackbox retry run-编号 [工具轮步骤]` 经确认后从该轮重新规划。

以上历史视图只读取当前项目、模式与工具权限对应的主会话自动进度。新记录包含文件工具和命令执行期间在主工作区观察到的逐次文本差异，可能包含旧代码。清理自动进度会移除相应历史。旧版进度没有详细事件与差异。

</details>

<details>
<summary><strong>每日开工简报、文件回忆与 ASCII 终端伙伴</strong></summary>

启动时只简要提示未完成任务、待核对操作和 Git 改动。`CYT_GIT_BRIEF=0` 可关闭启动时的 Git 检查。输入 `/brief` 查看开工简报、工作区状态、近期提交和当前提交的 GitHub Actions，后者需要已登录的 GitHub CLI。

**`/echo src/cli.ts`**　查看该文件关联的历史任务、共同修改文件及恢复入口。在仓库中还会读取 Git 提交说明，按导入名列出潜在受影响文件。省略路径可列出文件和出现次数。

**`/buddy on`**　开启随思考、工具、审批、完成和报错变化的 ASCII 伙伴。默认关闭，`/buddy off` 关闭，跨项目记住设置。`/buddy name 小米` 改名，`/buddy style cat|bot|owl` 切换外观，`/buddy pet` 摸头。普通主会话完成任务后升级，CYT_REDUCED_MOTION=1 关闭动画。

</details>

<details>
<summary><strong>工作胶囊的预览、接续与文件合并</strong></summary>

用 `/pack 登录重构` 将最近请求的目标、补充要求、结论、待核对操作、验证记录和文件差异写入工作区的 `登录重构.cyt`。仅新建文件。包含已保留的用户与助手纯文本对话、待办、文件修改前后全文。工具原始输出不打包。常见凭据格式会触发拒绝，但检测无法识别所有敏感内容，分享前请检查明文文件。

在目标项目中放入胶囊，用 `/unpack 登录重构` 预览。在交互终端用 `/unpack 登录重构 --continue` 将内容作为参考加入对话，下一次提问会将其发送给当前模型。`--continue` 保留文件与待办。`/unpack 登录重构 --apply` 经确认后合并文件、恢复待办并带入历史参考。行级冲突在写入前阻止应用，执行中出错可能已写入部分文件。私密模式禁用打包与接续。已导出的文件由用户管理，清理自动进度时保留。

</details>

### 模型选择

模型请求因临时断线、响应流中断或部分服务错误而失败时，CYT 会显示进度并最多重试两次。重试只针对中断的模型请求，未完成的工具调用会被丢弃。等待期间可以取消。重试可能产生模型费用，网络中断时服务商可能没有返回用量。

默认使用 DeepSeek 官方接口。`AI_MODEL` 指定模型，`AI_FALLBACK_MODEL` 指定同一服务过载时的备用模型。对默认模型路由，`AI_RECOVERY_MODEL` 可指定同一服务的独立审查、重复失败诊断和边界用例模型。未设置时使用当前模型。用 `/model` 查看可选模型，`/stats` 查看用量和费用。

普通模式下切换服务会把同一会话的历史发送给新服务。`/model private` 需要事先配置本地模型。

<details>
<summary><strong>自动路由、模型别名、价格与私密模式</strong></summary>

自动选模型时，CYT 从最新记录往前查找同类请求。遇到损坏的用量记录会提示并跳过，保留原文。用 `/stats` 查看 `usage.jsonl` 中的损坏行号，统计只计入有效记录。

`/model` 查看已配置别名，`/model auto` 按关键词选择模型。分类、摘要和翻译倾向 `economy`，设计、推理和审查倾向 `quality`。“继续”“按这个”等无新分类的追问会沿用上一次成功的 quality 或 economy 路由。缺少对应配置时使用默认模型，同类连续两次失败后尝试其他已配置模型。可用 `/model economy`、`/model quality` 或 `/model custom 别名` 固定选择。`CYT_MODE` 和 `CYT_MODEL` 指定启动模式和自定义别名。

`CYT_MODELS` 接受 JSON。例如下面配置本机服务和一个兼容地址。`keyEnv` 指向密钥环境变量。`input` 和 `output` 是每百万输入和输出 token 的人民币单价，需根据服务商价格填写。可选 `cachedInput` 指定每百万缓存命中输入 Token 的人民币单价。缺少缓存单价或命中数据时按普通输入单价估算。预算和统计都计入主请求的截断重试，缺少输入或输出价格时显示未计价。项目的 `usage.jsonl` 按请求保存模型、系统指令与工具定义的哈希、压缩标记和用量。`/stats` 按模型别名和任务类别汇总，缺失缓存统计显示 —，真实零命中显示 0.0%。

```json
{
  "private": {"model":"local-model","baseURL":"http://127.0.0.1:11434/v1"},
  "quality": {"model":"review-model","baseURL":"https://example.org/v1","keyEnv":"REVIEW_API_KEY"}
}
```

`/model private` 和含“敏感”“仅本地”“隐私”“私密”的请求使用独立会话，只允许回环地址，禁止重定向和远程备用模型，关闭自动记忆、团队、MCP 和命令工具。没有本地配置会报错。关键词识别无法判定所有敏感内容。普通模式下切换服务会向所选服务发送同一会话的历史。隐私模式仅限制本次请求，之前启动的后台工作仍会继续。

</details>

<details>
<summary><strong>单次提问、轮数、预算与重试</strong></summary>

单次提问用 `npm start -- "请计算 84 除以 4"`，也可以通过标准输入传入文本。回答写入标准输出，错误写入标准错误。

每次提问默认 100 轮。在 `.env` 设置 `HARNESS_MAX_STEPS=100`，重启后生效。代码调用可传 `maxSteps`。一次模型回复可包含多次工具调用。交互模式到限后按 Y 保留消息和工具结果，再运行最多同样的轮数，按 N 停止。非交互模式到限时报错。

`HARNESS_MAX_STALE_STEPS=5` 表示首次结果后连续 4 轮只看到过去出现过的工具、参数及结果组合时暂停，可选择继续。设为 0 关闭。

可选 `HARNESS_MAX_TOKENS` 和 `HARNESS_MAX_COST_CNY` 控制单次 Agent 运行的累计输入输出 Token 和估算人民币费用。费用依赖 `CYT_MODELS` 的每百万 Token 输入输出单价。同一任务的主 Agent、摘要、子任务、队友和平行方案共享预算，各自的轮次独立。计入截断重试，在同次调用内追加轮数不会重置预算。跨进程恢复会重新计费。用量在响应后获得，因此最后一次请求可能超出预算，达到预算后不再发起下一轮。输出截断时仅为当前步骤临时提高输出上限，下一轮恢复为 8192。截断的工具调用不会执行。请求超限会尝试紧急压缩。429 和 529 触发退避重试，连续三次 529 时可切换备用模型。

</details>

### 权限与工具

`HARNESS_WORKSPACE` 指定已有工作区。只读文件工具可查看根目录的 `.github`、`.gitlab`、`.circleci` 及 `.gitignore`、`.editorconfig` 等项目配置。配置目录中识别出的凭据路径、其他隐藏项、绝对路径、上级目录和链接仍受限。写入工具禁止修改隐藏项。`editFile` 要求原文唯一匹配，`glob` 支持相对模式。

本机执行的命令拥有当前用户的权限，可以访问工作区外的文件。用 `/permissions` 检查当前策略。

<details>
<summary><strong>命令权限、审批、Docker 与工具钩子</strong></summary>

`/exec`、模型工具 `executeCommand` 和后台工具 `backgroundRun` 都通过权限 Hook 检查。运行 `/permissions` 查看命令策略。用 `HARNESS_COMMAND_MODE` 设置启动模式。已设置 `HARNESS_COMMANDS` 且未指定模式的项目继续使用 strict，其他项目默认使用 auto。

| 模式 | 行为 |
|---|---|
| `auto` | 自动运行 Node 版本查询，macOS 和 Linux 还支持工作区内的 `ls`、`pwd`、只读 `find` 及常用 `git status` 参数。其他命令需要预授权或交互确认。 |
| `strict` | 命令和每个参数都要匹配白名单，默认仅有 `node --version`。 |
| `trusted` | 在 auto 基础上，自动运行工作区内的单个 Node 或 Python 脚本，以及常用测试、构建、lint 和类型检查。只在信任项目代码时使用。 |

例如 `HARNESS_COMMANDS=[["node","--version"],["node","--check","demo.js"]]` 在 strict 下替换白名单，在 auto 和 trusted 下提供预授权。审批界面按 Y 允许一次、N 拒绝。显示 A 时，按 A 可授权同一工作区和执行者在本次会话中通过同一工具重复运行相同命令与参数。授权按命令匹配，脚本内容可能改变。切换模式或重启清空会话授权。无交互终端时需要审批的命令会报错。工具禁用和强制询问仍然有效。

命令使用工作区作为当前目录，普通命令只继承 PATH 和 SystemRoot。简报的固定 gh run list 查询还会使用本机 HOME 和 GH_CONFIG_DIR 定位已登录配置。本机进程拥有当前用户权限，能访问工作区外的文件。`/exec` 不自动解释管道、重定向或变量。需要 Shell 时显式传入脚本，例如 `/exec sh -c "pwd && ls"`。前台异步执行，可按 Esc 中断，默认超时 60 秒。`HARNESS_COMMAND_TIMEOUT_MS` 以毫秒为单位，设为 0 可关闭超时。代码调用 `runCommand` 或 `dispatchTool` 执行前台命令时请使用 `await`。

在 auto 或 trusted 下，设置 `HARNESS_BUILD_IMAGE` 为本地已有的可信 Linux 镜像，可将 `node --test` 和 npm、pnpm、yarn、bun 的 `test`、`run test`、`run build`、`run lint`、`run typecheck` 放进断网 Docker 容器。镜像需提供 sh、cp 和构建工具。容器以只读方式挂载整个工作区（含隐藏文件），复制到临时目录运行，退出后丢弃构建产物。配置后容器启动失败会报错。未配置时 auto 对未预授权的构建请求本机执行确认。

`HARNESS_ALLOWED_TOOLS` 使用逗号分隔工具名，留空拒绝全部，未设置时允许可用工具。交互模式默认对模型的覆盖写入、定点编辑、工作树操作和连接 MCP 请求确认。直接输入 `/overwrite` 表示明确覆盖。`HARNESS_ASK_TOOLS` 覆盖默认确认规则，填入每次都需要确认的工具名，留空关闭额外询问。命令权限策略仍生效。

每个工具由 `buildTool()` 创建，`getAllBaseTools()` 汇总内置工具，`dispatchTool()` 统一执行。`registerHook` 支持 `userPromptSubmit`、`beforeToolUse`、`postToolUse`、`stop`，按注册顺序执行，支持异步返回。返回 `true` 放行，拒绝或异常中止流程。执行后钩子无法撤销已完成的操作。`permission` 可按参数返回 `allow`、`deny` 或 `ask`，`approve` 处理询问。白名单拒绝优先。

</details>

<details>
<summary><strong>可选插件 · 操作 Mac 应用</strong></summary>

桌面插件随包提供，默认关闭。关闭时不会加载桌面实现，工具列表、菜单和模型提示均不包含桌面操作。设置 `HARNESS_TOOL_DISCOVERY=0` 或把工具加入白名单也不会打开插件。只接受随包注册的插件名，未知名称会报错。

```sh
HARNESS_PLUGINS=desktop npm start
```

已安装命令行工具时用 `HARNESS_PLUGINS=desktop cyt`。SDK 同样读取启动环境。删除该配置并重启即可关闭。关闭后原有项目授权仍会保留，如需撤销，先在开启插件的会话执行 `/permissions reset-desktop`。

在装有 Swift 的 macOS 上，启用插件后输入 `/desktop status`。如果缺少 Swift，可安装 Xcode Command Line Tools。查看窗口和操作控件需要在「系统设置 → 隐私与安全性 → 辅助功能」中允许启动 CYT 的终端，重新启动后复查 `accessibility`。

可直接说「打开计算器，查看按钮，计算 12 加 3」。模型会调用 `desktopControl`。也可以在交互终端逐步操作。

| 命令 | 作用 |
|---|---|
| `/desktop list` | 列出运行应用和 Bundle ID |
| `/desktop open com.apple.calculator` | 打开或激活计算器 |
| `/desktop inspect com.apple.calculator` | 查看应用第一个窗口的控件和支持的动作 |
| `/desktop click com.apple.calculator <target>` | 将占位符换为上一步返回的按钮标识 |
| `/desktop setText com.apple.TextEdit <target> "你好 CYT"` | 替换支持写入的文本框的全部内容 |

首次操作应用时，按 Y 允许一次，按 A 始终允许，按 N 或 Esc 拒绝。始终允许在本项目中跨会话生效，按请求中的应用名或 Bundle ID 精确匹配，涵盖打开、查看、点击和替换文字。列出运行应用需要单独授权。用 `/permissions desktop` 查看授权，`/permissions reset-desktop` 清除当前项目的桌面授权。显式将 desktopControl 加入 HARNESS_ASK_TOOLS 时仍逐次询问。私密模式禁用桌面工具。模型调用时，应用列表、窗口标题和控件标签可能发送至当前模型。输入的命令会进入会话记录，请勿填写密码。工具跳过系统标记的安全输入框，支持的控件取决于应用提供的辅助功能信息。界面变化后请重新查看。点击仅代表系统接受了操作，实际结果以更新后的界面为准。

</details>

<details>
<summary><strong>联网与文件搜索</strong></summary>

普通会话中，模型可按需使用 `webSearch`、`webFetch`、`httpRequest`，默认在请求前显示审批。直接输入查询命令可执行读取。通过 `HARNESS_ASK_TOOLS` 自定义强制询问列表时，请包含希望逐次确认的工具。POST、PUT、PATCH、DELETE 始终需要单次确认。私密模式禁用三个联网工具。搜索词会发送给 Bing 的 RSS 接口，无需单独配置密钥。

联网工具仅支持公网 HTTP 和 HTTPS，不接受含账号密码的网址。读取请求最多跟随 5 次重定向，每次重新检查目标，写请求不跟随重定向。单次请求总时限 20 秒，响应上限 4 MiB，超限报错。API 工具返回状态码、ok、内容类型和文本正文。交互命令会进入会话记录，请勿在参数中填写凭证。

`searchFiles` 在私密模式也可用。默认忽略大小写，按字面匹配 UTF-8 文件，跳过受保护的隐藏项、符号链接、二进制文件和 node_modules。模型可选用 `caseSensitive` 和相对路径 `pattern`。显式给出模式时也会搜索匹配的依赖文件。

</details>

### 恢复与项目数据

用 `/resume auto` 接着上次的对话继续。用 `/data` 查看本地存储位置和用量。档案、任务记录和工作胶囊以明文保存，分享前请检查内容。

<details>
<summary><strong>检查点、自动保存与数据清理</strong></summary>

手动恢复中断后，可再次执行同一条 `/checkpoint restore 名称`。CYT 会跳过已恢复的文件和已删除的新文件，只列出剩余差异供确认。遇到与原文和记录结果都不一致的文件时，会先报告冲突。全部文件处理成功后才切换对话和待办。

`/checkpoint before` 保存会话、待办和任务编号，随后在当前进程中跟踪主工作区的文件写入和编辑。`/checkpoint show before` 查看关联文件。`/resume before` 仅恢复会话，`/checkpoint restore before` 需要确认后才恢复文件，检查点之后新建的文件会被删除。发现外部改动时停止。文件逐项恢复，不提供跨文件事务。命令快照范围外的改动、独立工作树和远程操作需要另行核对。`Esc` 可中断当前请求，随后输入新的指令接管任务。

主会话默认在本地按提问保存进度，含对话、工具结果和待办。普通与私密进度分开，设置 `HARNESS_AUTOSAVE=0` 关闭。用 `/checkpoint show auto` 查看最近进度，交互模式输入 `/resume auto` 恢复对话，或直接运行 `cyt resume "继续完成待办"`。旧版已存在名为 auto 的手动检查点时，使用启动提示给出的 run- 编号恢复自动进度。自动进度列出文件工具和命令快照记录的文本变更。中断时未取得完整回执的操作会标注待核对，恢复对话本身不会重新执行。需要手动指定文件恢复点时，请在改动前创建检查点。

`/data` 显示当前项目的存储位置和用量。`/data retain 30` 在后续启动时清理超过 30 天的自动进度和长输出，0 表示长期保留。清除长输出后，历史中的相应编号无法取回。用 `/data clear auto` 预览范围，在末尾加 `--confirm` 永久删除。还支持 manual、memory 和 results。私密模式只管理该模式下的检查点。

</details>

<details>
<summary><strong>会话、技能、上下文压缩与记忆</strong></summary>

在 `skills/<技能名>/SKILL.md` 使用两行 `---` 包围的 YAML 头，填写与目录名一致的 `name` 及 `description`。目录名使用小写字母、数字和连字符。每轮刷新技能目录和可用工具，按需加载正文。提示片段来自 [.harness/prompts.yaml](.harness/prompts.yaml)，可用 `HARNESS_PROMPT_FILE` 指定其他配置。缓存仅存静态片段，动态内容在运行时组装。工具定义、技能目录和 MCP 服务按名称排序。每次用户提问召回一次记忆，变化的召回结果、待办提醒和运行通知追加到消息尾部，随会话进入检查点。技能正文在本次提问结束时替换为按需加载标记。

- `HARNESS_CONTEXT_BYTES` 默认 65536，按消息的 UTF-8 字节数触发去重、整轮裁剪、缩短旧输出和必要的模型摘要。设为 0 关闭。也可让模型调用 `compact`。
- 可选 `HARNESS_CONTEXT_TOKENS` 或 `ask` 的 `contextTokens` 指定模型窗口。预留 8192 个输出 Token，首轮按每 Token 约 3 个 UTF-8 字节估算系统提示、工具定义和消息，后续工具轮按模型报告的输入量校准。显式设置字节阈值时取更早的触发线。达到可用空间 70% 时，有 resultRead 权限且分段已开启的工具结果按最多 8192 字节分段。超过 85% 时优先本地压缩，目标为 55%，保护首轮与最近两轮。仅在仍超出触发线且有可折叠内容时调用摘要模型。字节模式以设定阈值作为 85% 触发线。
- `HARNESS_RESULT_BYTES` 默认 16384，超长工具结果保存在项目档案下的 `.harness-state/`，没有档案的调用保存在工作区 `.harness-state/`，可用 `resultRead` 分段读取。设为 0 关闭。限制工具时应给需要长结果的任务开放 `resultRead`。
- `.harness-memory/` 保存索引和原文。自动召回按标题关键词和偏好排序，最多传入 20 条索引和一条相关正文的前 1024 个字符。明确的长期偏好需确认后保存，每 10 次提问整理一次旧偏好记忆。`HARNESS_AUTO_MEMORY=0` 关闭自动召回和偏好处理。`HARNESS_ARCHIVE_MEMORY=0` 单独关闭压缩时的工具记录归档。
- 工具输出和召回内容会发送给配置的模型。记忆和状态文件保存在本地，使用明文存储。一次性子 Agent 使用独立会话，无记忆工具和再次委派权限。

</details>

## 开发与发布

| 命令 | 用途 |
| --- | --- |
| `npm run build` | 编译 TypeScript |
| `npm test` | 编译并运行测试，每条用例独立计时 60 秒 |
| `npm run check:secrets` | 检查常见密钥格式 |
| `npm run verify:package` | 生成安装包和校验和，验证独立安装 |

<details>
<summary><strong>持续运行、任务协作与 MCP</strong></summary>

交互命令行自动创建 `Runtime`。程序调用时可显式共享同一个实例和会话，使用结束后关闭。工作区或工具白名单变化时需要独立会话。

```js
import { ask, Runtime, createSession } from './dist/index.js';

const runtime = new Runtime();
const session = createSession();
try {
  console.log(await ask('创建任务 A 和依赖它的 B', { runtime, session }));
  console.log(await ask('列出任务及其依赖', { runtime, session }));
} finally {
  await runtime.close();
}
```

- `taskCreate`、`taskList`、`taskClaim`、`taskComplete` 和 `taskRelease` 管理 SQLite 持久任务。依赖完成后可原子领取。中断后可由主 Agent 释放未完成的任务，再重新认领。
- `teamSpawn` 启动常驻队友。`teamList` 查看状态，`teamSend` 投递消息。`teamRequest` 和 `teamReply` 用 `request_id` 关联计划审批与关机回复。空闲时默认每 5 秒先查收件箱，再领取可用任务，60 秒无工作后关闭。邮箱与队友仅在当前运行时有效。
- `taskWorktree` 可在已有提交的 Git 仓库根目录执行 `bind`、`keep`、`remove` 和 `events`。绑定会从 HEAD 创建 `codex/task-<id>` 分支，任务目录位于 `.harness-state/task-<id>`。领取后从下一轮开始切换工作区。移除时 Git 会拒绝未清理的改动，分支保留。
- `backgroundRun` 异步运行允许的命令，`backgroundStatus` 查询完整输出。`cronCreate`、`cronList` 和 `cronDelete` 管理本机时区五段 cron 提醒。`persistent=true` 可跨重启保存，错过多次时合并为一次通知。交互模式空闲时显示通知并加入会话，模型运行中在下一轮读取。单次调用退出时关闭队友、后台进程和连接。
- `HARNESS_MCP_SERVERS` 接受 JSON，如 `{"math":{"command":"node","args":["test-support/mcp-server.mjs"]}}`，也可用 `{"service":{"url":"https://example.org/mcp"}}` 配置 Streamable HTTP。只配置可信服务，stdio 会启动指定程序。模型可先加载 `mcpConnect` 并连接服务，再按需加载 `mcp__math__square` 等工具。设置白名单时连接工具和远程工具都需要授权。

</details>

<details>
<summary><strong>测试与真实模型验收</strong></summary>

`npm test` 编译并运行测试，每条用例独立计时 60 秒。开发测试需要可执行的 `python3`、`pytest`（8.x）和 Go 1.21 以上版本。CI 会安装这些依赖。新增测试从 `test-support/case.mjs` 导入 `test`，同一文件中的用例各自拥有完整的执行时间。模型协议使用本地响应样本，命令、临时 Git 仓库、SQLite 和 stdio MCP 服务实际运行。

`/stats` 汇总主请求、摘要、子任务和后台队友已返回的用量。常驻队友计入创建它的提问，后台回执到账后更新。已发出的并发请求可能使最终用量超过预算。真实模型验收在构建后手动运行 `node --env-file-if-exists=.env scripts/evaluate.mjs`，会消耗所配置模型的额度。默认运行 7 个临时项目，完整任务集共 106 项，支持分组、固定抽样、按编号复跑和费用预算。另有 [10 项开源源码任务和 6 项压力场景](docs/repositories.md)。详见[评测说明](docs/evaluation.md)、[实测结果](docs/evaluation-results.md)与[三轮发布验收](docs/evaluation-gate.md)。

</details>

<details>
<summary><strong>版本管理与内测发布</strong></summary>

在功能分支上提交改动，使用 `feat:`、`fix:`、`test:` 等前缀。向 main 提交 PR 后，GitHub Actions 在 Ubuntu 和 macOS 的 Node.js 22、24 上执行密钥检查、构建、单元测试和独立安装验证。

本地用 `npm run check:secrets` 检查常见密钥格式，用 `npm run verify:package` 生成并验证 `release/` 下的内测包和校验和。发布前更新 [CHANGELOG.md](CHANGELOG.md)，合并到 main 后在干净的 main 上执行 `npm version prerelease --preid=beta` 和 `git push origin main --follow-tags`。标签必须与包版本一致。标签工作流重新执行四组检查，通过后将已验证的 Ubuntu Node.js 24 安装包和校验和附到 GitHub Release。带预发布后缀的版本标记为 Pre-release。正式标签还会使用安装包运行默认与增强配置的真实模型验收，共 656 项，使用 GitHub Actions 中的 `DEEPSEEK_API_KEY`，会消耗模型额度。证据缺失或任一配置未达标都会阻止发布。

</details>

[更新日志](CHANGELOG.md) · [回到快速开始 ↑](#源码启动)
