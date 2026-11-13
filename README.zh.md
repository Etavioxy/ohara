# O'Hara

一个跑在你机器上的个人 Agent。你在两份自己写的文件里给出一个目标；它在一个 Pi Agent 会话里推进这个目标，事后你可以查看它做了什么。

O'Hara 不是聊天窗口，也不是工作流引擎。它拥有会话、存储与观测面，把推理留给模型。

## 现在能用的部分

这是一块地基，不是成品。下表这些能端到端跑通：

| 能力 | 状态 |
| --- | --- |
| 起一次执行并把它推进到终态 | 可用 |
| 持久存储：执行、代次、事件、记录 | 可用 |
| 宿主租约，两个宿主不能写同一个数据根 | 可用 |
| 带本地凭据的 HTTP 控制面 | 可用 |
| 带快照与事件的观测 WebSocket | 可用 |
| 浏览器的配对令牌交换 | 可用 |
| 受管 CLI 目录与 `_` 调用入口 | 可用 |
| Memory、Probe 检索、递归、归档与备份 | 模块存在，尚未接进宿主 |

最后一行是实话：那些模块有测试，没有生产调用者。不要指望 `ohara` 跨执行记住东西，也不要指望它检索自己的笔记。

## 环境要求

- Node.js 26 或更新
- pnpm 11 或更新
- C 工具链，供 `better-sqlite3` 本地编译

## 安装

```bash
pnpm install
pnpm build
```

`pnpm build` 写出 `dist/`。两个可执行文件是 `dist/cli/main.js`（安装为 `ohara`）与 `dist/cli/invocation-entry.js`（安装为 `_`）。

放进 `PATH`：

```bash
pnpm link --global
```

## 你的两份输入文件

O'Hara 从数据根读两份文件。你写它们，Agent 只读它们。

| 文件 | 是什么 |
| --- | --- |
| `about-me.md` | 你是谁，用你自己的话写。约束、偏好、你已经知道的事。 |
| `whither.md` | 你要去哪。目标，以及什么算到达。 |

数据根是 `$XDG_DATA_HOME/ohara`；`XDG_DATA_HOME` 未设时是 `~/.local/share/ohara`。把 `OHARA_DATA_ROOT` 设成绝对路径可以换地方。

```bash
mkdir -p ~/.local/share/ohara
$EDITOR ~/.local/share/ohara/about-me.md
$EDITOR ~/.local/share/ohara/whither.md
```

两份文件在执行开始的那一刻被读取。之后再改，不会影响已经在跑的执行。

## 配置模型

一次执行需要一个模型供应商。O'Hara 从自己的环境读供应商配置与凭据，从不从请求里读。

```bash
export OHARA_PROVIDER_ANTHROPIC='{"name":"Anthropic","api":"anthropic-messages","baseUrl":"https://api.anthropic.com","models":[{"id":"claude-sonnet-4-20250514","name":"Claude Sonnet 4","input":["text"],"cost":{"input":3,"output":15,"cacheRead":0.3,"cacheWrite":3.75},"reasoning":true,"contextWindow":200000,"maxTokens":8192}]}'
export OHARA_CREDENTIAL_CREDENTIAL_ANTHROPIC='sk-ant-...'
```

凭据变量名由 Model Profile 里的凭据引用推出：`ohara://credential/anthropic` 变成 `OHARA_CREDENTIAL_CREDENTIAL_ANTHROPIC`。

Model Profile 是宿主配置存储里的一行，不是一个开关。它写明供应商、模型、凭据引用与模型具备的能力。

**这是当前的缺口。** 存储有 `recordConfiguration` 与 `readConfiguration`，但还没有任何东西写入 profile：没有子命令，也没有配置文件。在它落地之前，执行无法解析模型，会在会话建立之前失败。上面那两个环境变量是已经就绪的那一半。

## 跑起来

起宿主：

```bash
ohara serve
```

它打印一个 JSON 对象并继续运行：

```json
{"origin":"http://127.0.0.1:4511","port":4511,"instanceId":"..."}
```

