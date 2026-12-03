# Pi 接入

> - **本文档范围**——定义源码模块接入、会话所有权与扩展加载；执行转换归 [run-lifecycle](run-lifecycle.zh.md)。
> - **嵌入执行**——O'Hara 持有 Agent 会话，不是包裹另一产品的终端客户端。
> - **上游局部性**——Pi 专属接口知识集中在接入 Module。

术语遵循 [concepts.zh.md §Agent Run 与 §RLM Runtime](../concepts.zh.md)。Pi 模块随应用构建并直接导入。运行 O'Hara 不要求全局安装 `pi` 命令，不启动 Pi CLI 子进程，也不使用 Pi RPC。

## 复用模块

| 模块 | 复用设施 |
| --- | --- |
| pi-coding-agent | 会话 SDK |
| pi-agent-core | Agent 循环 |
| pi-ai | 模型访问 |

从 `@earendil-works/pi-coding-agent` 导入 `createAgentSession` 与 `SessionManager`。会话 SDK 使用下层 Agent／模型模块；O'Hara 不另写一套模型调用循环。Pi TUI 与 pi-durable 不拥有应用执行。

## 会话所有权

```text
浏览器工作台
      ⇅ HTTP / WebSocket
O'Hara headless 宿主
      ├─ 主 AgentSession
      ├─ 子 AgentSession
      └─ 分叉 AgentSession
```

每个执行代际拥有独立 `AgentSession`、`SessionManager`、原生会话文件、解析后的模型与工具作用域。独立会话不要求独立操作系统进程。会话独立不等于文件系统、网络或凭据隔离；约束遵循 [tool-execution](tool-execution.zh.md)。

宿主独立于查看者保留会话引用与事件订阅。浏览器 detach 释放查看者订阅，不释放会话。一个原生会话文件只允许一个活跃会话写入者。宿主退出时取消并释放其会话；关闭浏览器不调用会话释放。

## 构造

```typescript
import { createAgentSession, SessionManager }
  from "@earendil-works/pi-coding-agent";

interface SessionLaunch {
  executionId: string;
  cwd: string;
  agentDir: string;
  modelProfileRef: string;
  scopeRef: string;
  configurationRef: string;
  sourceSessionPath?: string;
}
```

宿主解析模型配置、作用域内工具、设置与资源加载器，再注入 `createAgentSession`。新执行使用 `SessionManager.create`；接续通过 `SessionManager.open` 打开明确选定的文件，不隐式使用最近会话。私有宿主路径由宿主解析，不能通过未认证浏览器载荷指定。

## 模型配置解析

Model Profile 是带修订的配置条目，不是写死在调用里的 provider 名。解析取 `modelProfileRef`、读取钉住的修订，产出 `createAgentSession` 接收的 provider、具体模型、调用设置与凭据引用。

```typescript
interface ResolvedModelProfile {
  profileId: string;
  revision: string;
  provider: string;
  model: string;
  settings: Record<string, unknown>;
  credentialRef: string;
  capabilities: string[];
}
```

`capabilities` 指明该配置能做什么，例如 `tool_use`、`vision` 或 `long_context`。要求的能力不在已解析配置中时，调用方在会话创建前失败；宿主不替换为另一 provider，也不静默丢弃该要求。引用无法解析、凭据被撤销或 provider 不再提供该模型，都是显式启动失败。

