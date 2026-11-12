# 执行工作台

> - **本文档范围**——定义浏览器附着、观察、控制、配置与用量展示；生成报告归 [presentation-harness](presentation-harness.zh.md)。
> - **观察者独立**——查看者丢失改变连接状态，不改变执行状态。
> - **统一观察**——主执行、子调用与 Fork 使用同一观察契约，控制权限分别检查。

术语遵循 [concepts.zh.md §Run Workspace](../concepts.zh.md)。浏览器使用 React、TypeScript 与 Vite 构建的静态资源。Node.js 所有者提供这些资源与 JSON HTTP 操作，通过 ws 提供 WebSocket 观察。正常使用不要求独立前端 daemon。

## 所有者端点与认证

所有者绑定 `127.0.0.1` 上由操作系统分配的 TCP 端口，在 [storage](storage.zh.md) 的私有运行目录写入 PID 与 origin。CLI 读取该端点，并以仅所有者可读的本地凭据认证。端点不可用时先对账锁与存活状态，再启动，不盲目创建第二所有者。

`ohara workspace` 向所有者取得一次性配对令牌，打开 `/#pair=token`。浏览器立即移除 fragment，通过 `POST /auth/exchange` 换取存于 origin 作用域 `sessionStorage` 的浏览器会话 bearer token。HTTP 请求以 Authorization 发送，不使用自动附带的 loopback cookie，因为 cookie 不隔离不同本地端口。令牌不进入查询参数或访问日志。交换原子消费配对令牌。登出清除浏览器存储并撤销会话；所有者重启后重新认证。本地端点不作为远程暴露的 HTTP 部署。

修改型 HTTP 操作要求匹配 Origin 与有效 bearer token。WebSocket 升级检查 Origin，会话验证成功前只接受认证帧；附着再检查请求执行的访问权。Host 验证拒绝非 loopback 主机名，防止 DNS rebinding。Agent 进程与计算容器不能读取配对或会话凭据。

## HTTP Interface

```text
POST /api/requests                 持久控制请求
GET  /api/requests/:id             请求对账
GET  /api/executions/:id/history   原生历史分页
GET  /api/configuration            配置修订
PUT  /api/configuration            修订校验更新
PUT  /api/policies/:id             显式资源授权更新
GET  /api/records/:id              获准修订读取
POST /api/presentation-actions    呈现交互
POST /api/orchestration           安排 prompt 投递
DELETE /api/orchestration/:id     取消待投递
POST /auth/logout                 撤销浏览器会话
```

JSON 失败包含 `code`、安全 `message` 与可选请求标识。HTTP 以 400 表示畸形输入，401 表示未认证，404 表示资源不可用或不可访问，409 表示修订冲突，503 表示执行所有者不可用。接受的异步控制返回 202 及请求标识；最终状态通过观察或请求查询获得。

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

## Configuration Panel

```typescript
interface ConfigurationPayload {
  profiles: { id: string; provider: string; model: string;
    settings: Record<string, unknown>; credentialRef: string }[];
  piSettings: Record<string, unknown>;
  webSearch?: { credentialRef: string };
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

更新包含预期配置修订，冲突返回 409。调用记录其解析修订。变化作用于后续调用与输入边界；递归限制变化遵循 [rlm-runtime](rlm-runtime.zh.md)。授权变化使用仅所有者用户可访问的策略路由，携带 `requestId`、预期策略修订、principal／动作授权及 [storage](storage.zh.md) 的继承策略引用，使受影响观察失效；Agent 工具不能调用该路由。要求替换进程的设置等待执行稳定，不静默实时重启。

## Usage Meter

每个 provider 响应按执行／会话／尝试身份计量。根总量包含后代，不再次将同一调用作为父用量叠加。缺失用量显示未知，不当作零。失败或取消尝试只要返回用量就保留计数。估算费用记录所用价格配置，按币种分组汇总，不隐式换汇。Provider 缓存 token 语义在乘价前规范化为互斥费用类别，并保留原始用量。实际账单要求独立 provider 账单依据；缺失时账单费用不可用，不复制估算金额。

## User Guide

首次指引将 About Me 与 Whither 收集为 Memory 文档，解释执行与查看的区别、独立 Fork、检查点接续与共享 Memory。控制项链接这些解释，不要求用户理解 Pi 内部实现。空工作台提供配置／启动；失败执行展示保留历史与可用恢复动作。