端口是它实际绑定的那个。4511 被占用时它会试下一个，所以读 `origin`，不要假定。

在另一个终端起一次执行：

```bash
ohara start --about-me ohara://input/about-me --whither ohara://input/whither
```

`--prompt` 可选；不给时执行只从两份输入文件起步。

其余子命令作用于已存在的执行：

```bash
ohara status <execution-id>
ohara wake <execution-id> --prompt "继续"
ohara stop <execution-id>
ohara resume <execution-id> --checkpoint <checkpoint-id>
ohara fork <execution-id> --checkpoint <checkpoint-id> --question "..."
```

`resume` 与 `fork` 需要一个 checkpoint，而目前还没有东西创建它：checkpoint 服务有测试，没有生产调用者。它们会拒绝未知的 checkpoint，而不是起一个背后什么都没有的代次。

每个子命令在 stdout 打印一个 JSON 对象，并通过退出码报告结果：

| 退出码 | 含义 |
| --- | --- |
| `0` | 已接受，或读取成功 |
| `2` | 参数畸形 |
| `3` | 没有可达的宿主 |
| `4` | expected revision 不匹配 |
| `5` | 动作被拒 |

被拒的动作仍然打印它的 JSON 体，所以你按退出码而不是读消息来区分拒绝与传输失败。

## 看它做了什么

宿主在 `/api/observe` 提供观测 WebSocket。浏览器在 `POST /auth/exchange` 用一次性配对令牌换会话令牌；令牌首次使用即被消费。

工作台 SPA 在 `web/`：

```bash
cd web && pnpm install && pnpm build
```

`ohara serve` 目前不提供构建产物：宿主接受 `assetsDirectory` 选项，而组合根没有传。在它接上之前，用你自己的静态服务器打开构建出的 `web/dist/index.html`，指向宿主的 origin。

## 受管 CLI

O'Hara 能运行你注册过的命令行工具，不必为每一个发明包装。把它们放在 toolset root 下，通过 `_` 调用：

```bash
_ finance/tax/e-tax submit return.csv
```

斜杠分隔的路径是分类路径：末段是可执行文件，前面的段是它归档所在的类别。路径之后的参数原样透传。

末段是类别时，列出子项，不执行任何东西：

```bash
_ finance/tax
```

`ohara tool <path> [args...]` 解析同一个目录。两个入口的失败退出码目前不一致——`_` 报 `5`，`ohara tool` 报 `3`——所以按退出码写脚本时优先用 `_`。

toolset root 是 `$OHARA_TOOLSET_ROOT`，或 `<数据根>/toolset`。一个不含任何目录项的 root 是错误，不是空目录：一个什么都解析不出的入口看起来像能用的，而每条路径都不可得。

## 你的数据在哪

一切都在数据根下：

```text
<数据根>/
├─ state.sqlite          执行、代次、事件、记录
├─ objects/              按内容寻址的载荷
├─ sessions/             native Pi 会话文件
├─ runtime/              端点记录、凭据、宿主租约
├─ about-me.md           你的输入
└─ whither.md            你的输入
```

宿主在打开数据库之前先在 `runtime/host.lock` 上取租约。同一数据根上的第二个宿主会显式失败，而不是成为第二个写者。

## 开发

```bash
pnpm typecheck
pnpm test
pnpm test:unit
pnpm test:integration
pnpm test:e2e
```

`pnpm test:e2e` 跑 `tests/e2e/` 下的端到端剧本。它们对着临时数据根起真实宿主进程，只替换模型供应商，所以剧本可重复且不产生费用。

## 文档

契约在 `docs/`。从这几份开始：

- [`concepts.md`](concepts.zh.md) — 术语
- [`spec.md`](spec.zh.md) — 系统是什么、不是什么
- [`docs/run-lifecycle.md`](docs/run-lifecycle.zh.md) — 执行如何在状态之间移动
- [`docs/storage.md`](docs/storage.zh.md) — 存什么、存在哪
- [`docs/run-workspace.md`](docs/run-workspace.zh.md) — HTTP 与 WebSocket 面

每份都有 `.md` 英文对应版。