内置 provider 不需要额外声明即可解析：`provider` 指向 Pi 自带的目录项时，宿主按该名称解析模型，只补上从凭据引用取到的值。自定义 provider 需要一份宿主侧的 provider 配置，其约定与形状归 [应用配置 §凭据与权限](views/app-configuration.zh.md#凭据与权限)。两种情形下名字就是全部输入：宿主查这个名字指的是什么，不从旁边的配置推断用户本来想要什么。

解析读取启动时钉住的修订，因此配置编辑不改变运行中执行的模型身份。凭据值在请求时从受保护宿主配置读取，从不进入已解析配置记录、提示或观察载荷。

配置写入的模型名必须能解析到目录中的一项。目录不提供该名字时是显式启动失败，而不是回退到相邻模型：名字是用户选定的模型身份，替换它会让「我选的是哪个模型」这件事失去答案。这条规则没有例外，因此[引导安装](onboarding.zh.md) 写入的那份配置按同一规则解析，解析不到就按启动失败报出，不静默修好。

### 启动解析哪份配置

指名配置的启动使用它指名的那份。不存在文档级选定：文档声明配置，但不从其中挑一份，因为被文档偏好的那份配置就是换了个拼法的默认——删掉 `[profiles.default]` 的那条理由，同样删掉 `selected_profile`。

```typescript
// src/cli/configured-profile.ts
configuredProfile(dataRoot: string, profileId: string): ModelProfileRecord | undefined
profileRefusalOf(value: Record<string, unknown>, profileId: string, environment?): Promise<string | undefined>
```

未指名配置的启动以列出可接受的 id 失败。替宿主挑出它本会选中的那份，是这条拒绝唯一不能做的事：一次猜测式的启动会用推断回答「我选的是哪个模型」，而那条推断就是默认，只是绕得更短。

`profileRefusalOf` 判定被指名的那份配置，而不是被选定的某份，因此门禁拒绝一次启动时，会说明目录不提供哪个名字。文档没有声明的名字是另一种拒绝，因为那是启动在索取文件里没有的东西——与「目录不再提供某份配置」是两个不同的事实。

环境变量按 id 指名配置，而不是替换文档：`OHARA_MODEL_PROFILE` 持有完整引用 `ohara://configuration/<id>?revision=<n>`，`OHARA_PROFILE_<ID>` 持有该配置的 JSON 载荷，id 转大写并把所有不在 `[A-Z0-9]` 内的连续字符替换为 `_`——与 `OHARA_PROVIDER_<ID>` 同一派生方式。文档对它有声明的 id 优先，环境变量只在文档未声明该 id 时被读取，因此场景可以在文档存在之前提供一份配置，而不遮蔽用户写下的那份。[应用配置 §配置文件](views/app-configuration.zh.md#配置文件) 把配置 id 限制为小写字母、数字与 `-`，这正是使派生变量成为该 id 大写拼写的原因。两种形式都是自动化路径，不是第二套配置表面：面板不写它们，它们也不改变文档所说的内容。宿主拿到一个值，服务的是一种脚本化用途：它跑的每一次启动都是同一个模型，逐命令再写一遍只是重复了这个名字。

## 会话调用

以 `session.prompt` 投递初始／空闲输入，以 `session.steer` 或 `session.followUp` 表达明确选定的活跃投递行为。Prompt promise 完成表示该 SDK 操作结束，不表示目标达成。被扩展处理且没有启动 Agent 工作的输入，不能留下等待新轮次的挂起调用。

`session.subscribe` 返回取消订阅函数。`message_end` 标识完整原生消息；`agent_settled` 标识 Pi 不会再自动接续。仅 `agent_end` 不代表最终空闲。宿主给事件补充执行／代际身份，保留原生条目引用，再暴露 [storage](storage.zh.md) 定义的投影。

`session.abort` 停止工作并等待空闲；`session.waitForIdle` 只等待，不请求取消。`session.dispose` 属于宿主生命周期清理，不属于查看者 detach。Promise 拒绝、provider 失败与扩展失败转为明确执行结果。异步工具等待时，事件循环继续服务子会话与 HTTP／WebSocket。

## 资源加载

宿主提供应用控制的 ResourceLoader，显式指定指令、工具、扩展路径与设置。SDK 默认发现不是访问策略；不能仅因会话有工作目录，就静默继承项目上下文文件、用户扩展、prompt 模板、skill 或 MCP 集成。

`cwd` 控制会话项目／工具上下文，`agentDir` 控制私有 Pi 资源；两者独立于浏览器目录输入解析。Provider 秘密留在受保护宿主配置，不进入 prompt、原生公开输出或查看者载荷。

对于可信扩展，`DefaultResourceLoader` 支持 `additionalExtensionPaths` 与 `extensionFactories`，随后调用 `reload`。使用该加载器时，会话创建前，其解析资源必须符合显式资源策略。扩展是可信进程内代码，工具声明不构成沙盒。

启用的扩展若要求 `session_start`，宿主在开始工作前通过 `await session.bindExtensions({})` 完成生命周期绑定。仅工具注册不证明生命周期初始化已运行。替换 AgentSession 后重新订阅，并完成所需生命周期绑定，不复用旧会话监听。宿主不假定 SDK 会话拥有终端 UI 处理器。

## 扩展边界

扩展注册与加载是稳定边界：后续接入经同一加载器与同一资源策略注册，因此新增一个扩展不改变执行契约。边界承载注册、按资源策略解析、生命周期绑定与拆除。

```typescript
interface ExtensionRegistration {
  extensionId: string;
  source: "builtin" | "path" | "factory";
  requiresSessionStart: boolean;
  declaredTools: string[];
}
```

注册声明它可能添加的工具；声明不是授权。每个已声明工具在可被调用前仍须通过 [tool-execution §能力强制](tool-execution.zh.md#能力约束) 的作用域检查，且注册不能拓宽子执行的代表权。

边界不包含插件市场、第三方分发与插件间依赖解析。这些是缺席而非占位：没有接口提供入口，也没有占位控件暗示即将可用。保留边界不等于拥有插件生态。

分发、安装与 `ohara pi` 命令族归 [pi-extensions](pi-extensions.zh.md)。

## 应用工具

RLM、Memory、RAG、Goal Harness、通信、Alias 与呈现工具通过异步工具回调直接调用归属 TypeScript Module。取消与结果遵循该回调的生命周期及归属 Module 的持久请求身份。

Pi 扩展工具使用 `registerTool` 及其 TypeBox 兼容参数 schema。应用校验共享这些 schema 声明。回调取得工具调用身份与取消信号，检查当前权限并等待 Module 结果。缺少宿主能力时返回工具失败，不退回原始文件系统或 shell 访问。

按 [tool-execution](tool-execution.zh.md) 复用 Pi 已有 Bash／工具执行。熟悉命令不重新注册为应用 CLI 包装。Web 工具按该文档的扩展契约从 pi-web-access 加载。

## Skill 与 MCP

Skill 与 MCP 服务器使用 Pi 已有的扩展能力。两者都不改变执行契约。

Skill 是可被发现、可列出、按需加载的指令集合。执行可以看到可用的 Skill 及其描述，需要时读取完整内容，而不是把所有 Skill 正文注入每次调用。Skill 的可用范围受能力作用域约束；发现一个 Skill 不等于获得它声明的能力。

MCP 服务器是通过 MCP 协议连接的外部工具服务器。连接、工具发现与调用遵循 MCP 自身语义；宿主负责连接生命周期与授权，执行只看到被授予的工具。MCP 提供的工具与本地 Toolset 条目按同一方式授权：可发现不等于可执行，声明的能力不等于实际权限。

两者都属于扩展，都不放宽核心契约：接入 MCP 不拓宽能力作用域，加载 Skill 不获得新的资源访问。连接失败、服务器不可用与工具调用失败都是显式状态，绝不静默降级为「没有这个工具」。

## 原生接续

原生历史以 `SessionManager` 为准；给 Agent 消息数组赋值不是持久化机制。安全叶节点选择、分支构造与应用接续状态遵循 [run-lifecycle §检查点](run-lifecycle.zh.md#检查点)。在结果原生文件上创建会话时，使用上文构造／资源规则。

## 验证挂点

Vitest 通过可控会话实现检查会话所有权、取消、事件规范化与请求对账。独立集成检查使用相同配置路径运行真实 Pi 源码模块及 pi-web-access。Playwright 按 [run-workspace](views/run-workspace.zh.md) 覆盖浏览器附着与控制。测试夹具不证明 provider 或扩展兼容性。[agent-scenario-generator](testing/agent-scenario-generator.zh.md) 为 UI 探索提供脚本会话适配，另在真实 Pi 之下提供脚本模型响应适配以检查原生会话。两条路径共用场景定义；会话替身不能满足原生接续路径。

## 上游参考

- [Pi SDK](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sdk.md)
- [完整控制 SDK 示例](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/examples/sdk/12-full-control.ts)
- [SessionManager 源码](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/session-manager.ts)
- [扩展](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)
