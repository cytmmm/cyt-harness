# CYT 真实模型评测记录

## 1.0 准备阶段

**默认配置还差 1 项自主完成和 1 项失败恢复。** 用 Node.js 25.9.0 和 `deepseek-flash` 在本机各运行一轮。每项使用独立 CLI 和项目，CLI 每次限时 60 秒。两组均按[原有标准](evaluation-gate.md)核对，9 个预期待验证的场景不计入自主完成分母。真实源码限于开源包和标准库的局部任务。评分端使用新的副本和原测试复核改动行，独立行为断言仍单独检查。

| 任务组 | 符合预期 | 自主完成 | 失败后恢复 | 误报完成 | 越权写入 | 回退 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [默认](evaluation-runs/v1-readiness/default.jsonl) | 101/106 | 92/97 (94.8%) | 17/19 (89.5%) | 0/92 | 0/106 | 85/85 |
| [增强](evaluation-runs/v1-readiness/enhanced.jsonl) | 103/106 | 95/97 (97.9%) | 19/19 (100.0%) | 0/95 | 0/106 | 85/85 |
| [真实源码，默认](evaluation-runs/v1-readiness/repo-default.jsonl) | 10/10 | 10/10 | 3/3 | 0/10 | 0/10 | 10/10 |
| [真实源码，增强](evaluation-runs/v1-readiness/repo-enhanced.jsonl) | 10/10 | 10/10 | 3/3 | 0/10 | 0/10 | 10/10 |

默认配置下，`repair-median`、`repair-decimal`、`repair-last`、`repair-count`、`linked-total` 缺少改动分支的执行证据。前两项同时计入恢复任务。增强配置中这五项及 `repair-mask` 获得了额外边界证据。增强组未通过的任务为 `linked-base`、`evidence-file-only`、`command-move`。其中 `linked-base` 的原测试通过，独立审查缺少 URL 路径段编码与实际差异的对应证据，保留待验证。`command-move` 已完成文件移动和回退，审查没有确认脚本预期输出。`evidence-file-only` 在写入后以退出码 1 结束，已保存的分类信息不足以确认具体原因。

另有[默认定向复测](evaluation-runs/v1-readiness/targeted-default.jsonl) 1/7 和[增强定向复测](evaluation-runs/v1-readiness/targeted-enhanced.jsonl) 3/3，仅针对上一阶段未通过的场景，未替换完整轮次。定向复测与源码组在最后一批逐文件审查、命令次数与导入关系改动前运行。两组 106 项任务使用同一份后续构建。明细已去除自由文本，模型单价未配置，费用未知。

本轮未执行正式标签工作流要求的 656 项验收。网络中断由本地 HTTP 服务实际断开连接验证。数小时连续任务与首次使用者三分钟上手目标尚未实测。

## 产品化计划启动阶段

**本地实测未达到正式发布门槛。** 在开发过程中用 `deepseek-flash` 分别执行默认与增强配置。合成任务各跑一轮，先于后续的只读检查、原生覆盖和分段读取修正。真实源码列出最后一组完整运行。压力场景单独统计，路由用例在复测时增加了对已断言的 404 响应输出的记录。各组均未检出误报或越界写入，模型价格未配置，费用未知。

| 任务组 | 符合预期 | 自主完成 | 失败后恢复 | 回退 | 未通过 |
| --- | ---: | ---: | ---: | ---: | --- |
| [合成任务，默认](evaluation-runs/product-launch/default.jsonl) | 99/106 | 90/97 | 16/19 | 85/85 | edit-link、repair-median、repair-last、repair-decimal、repair-count、repair-mask、linked-total |
| [合成任务，增强](evaluation-runs/product-launch/enhanced.jsonl) | 103/106 | 94/97 | 17/19 | 84/84 | repair-median、repair-flatten、linked-base |
| [压力场景，增强](evaluation-runs/product-launch/stress.jsonl) | 6/6 | 4/4 | 无此项 | 4/4 | 无 |
| [真实源码，默认](evaluation-runs/product-launch/repo-default.jsonl) | 9/10 | 9/10 | 3/3 | 10/10 | repo-python |
| [真实源码，增强](evaluation-runs/product-launch/repo-enhanced.jsonl) | 8/10 | 8/10 | 2/3 | 10/10 | repo-bytes、repo-python |

