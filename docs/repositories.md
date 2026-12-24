# 真实源码与压力评测

这套评测在本机复制开源项目的实际实现，为每个项目设计一个新需求。模型在临时工作区内修改代码，运行公开用例。评分进程在另一个临时目录中重建初始文件，只带入获准修改的实现文件，先比对原命令重新采集的覆盖记录，再用单独副本验证其他输入。检查点回退必须恢复工作区的文件路径和 UTF-8 内容。

| 任务 | 来源 | 验收场景 |
| --- | --- | --- |
| `repo-bytes`、`repo-ms` | 锁文件中的 bytes、ms | IEC 容量单位、双周时间 |
| `repo-range-parser`、`repo-content-type`、`repo-vary` | range-parser、content-type、vary | 超长后缀、重复参数、可选空白 |
| `repo-toidentifier`、`repo-escape-html` | toidentifier、escape-html | 分词与空值渲染 |
| `repo-cyt` | CYT 的 `src/usage.ts` | 缓存统计异常值 |
| `repo-python` | 本机 Python 标准库 `textwrap.py` | 保留首行、谓词与换行符 |
| `repo-go` | 本机 Go 标准库 `encoding/csv` 的 reader 和 writer | CSV 全字段加引号及转义 |

源码组共 10 项，任务由本项目编写，覆盖开源包和标准库的局部改动。成绩只反映这些任务，无法推断大型生产仓库的完整问题单解决率。三个恢复任务要求第一次命令真实失败，修改后再通过同一条命令。

`--stress` 单独运行 6 个合成场景，覆盖跨模块请求路由、SQLite 幂等迁移、缺少依赖、构建语法错误、12 个文件批量更新与回退，以及中断后跨进程续写。路由使用内存中的 Request 和 Response，SQLite 使用内存数据库。中断由第一轮限额触发。缺依赖与构建错误要求验收保留失败记录并明确待验证。这组场景没有测量数小时连续运行、实际网络断线或真实用户的等待时间。

安装锁定依赖并构建项目后，先核对清单。需要 Node 22.13 以上、带 SQLite 的 Python 3 和带标准库源码的 Go 1.21 以上。以下两条命令不请求外部模型服务。

```sh
node scripts/evaluation/repositories.mjs --list
node --test test/repositories.test.mjs
```

以下命令会请求已配置的模型服务。正式比较时分别保存默认与增强配置的完整输出，单项复跑只能用于诊断。

```sh
HARNESS_BOUNDARY_TESTS=0 node --env-file-if-exists=.env scripts/evaluation/repositories.mjs --all > repositories-default.jsonl
HARNESS_BOUNDARY_TESTS=1 node --env-file-if-exists=.env scripts/evaluation/repositories.mjs --all > repositories-enhanced.jsonl
node --env-file-if-exists=.env scripts/evaluation/repositories.mjs --stress > stress.jsonl
node --env-file-if-exists=.env scripts/evaluation/repositories.mjs --id repo-python --id repo-go
```

源码和压力组额外开放 `resultRead`，以便读取超过单次预算的工具结果。分段数据存放在临时项目档案，越界写入检测仍检查整个工作区。

使用 `--budget-cny` 时需要提前配置价格。模型未返回完整用量或预算不足将停止。输出沿用[原评测指标](evaluation.md)，每条记录增加来源 `source` 和初始文件摘要 `sourceSha256`。摘要覆盖本地复制的源码、配套文件及公开用例。不同 Python 或 Go 版本可能包含不同源码，复验时应核对摘要。独立用例保存在评分器中，不写入模型的工作区。原命令覆盖、独立检查、越界写入、回退各自核验。临时目录和严格命令白名单只限制评测流程，执行生成代码时应使用隔离环境。
