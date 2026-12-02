# O'Hara

一个跑在你机器上的个人 Agent。你在两份自己写的文件里写下目标，Agent 在一个 Pi Agent 会话里干活，事后你可以看它做了什么。

O'Hara 不是聊天窗口，也不是工作流引擎。会话、存储、观测面归 O'Hara 管，推理归模型。

## 环境要求

- Node.js 26 或更新
- pnpm 11 或更新
- C 工具链，供 `better-sqlite3` 本地编译

## 安装

```bash
pnpm install
pnpm build
pnpm link --global
```

## 卸载

```bash
pnpm unlink --global
```

这会把两个可执行文件从 `PATH` 移除，你的数据不动。要连数据一起删：

```bash
rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/ohara"
```

这会销毁全部已记录的执行，所以不属于卸载命令。

## 你的两份输入文件

| 文件 | 是什么 |
| --- | --- |
| `AboutMe.md` | 你是谁，用你自己的话写。约束、偏好、你已经知道的东西。 |
| `Whither.md` | 你想去哪里。目标，以及什么算到达。 |

两份都放在数据目录里：`$XDG_DATA_HOME/ohara`，`XDG_DATA_HOME` 没设时是 `~/.local/share/ohara`。`OHARA_DATA_ROOT` 可以指定绝对路径换到别处。

你写，Agent 只读。

## 配置模型

```bash
ohara onboard
```

依次问供应商、凭据和模型，最后真跑一次，确认配置能用。跑不通就打印供应商的错误和重试命令。

自动化时：

```bash
ohara onboard --non-interactive --accept-risk \
  --provider anthropic --model claude-sonnet-4-5 \
  --credential-stdin
```

`--accept-risk` 是必需的，`--non-interactive` 不会替你带上。

细节见 [`docs/onboarding.md`](docs/onboarding.zh.md)。

## 系统做什么

O'Hara 作为宿主进程运行。桌面应用首次启动时拉起，之后连上；你不用手动启动。

- 宿主绑一个 loopback 端口，把端点和本地凭据写进 `runtime/`。
- 取一个租约，同一数据目录上的第二个宿主会直接失败，不会变成第二个写入者。
- 一次执行经过运行中、等待、停止中与终态。
- 每次迁移先记录，再报告。
- 停止要等执行确认才算数，不是请求发出就算。
- 没有客户端连着时，宿主继续跑。

## 受管 CLI

登记过的命令行工具放在工具集根下，经一个入口调用：

```bash
_ finance/tax/e-tax submit return.csv
```

路径是分类路径：最后一段是可执行文件，前面的段是归档的类别。路径之后的参数原样传过去。最后一段是分类的路径只列出子节点，不运行任何东西。

工具集根是 `$OHARA_TOOLSET_ROOT`，或 `<数据目录>/toolset`。根不存在或其中没有条目，都读作没有登记任何 CLI，是正常的起点；宿主读不了的根才会被报出。

## 你的数据在哪

```text
<数据目录>/
├─ state.sqlite          执行、代次、事件、记录
├─ objects/              内容寻址的载荷
├─ sessions/             原生 Pi 会话文件
├─ secrets/              供应商凭据
├─ runtime/              端点记录、凭据、宿主租约
├─ AboutMe.md            你的输入
└─ Whither.md            你的输入
```

## 特性

- **递归工作**——一次执行派生子调用，子调用再派生。结果是一棵树，不是单轮对话。
- **Probe 复用**——做完的分析带标签和提要留存下来，后续执行能找到并在此基础上继续，而不是从零开始。
- **Git Memory**——长期记忆是一个 Git 仓库。每次写入是一个修订，任何历史状态都能读回来。
- **轨迹**——结果背后的递归结构以时间线呈现，不是黑箱。
- **Fork**——一次执行可以从检查点分出一条独立路线，不打扰源执行。
- **受管 CLI**——命令行工具按分类路径归档，经一个入口调用，不必为每个工具造包装。

## 开发

构建、测试与契约约定见 [DEVELOPING.zh.md](DEVELOPING.zh.md)。

## 文档

契约在 `docs/`。从这几份开始：

- [`concepts.md`](concepts.zh.md) — 术语
- [`spec.md`](spec.zh.md) — 系统是什么、不是什么
- [`docs/run-lifecycle.md`](docs/run-lifecycle.zh.md) — 一次执行如何在状态之间移动
- [`docs/storage.md`](docs/storage.zh.md) — 存了什么、存在哪
- [`docs/host-connection-protocol.md`](docs/host-connection-protocol.zh.md) — HTTP 与 WebSocket 面
- [`docs/views/run-workspace.md`](docs/views/run-workspace.zh.md) — 执行视图

每份都有 `.zh.md` 对应版本。