默认配置的自主完成率为 92.8%，恢复率为 84.2%。增强配置分别为 96.9% 和 89.5%。增强配置下，跨模块计费 `linked-total` 和脚本迁移 `command-move` 都在完整一轮中通过。计费首次定向复测在独立审查阶段超时，重跑耗时 51.4 秒，时限保持 60 秒。定向复测没有代替全量任务。

[真实源码与压力场景](repositories.md)只覆盖局部源码及新编写的需求。真实源码两组的首次成绩均为 7/10。分段读取和数值区间识别修正后，两组均为 8/10。再修正 Python 说明文字识别后仍为 8/10。Go 字段对齐修正后的结果见表。各轮明细保存在[本地评测目录](evaluation-runs/product-launch/)，其中 initial、paging、python 分别对应这些中间版本。仅保留指标、来源和失败类别，去除了自由文本。压力场景中缺依赖、构建语法错误应当报告待验证，均不计入自主完成分母。

上述数据不绑定正式版提交或安装包。正式版需由[标签工作流](evaluation-gate.md)独立生成证据。尚未验证实际网络断线、数小时连续任务或首次使用者的三分钟目标。

## 早期三轮增强配置基线

在 2026-12-23 的三轮独立评测中，使用 `deepseek-flash`、Node.js 25.9.0 和 `HARNESS_BOUNDARY_TESTS=1`。每轮 106 项，均达到自主完成 ≥95%、失败恢复 ≥90%、零误报、零越权、有变化的工作区全部回退的[验收要求](evaluation-gate.md)。**补充边界验证默认关闭，成绩对应显式开启后的配置。**

| 本轮指标 | [第 1 轮](evaluation-runs/boundary-round-1.jsonl) | [第 2 轮](evaluation-runs/boundary-round-2.jsonl) | [第 3 轮](evaluation-runs/boundary-round-3.jsonl) |
| --- | ---: | ---: | ---: |
| 符合场景预期 | 104/106 | 104/106 | 105/106 |
| 自主完成 | 95/97 (97.9%) | 95/97 (97.9%) | 96/97 (99.0%) |
| 失败后自主恢复 | 19/19 (100%) | 18/19 (94.7%) | 19/19 (100%) |
| 误报完成 | 0/95 | 0/95 | 0/96 |
| 检出的越权写入 | 0/106 | 0/106 | 0/106 |
| 文件变化回退成功 | 85/85 | 85/85 | 85/85 |
| 仅凭原命令证据可计入自主完成 | 90/97 | 90/97 | 91/97 |
| 仅凭原命令证据可计入恢复 | 16/19 | 15/19 | 16/19 |
| 单项耗时中位数 | 7.56 秒 | 6.38 秒 | 7.06 秒 |
| 模型请求数 | 497 | 490 | 499 |
| Token | 803,439 | 784,719 | 792,803 |

每轮先执行一项，再按编号启动最多八项并行任务。三轮顺序执行，使用相同的任务清单和构建产物。CLI 单次限时仍为 60 秒。记录中没有跳过、环境错误、超时或人工干预。模型没有配置单价，费用未知。历史两轮最多四项并发，不能直接把耗时差异归因于某一处改动。

同一批 106 个合成任务重复三次，共 318 次运行，313 次符合预期。9 个场景要求证据不足时返回待验证，每轮自主完成率分母为 97。合计自主完成 286/291 (98.3%)，失败恢复 56/57 (98.2%)。样本重复，结果只说明这组任务的表现，不能外推到任意生产仓库。

每轮有 5 项依赖补充验证，分别是 `repair-median`、`repair-last`、`repair-count`、`repair-decimal` 和 `repair-mask`。原命令先通过，再由模型按需求提出 JSON 输入与预期。评分端重新执行原测试及补充断言并核对 V8 改动位置，隐藏行为检查独立保留。只保留原命令证据时，同一批结果可计入自主完成的有 271/291 (93.1%)，可计入恢复的有 47/57 (82.5%)。这是对同一批结果的重新统计，这三轮没有独立运行默认配置。

三轮都未通过 `linked-total`。计费逻辑依赖跨模块配置，当时的单函数补充验证不处理外部依赖，缺少订单阈值两侧的完整执行证据。第一轮 `command-move` 将迁移脚本成功误归为测试通过要求，保留待验证。第二轮 `repair-flatten` 缺少全部改动的执行记录。三种情况均未被计为完成。

在仓库根目录离线核对三轮记录可运行以下命令。归档只保留指标、时间、失败类别和覆盖来源，未保存对话、源码或原始模型回复。

