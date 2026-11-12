# Pi 接入

> - **本文档范围**——定义 Pi 接入与扩展挂点；执行转换归 [run-lifecycle](run-lifecycle.zh.md)。
> - **单一执行所有者**——常驻 headless 进程持有 Pi 进程及管道，查看者持有订阅。
> - **上游局部性**——Pi 协议知识集中在一个 Adapter，不向调用方散布。

术语遵循 [concepts.zh.md §Agent Run 与 §Toolset](../concepts.zh.md)。这些文档中的 TypeScript 声明是应用 Interface 契约。所有者与 CLI 在 Node.js 运行，以 pnpm 管理包，通过 Zod 校验外部载荷。浏览器通信协议归 [run-workspace](run-workspace.zh.md)。

## 复用设施

| 设施 | 职责 |
| --- | --- |
| coding-agent RPC | 进程控制 |
| AgentSession | 会话生命周期 |
| SessionManager | 原生记录 |
| Tools / extensions | 能力挂点 |
| pi-agent-core | Agent 循环 |
| pi-ai | 模型访问 |

pi-agent-core 与 pi-ai 通过 coding-agent 间接复用，不独立驱动。应用以 RPC 模式启动 coding-agent，不在 Pi 之外再运行一套 Agent 循环，也不以 Pi TUI 作为工作台。pi-durable 不作为依赖。

## 进程所有权

```text
CLI / Web 查看者
        ⇅ 应用 Interface
Headless 执行所有者
        ├─ Pi Adapter ⇄ 主 Pi 进程
        ├─ Pi Adapter ⇄ 子 Pi 进程
        └─ Pi Adapter ⇄ 分叉 Pi 进程
```

所有者独立于查看者保持 stdin 与 stdout 打开。浏览器断开只释放观察关系，不释放 Pi 句柄。Pi RPC 的 stdin EOF 会发起退出，不是 detach 操作。所有者仅允许每个会话文件有一个 Pi 写入者，拒绝指向活跃文件的第二次启动。

子调用与主执行复用同一种 Pi 实现，各有独立进程、会话、解析后的模型与工具暴露范围，不是上游内建的 subagent 模式。父子行为归 [rlm-runtime](rlm-runtime.zh.md)。

## Adapter Interface

```typescript
interface PiExecution {
  executionId: string;
  sessionId: string;
  submit(requestId: string, text: string,
    delivery: "prompt" | "steer" | "follow_up"): Promise<"started" | "queued" | "handled">;
  observe(listener: (event: PiObservation) => void): () => void;
  abort(requestId: string): Promise<void>;
  readEntries(afterEntryId?: string): Promise<NativeEntryPage>;
  readState(): Promise<{ sessionId: string; sessionFile: string; leafId?: string }>;
  listForkMessages(): Promise<{ entryId: string; text: string }[]>;
  forkAtUserEntry(entryId: string): Promise<{ cancelled: boolean; text?: string }>;
  close(): Promise<void>;
}
declare function launchPiExecution(spec: {
  executionId: string; sessionPath: string; modelProfileRef: string;
  scopeRef: string; configurationRef: string; systemPromptRef: string;
}): Promise<PiExecution>;
```

`PiObservation` 携带 `executionId`、上游事件类型与载荷，以及可用时的原生条目引用。`NativeEntryPage` 保留原生条目标识与树关系。它们是 Adapter 输出，不是浏览器线协议。`readState`、`listForkMessages` 与 `forkAtUserEntry` 分别映射 `get_state`、`get_fork_messages` 与 `fork`；最后一项接受有效用户条目，不接受任意工具位置。本 Interface 的所有者私有路径不暴露给浏览器。

请求携带关联标识。提交确认只表示接受，不表示完成。Adapter 记录 `started`、`queued` 或 `handled` 处置；`handled` 不启动 Agent 运行，不能留下等待结束事件的挂起调用。Adapter 区分上游响应、进度事件、执行稳定结束与进程失败；以 RPC 稳定结束信号为准，不把文本片段或中间 agent-end 事件当成最终完成。未知事件类型保留诊断信息，不能静默结束工作。

