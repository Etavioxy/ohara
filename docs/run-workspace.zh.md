# 执行工作台

> - **本文档范围**——定义浏览器附着、观察、控制、配置与用量展示；生成报告归 [presentation-harness](presentation-harness.zh.md)。
> - **观察者独立**——查看者丢失改变连接状态，不改变执行状态。
> - **观察契约**——主执行、子调用与 Fork 使用同一观察契约，控制权限分别检查。

术语遵循 [concepts.zh.md §Run Workspace](../concepts.zh.md)。宿主提供构建资源、JSON HTTP 控制操作与 WebSocket 观察，不要求 SvelteKit、SSR 或独立前端 daemon。shadcn-svelte 构件源码由应用维护；交互基础仍为上游依赖，不自行重写。

## 宿主端点与认证

宿主在 `127.0.0.1` 从配置端口开始绑定，默认 `4511`。遇到 `EADDRINUSE` 时按整数递增尝试：`4511`、`4512`、`4513`，直到成功或有效 TCP 端口范围耗尽。其他绑定错误直接使启动失败，不以切换端口掩盖。成功后输出实际地址，在 [storage](storage.zh.md) 的私有运行目录写入 PID、实例身份与实际 origin。认证与 WebSocket 地址使用实际 origin，不假定始终为 `4511`。CLI 读取该端点，并以仅宿主可读的本地凭据认证。端点不可用时先对账锁与存活状态，再启动，不盲目创建第二宿主。

Run Executable 从宿主取得一次性配对令牌，在实际 origin 提供工作台链接 `/#pair=token`。浏览器立即移除 fragment，通过 `POST /auth/exchange` 换取存于 origin 作用域 `sessionStorage` 的浏览器会话 bearer token。HTTP 请求以 Authorization 发送，不使用自动附带的 loopback cookie，因为 cookie 不隔离不同本地端口。令牌不进入查询参数或访问日志。交换原子消费配对令牌。登出清除浏览器存储并撤销会话；宿主重启后重新认证。本地端点不作为远程暴露的 HTTP 部署。

修改型 HTTP 操作要求匹配 Origin 与有效 bearer token。WebSocket 升级检查 Origin，会话验证成功前只接受认证帧；附着再检查请求执行的访问权。Host 验证拒绝非 loopback 主机名，防止 DNS rebinding。Agent 工具／描述载荷不包含配对与会话凭据；不可信计算不能读取宿主的凭据资源。

## HTTP Interface

```text
POST   /api/requests                持久控制请求
GET    /api/requests/:id            请求对账
GET    /api/executions/:id/history  原生历史分页
GET    /api/configuration           配置修订
GET    /api/toolset                 获准 CLI 目录与绑定
PUT    /api/configuration           修订校验更新
PUT    /api/policies/:id            显式资源授权更新
GET    /api/records/:id             获准修订读取
POST   /api/presentation-actions    呈现交互
POST   /api/orchestration           安排 prompt 投递
DELETE /api/orchestration/:id       取消待投递
POST   /auth/logout                 撤销浏览器会话
```

JSON 失败包含 `code`、安全 `message` 与可选请求标识。HTTP 以 400 表示畸形输入，401 表示未认证，404 表示资源不可用或不可访问，409 表示修订冲突，503 表示执行宿主不可用。接受的异步控制返回 202 及请求标识；最终状态通过观察或请求查询获得。

历史请求携带会话标识、可选原生条目游标与正整数页大小。读取保留树关系并返回不透明接续游标。页大小上限来自部署配置，不授权绕过来源访问。记录读取要求具体修订，按 [storage](storage.zh.md) 的引用格式解析。

## WebSocket 附着

浏览器连接 `/api/observe`。JSON 帧遵循以下传输契约：

