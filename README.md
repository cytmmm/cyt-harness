# CYT Harness

CYT 是终端里的 AI 编程助手。你可以让它读代码、修复问题、运行测试，再用 `/result` 查看改了哪些文件、哪些检查已通过。

## 快速开始

使用 Node.js 22.13 或更高版本。在仓库根目录运行以下命令。

```sh
npm ci
npm run build
npm start
```

使用 DeepSeek 时，先参考 [.env.example](.env.example) 在本地 `.env` 中设置 `DEEPSEEK_API_KEY`。也可以先启动，输入 `/calc 1 + 2` 试用本地计算，无需密钥。

进入终端后，可以从这个问题开始。

> 读一下这个项目的入口和配置，告诉我怎么启动、怎么跑测试。先不要改文件。

## 跟进任务

运行中直接输入补充要求，按 **Enter** 发送。按 **Esc** 停止任务，已写入的改动会保留。

按 **Ctrl+O** 查看执行明细，按 **Ctrl+L** 打开时间轴，从之前的步骤继续。

![在 CYT 任务时间轴中选中一个步骤并从这里继续](docs/images/timeline.gif)

[首次配置](docs/onboarding.md) · [终端操作](docs/terminal.md) · [工具按需加载](docs/tool-discovery.md) · [评测方法](docs/evaluation.md)