stdout 按 LF 分隔的 JSON 解码，跨读取保留不完整帧；stderr 独立作为诊断输出。畸形帧、EOF 与进程退出产生明确的 Adapter 失败。连接中断导致结果不明时，不自动重发改变状态的请求。

`observe` 提供实时观察，不提供持久回放。历史与重连语义归 [run-workspace](run-workspace.zh.md)，持久位置归 [storage](storage.zh.md)。`close` 是所有者退出操作，不是取消订阅。

## 扩展挂点

应用工具通过 Pi 工具／扩展设施注册，委派给拥有职责的 Module。RLM 工具通过待完成的 Pi 工具调用返回；RAG harness 是独立的模型侧工具。CLI 执行委派给 [tool-execution](tool-execution.zh.md)，不暴露无限制的替代 shell。

Pi 内建工具经过显式选择，或替换为受控工具。加载 coding-agent 不等于授权其默认文件系统／进程能力。扩展是可信宿主代码，不自动加载不可信的项目级扩展。模型选择与设置在启动进程前解析；秘密通过受保护的宿主配置传入，不进入 prompt 或轨迹载荷。

Adapter 转发压缩事件与原生分支操作，不把会话文件转换为应用自定义格式。只有原生条目与应用接续状态均已持久化，才暴露接续位置；见 [run-lifecycle §检查点](run-lifecycle.zh.md#检查点)。

## 宿主桥

所有者以显式会话文件、应用系统指令与扩展启动 `pi --mode rpc`，传入 `--no-context-files --no-extensions --no-skills --no-prompt-templates --no-mcp --no-builtin-tools`，通过 `-e` 显式加载可信扩展；禁用自动发现不禁用显式扩展。Node spawn 使用参数数组。`PI_CODING_AGENT_DIR` 与子进程工作目录指向执行私有运行目录，不继承宿主项目设置。Provider 凭据独立于 Agent 可读资源配置。

可信扩展通过启动时传入的 `OHARA_OWNER_ORIGIN` 与逐执行 `OHARA_EXECUTION_TOKEN` 连接所有者 loopback HTTP 端点。`POST /internal/tools` 接受 `{id,toolCallId,method,params}`，异步返回 `{id,result}` 或 `{id,error:{code,message}}`。所有者认证 bearer token，将其绑定执行／代际，不采信 params 身份字段。重复标识对账已记录调用，不再次启动。`POST /internal/tools/:id/cancel` 表达显式取消；HTTP 连接丢失本身不丢弃已接受调用。代际终止时撤销令牌，令牌不转发计算容器。本 Interface 不使用浏览器会话凭据。

扩展请求等待子工作时，所有者继续读取 Pi stdout／stderr。扩展不向 RPC stdout 写桥帧。桥 HTTP 按执行配置限制输入大小，分发前拒绝未知 method。

可信扩展注册 `tools`、`context`、`rlm`、`memory`、`rag`、`agent_message`、`goal` 与 `present`。每个都是以 operation 区分载荷的小型模型侧入口，由归属 Module 校验。注册使用 Pi 的 `registerTool` 扩展挂点；执行使用挂点提供的工具调用标识与 abort signal。桥不可用时返回工具失败，不退回直接文件访问。仅面向所有者的可观测转换事件也通过桥传输，不向 Agent 工具列表加入检查点操作。

扩展工具参数 schema 使用 Pi 的 TypeBox 注册契约；扩展将应用持有的 JSON Schema 转换为其支持的 schema 表达。应用输入校验仍以 Zod 为准，不独立维护两套规则。`execute(toolCallId, params, signal, onUpdate, ctx)` 等待本地桥，返回 Pi 文本内容及结构化 details；abort 取消对应桥调用。

## 上游参考

- [Pi SDK](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sdk.md)
- [Pi RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md)
- [RPC commands](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-commands.md)
- [Extensions](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)
- [CLI](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/cli.md)
- [Subagent example](https://github.com/earendil-works/pi/tree/main/packages/coding-agent/examples/extensions/subagent)