```typescript
interface WorkspaceSnapshot {
  executions: { id: string; role: "main" | "child" | "fork";
    parentId?: string; generation: string; state: ExecutionState;
    revision: number; stopReason?: string; activeEntryRefs: string[] }[];
  checkpoints: { id: string; executionId: string;
    resumable: boolean; positionRef: string }[];
  presentationRefs: string[];
}
interface WorkspaceEvent {
  kind: "execution" | "checkpoint" | "native_entry" | "invocation"
    | "presentation" | "usage";
  executionId: string;
  revision: number;
  recordRef: string;
}
type ClientFrame =
  | { type: "authenticate"; token: string }
  | { type: "attach"; requestId: string; runId: string; cursor?: string }
  | { type: "detach"; runId: string }
  | { type: "select"; runId: string; executionId: string;
      presentationInterest: boolean };
type ServerFrame =
  | { type: "authenticated"; principalId: string }
  | { type: "snapshot"; runId: string; cursor: string; state: WorkspaceSnapshot }
  | { type: "event"; runId: string; cursor: string; event: WorkspaceEvent }
  | { type: "delta"; executionId: string; streamId: string; text: string }
  | { type: "caught_up"; runId: string; cursor: string }
  | { type: "reset_required"; runId: string }
  | { type: "error"; requestId?: string; code: string; message: string };
```

连接必须在配置的心跳周期内完成认证。认证失败关闭连接，不接受执行标识；会话撤销关闭关联连接。含令牌帧不进入日志。每次重连在回放前重新认证。

快照状态包含获准执行行、检查点摘要、活跃原生条目引用与呈现引用。事件包含同类持久投影中改变的标识与修订。子调用按执行标识与父关系识别，不另设临时子输出通道。文本增量为临时数据，不推进持久游标。