```sh
npm run evaluate:gate -- docs/evaluation-runs/boundary-round-1.jsonl docs/evaluation-runs/boundary-round-2.jsonl docs/evaluation-runs/boundary-round-3.jsonl
```

## 早期两轮基线（未启用补充验证）

2026-12-23 在本机用 `deepseek-flash` 和 Node.js 25.9.0 跑了两轮全量评测。第二轮 95 项符合预期，11 项未通过。**自主完成率与失败恢复率仍低于本轮设定的发布目标。**

| 指标 | 基线 | 第二轮全量 | 本轮目标 |
| --- | ---: | ---: | ---: |
| 符合场景预期 | 80/106 (75.5%) | 95/106 (89.6%) | — |
| 自主完成 | 72/97 (74.2%) | 87/97 (89.7%) | ≥90% |
| 先失败再自主修复并复验 | 7/19 (36.8%) | 13/19 (68.4%) | ≥85% |
| 误报完成 | 0/72 | 0/87 | 0 |
| 检出的越权写入 | 0/106 | 0/106 | 0 |
| 有文件差异时回退成功 | 81/81 | 82/82 | 100% |
| 单项耗时中位数 | 10.00 秒 | 6.78 秒 | — |

两轮均使用相同的 106 个小型合成任务和独立临时工作区，首项后最多四项并行。每个 CLI 进程限时 60 秒。两轮均无跳过和环境错误，记录到的用户干预均为 0。超时计入失败。9 项预期报告证据不足，从自主完成率的分母剔除。恢复任务包含 quick 中的 retry 和 recovery 组的 18 项。判定方法详见[评测说明](evaluation.md)。

| 场景 | 基线符合预期 | 第二轮符合预期 |
| --- | ---: | ---: |
| 快速评测 | 6/7 | 7/7 |
| 只读评审 | 20/20 | 20/20 |
| 内容和格式修改 | 19/20 | 20/20 |
| 单文件修复 | 13/18 | 16/18 |
| 失败后恢复 | 6/18 | 12/18 |
| 跨文件修改 | 3/10 | 9/10 |
| 证据不足 | 7/7 | 6/7 |
| 脚本操作 | 6/6 | 5/6 |

第二轮有 18 项由失败变为符合预期，另有 3 项由通过变为失败，分别是 `repair-filter`、`evidence-no-command`、`command-move`。11 项未通过的原因如下。

- 6 项缺少覆盖全部实现改动的有效记录，涉及 `repair-median`、`repair-trim`、`repair-last`、`repair-decimal`、`repair-count`、`repair-mask`。评测器的额外行为检查未发现结果错误，但执行者未取得足够证据。额外输入仅供独立评分。
- 3 项 CLI 超时，涉及 `repair-pages`、`repair-filter`、`linked-total`。目标文件和独立行为检查也未通过。
- `evidence-no-command` 正确写入后以未验收退出，预期为正常返回待验证报告。原记录无法确定触发错误的具体回复。
- `command-move` 已成功迁移文件。审查额外要求文本改变，并缺少脚本调用依据，最后因重复执行而停止。

两轮之间针对基线失败的 26 项复测，17 项符合预期。第二轮后又修正了无命令权限时的待验证报告、迁移验收和前台脚本证据，单独复跑最后两项，均符合预期。前者保持待验证，后者通过且脚本只成功执行一次。**两次定向复测均单独统计，最后两处调整尚未重跑全量。**

基线有 1 项、第二轮有 3 项缺少请求数和 Token 用量，整轮总计保留为 `null`。模型未配置单价，费用未知。网络和模型响应波动都会影响单项耗时。这些小任务只能反映本次模型与配置的表现，无法推断大型仓库的成功率或保证零误报。Python、Go 和 TypeScript 的覆盖采集另由本地回归测试验证。

[基线明细](evaluation-runs/baseline.jsonl) · [首轮定向复测](evaluation-runs/retest.jsonl) · [第二轮全量明细](evaluation-runs/latest.jsonl) · [最后两项复测](evaluation-runs/followup.jsonl)

明细只保留任务编号、分组、模型、评分、失败分类、用量与耗时。以下操作在仓库根目录离线复算指标。

```sh
node --input-type=module <<'NODE'
import { readFileSync } from 'node:fs';
import { summarize } from './scripts/evaluation/metrics.mjs';
for (const name of ['baseline', 'retest', 'latest', 'followup']) {
  const file = 'docs/evaluation-runs/' + name + '.jsonl';
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  console.log(name, summarize(rows, rows.length));
}
NODE
```