附着原子取得数据库高水位并安装实时观察缓冲。无游标时发送该位置的获准快照；有有效游标时回放之后至该位置的获准事件，再按序排空更新的缓冲事件并发送 `caught_up`。事件不能落在快照／回放与订阅之间的空隙。游标遵循 [storage §事件与原生历史](storage.zh.md#事件与原生历史)。

游标缺失记录、过期或授权不匹配时返回 `reset_required`；浏览器丢弃持久投影，不带游标重新附着。重连后按当前原生历史／状态替换未完成 token 流，不拼接旧增量。连接队列超过配置容量时断开查看者，通过持久补齐恢复，不暂停 Agent。心跳失败关闭连接；重连延迟与心跳周期来自连接配置。

## 客户端数据链路与渲染

浏览器客户端把数据链路与渲染层分开。数据链路拥有传输、投影与游标状态；渲染层是派生视图模型的纯函数。开 socket、取记录或推进游标的组件是缺陷，因为同一投影必须能从一段已录制的帧序列复现。

```text
ServerFrame ──→ ObservationSocket ──→ ProjectionStore ──→ deriveViewModel ──→ Component
                      │                     │                    │
                   reconnect            cursor and gap      pure derivation
```

```typescript
interface ExecutionRow {
  id: string;
  role: "main" | "child" | "fork";
  parentId?: string;
  generation: string;
  state: ExecutionState;
  revision: number;
  stopReason?: string;
}
interface CheckpointRow {
  id: string;
  executionId: string;
  resumable: boolean;
  positionRef: string;
}
interface NativeEntryRow {
  entryRef: string;
  sessionId: string;
  parentEntryRef?: string;
  position: number;
  kind: "message" | "tool_call" | "tool_result" | "control";
}
interface ObservationSocket {
  connect(origin: string, token: string): void;
  attach(runId: string, cursor?: string): void;
  detach(runId: string): void;
  select(runId: string, executionId: string, presentationInterest: boolean): void;
  close(): void;
  frames(): AsyncIterable<ServerFrame>;
}

interface ProjectionState {
  connection: "connecting" | "live" | "reconnecting" | "offline";
  runId?: string;
  cursor?: string;
  executions: ReadonlyMap<string, ExecutionRow>;
  checkpoints: ReadonlyMap<string, CheckpointRow>;
  entries: ReadonlyMap<string, NativeEntryRow>;
  deltas: ReadonlyMap<string, string>;
  confirmedRevision: number;
}

type ProjectionOutcome =
  | { kind: "applied"; advanced: boolean }
  | { kind: "reset_required" }
  | { kind: "ignored"; reason: "stale_revision" | "unknown_run" };

interface ProjectionStore {
  apply(frame: ServerFrame): ProjectionOutcome;
  state(): ProjectionState;
  subscribe(listener: (state: ProjectionState) => void): () => void;
}
```

`apply` 对 `ServerFrame` 全域，对格式良好的帧不抛异常；无法应用的帧返回带原因的 `ignored`。`reset_required` 清空持久投影并重新附着且不带游标，不把连接状态改为 `offline`。`delta` 帧只更新 `deltas`，不推进 `cursor` 或 `confirmedRevision`。

视图模型在读取时派生，从不存储：

```typescript
interface TrajectoryRow {
  entryRef: string;
  kind: "message" | "tool_call" | "tool_result" | "control";
  depth: number;
  label: string;
  body: string;
  streaming: boolean;
}
interface WorkspaceViewModel {
  connection: { state: ProjectionState["connection"]; lastConfirmedRevision: number };
  executions: { id: string; role: "main" | "child" | "fork"; state: ExecutionState;
    selected: boolean; stopReason?: string }[];
  trajectory: TrajectoryRow[];
  checkpoints: { id: string; resumable: boolean }[];
  controls: { stop: boolean; resume: boolean; fork: boolean };
}
function deriveViewModel(state: ProjectionState): WorkspaceViewModel;
```

`deriveViewModel` 是纯函数且同步：同一 `ProjectionState` 产出同一视图模型，无 I/O、不读时钟。行按原生条目位置排序，位置相同按稳定条目身份。子执行的行按父关系嵌套，不另成第二个列表。

`controls` 只报告可用性。提交控制发送 [run-lifecycle](run-lifecycle.zh.md) 的动作并按请求 ID 对账；渲染层从不构造动作载荷。

渲染层接收 `WorkspaceViewModel` 并返回元素。它不读投影存储、不开 socket、不调 HTTP 接口。组件需要视图模型之外的数据时，改的是视图模型，不是让组件自己取。

两层是单向依赖的独立模块。`web/link/` 拥有传输、投影与派生；`web/render/` 拥有布局、样式与事件转发。`web/render/` 只可 import 视图模型类型与 `deriveViewModel`；`web/link/` 不 import `web/render/`。两层不共享可变状态，不互相调用内部函数。

渲染组件是薄的：不含投影、重连、游标、排序或派生逻辑。组件文件里应用帧、附着 socket、推进游标或取记录，即已越界。

两层之间的接口无冗余：同一事实只有一个入口。`ObservationSocket` 不重复暴露 `ProjectionStore` 已能回答的状态；`QueryCache` 不重复投影已持有的条目；同一记录只有一条读取路径。为渲染层便利新增的方法就是第二条路径，被拒绝。投影只在客户端实现一处；宿主观测端点只发帧，不携带投影逻辑的第二份副本。

历史页与记录正文经查询缓存读取，键为 `(recordRef, revision)`。事件取代某条目的修订时丢弃该条目。缓存不是第二个投影：它只持有视图模型请求过的内容。

## 工作台布局与控制

```text
┌───────────────────────────────────────────────┐
│ 执行状态 · 连接状态 · 已观测用量               │
├────────────────┬──────────────────────────────┤
│ 主执行／子调用 │ 选中执行的轨迹               │
│ 分叉           │ 消息 · 工具 · 来源           │
│ 检查点         │ 活跃工作与停止原因           │
├────────────────┴──────────────────────────────┤
│ 结果／交互报告／证据                           │
├───────────────────────────────────────────────┤
│ 输入 · 停止 · 接续 · 分叉 · 配置              │
└───────────────────────────────────────────────┘
```

连接状态为 `connecting`、`live`、`reconnecting` 与 `offline`，独立于执行状态展示。离线投影显示最后确认位置并禁用修改控制，不暗示执行停止。提交控制后展示等待接受；网络丢失后按请求标识对账，不新建动作。

停止、接续与 Fork 携带选中执行修订，发送 [run-lifecycle](run-lifecycle.zh.md) 动作。接续要求选择检查点，并展示外部效果与当前 Memory 的影响。子调用观察包含消息、工具进度、用量与错误；仅在已认证用户拥有相应权限时显示控制按钮。Detach 或关闭标签页不发送停止动作。

## 工具集浏览

工具集视图展示受管 CLI 的分类路径与选中节点详情面板。通过 `GET /api/toolset` 读取宿主授权的目录节点、绑定与配置修订。数据契约归 [tool-execution §CLI 描述](tool-execution.zh.md#cli-描述)，浏览器不维护另一份描述副本。

展开与选择节点属于读取。详情面板展示 CLI 的 desc、效果、依赖、可用性与 Alias 提示预览。缺少依赖时显示不可用；获准目录为空时显示空态，不编造一份 Bash 命令清单。修订变化后更新投影；所选项删除时清空详情。键盘选择与搜索须与指针点击到达同一详情状态。描述按文本渲染，浏览不执行命令、不授予权限。

## Configuration Panel

```typescript
interface ConfigurationPayload {
  profiles: { id: string; provider: string; model: string;
    settings: Record<string, unknown>; credentialRef: string }[];
  piSettings: Record<string, unknown>;
  server: { port: number };
  webSearch?: { upstreamConfigurationRef: string };
  toolset: { catalogRef: string; bindingsRef: string; promptTemplatesRef: string };
  prices: { profileId: string; currency: string; inputPerToken: number;
    outputPerToken: number; cacheReadPerToken: number;
    cacheWritePerToken: number }[];
  recursion: { maxDepth: number; maxInvocations: number; maxRunnableChildren: number };
  goal: { roundCeiling: number };
  execution: { cpuCount: number; memoryBytes: number; processCount: number;
    timeoutMs: number; scratchBytes: number; outputBytes: number };
  connection: { heartbeatMs: number; reconnectDelayMs: number;
    frameBytes: number; queuedBytes: number; pageSize: number };
}
```

模型设置与 `piSettings` 按 Pi／provider 支持的 schema 校验，不接受任意扩展代码。整数限制使用安全正整数；`cpuCount` 可为正有限小数。价格是指定币种的有限非负金额；缺少 profile 价格时费用未知，不表示免费。未知配置键被拒绝。Profile 标识唯一，删除不能使活跃调用固定的修订失效。

配置不可变且带修订。面板编辑 Model Profile、Pi 兼容设置、递归限制、目标 round 上限、工具执行／输出限制及连接／分页限制。凭据字段存储受保护凭据引用，不在普通配置响应中返回 provider 秘密。必要限制必须为正值，不接受无限制哨兵。初次配置要求用户提供资源上限，不静默自定。

更新包含预期配置修订，冲突返回 409。调用记录其解析修订。变化作用于后续调用与输入边界；递归限制变化遵循 [rlm-runtime](rlm-runtime.zh.md)。授权变化使用仅宿主用户可访问的策略路由，携带 `requestId`、预期策略修订、principal／动作授权及 [storage](storage.zh.md) 的继承策略引用，使受影响观察失效；Agent 工具不能调用该路由。要求重建会话的设置等待执行稳定，不静默实时重启。端口变更在宿主重启后生效；运行中的宿主保持已发布 origin。配置端口为有效非零 TCP 范围内的整数。Provider 专属 Web Search 配置按上游 schema 编辑，保存为受保护引用资源，不展平为应用模型配置的凭据字段。

## 浏览器验证

Playwright 检查 detach／重连查看、独立的连接／执行状态、修订冲突反馈、待处理控制对账、配置编辑与不执行命令的工具集选择。端点检查占用 `4511`，核对递增启动及实际 origin 发现。Vitest 独立于视觉构件检查投影顺序与 schema／修订规则。真实 SDK／扩展检查遵循 [pi-integration §验证挂点](pi-integration.zh.md#验证挂点)。

## Usage Meter

每个 provider 响应按执行／会话／尝试身份计量。根总量包含后代，不再次将同一调用作为父用量叠加。缺失用量显示未知，不当作零。失败或取消尝试只要返回用量就保留计数。估算费用记录所用价格配置，按币种分组汇总，不隐式换汇。Provider 缓存 token 语义在乘价前规范化为互斥费用类别，并保留原始用量。实际账单要求独立 provider 账单依据；缺失时账单费用不可用，不复制估算金额。

## User Guide

首次指引将 About Me 与 Whither 收集为用户撰写、Agent 只读不改的输入文件，解释执行与查看的区别、独立 Fork、检查点接续与共享 Memory。控制项链接这些解释，不要求用户理解 Pi 内部实现。空工作台提供配置／启动；失败执行展示保留历史与可用恢复动作。
