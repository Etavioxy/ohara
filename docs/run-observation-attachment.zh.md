# Run Observation Attachment

> - **文档范围** — 定义客户端如何附着到一个 run、收到什么，以及选择与附着的区别；端点发现、认证、HTTP 操作与帧编码归 [host-connection-protocol](host-connection-protocol.zh.md)，客户端的投影与渲染归 [run-workspace](views/run-workspace.zh.md)。
> - **一个身份** — 一个连接命名一个 run。快照、每个事件、每个游标与 `caught_up` 都携带同一个值，因此没有任何帧需要对着第二个身份解析。
> - **附着不是选择** — 附着订阅一个 run；选择聚焦其中某个执行。选择从不改变订阅，任何视图操作都不会分离另一个视图。
> - **拒绝是显式的** — 无法以获准事实作答的宿主拒绝附着，绝不回退到更宽的快照。

术语遵循 [concepts.md §Agent Run](../concepts.md)。**run** 是观测单位：一个 **Agent Run** 及它启动的递归子执行。**Fork** 是独立 run，有自己的身份，不是其来源 run 的成员。

## 连接命名什么

```text
Client                                    Host
  │                                        │
  ├─ authenticate {token} ────────────────►│
  │◄──────────────── authenticated ────────┤
  │                                        │
  ├─ attach {runId, cursor?} ─────────────►│  ① authorize(principal, runId)
  │                                        │  ② high-water = store.highWater()
  │                                        │  ③ install live buffer
  │                                        │  ④ snapshot = readSnapshot(principal, runId)
  │◄──── snapshot {runId, cursor, state} ──┤
  │◄──── event* (buffered) ────────────────┤
  │◄──── caught_up {runId, cursor} ────────┤
  │                                        │
  ├─ select {runId, executionId, …} ──────►│  view focus only
  │                                        │
  ├─ detach {runId} ──────────────────────►│
```

`attach` 可以命名 run 中的任意执行。宿主在存储任何东西之前把它归一成 run，因此连接只持有一个身份，它发出的每一帧都携带该值。命名子执行的客户端因此附着到包含它的 run，子执行通过快照与 `execution` 事件到达，不通过第二次附着。

`select` 命名一个 run 与其中某个执行。它改变客户端正在读哪个执行；它不改变连接订阅什么，不重发快照，也不推进或重置游标。

## 快照包含什么

```typescript
interface RunSnapshot {
  executions: (ExecutionFact & { activeEntryRefs: string[] })[];
  checkpoints: { id: string; executionId: string;
    resumable: boolean; positionRef: string }[];
  presentationRefs: string[];
}
```

快照在附着时枚举 run 中的每个执行：主执行、它的递归子执行，以及它们的子执行。这是唯一的枚举。此后集合通过 `execution` 事件增长，每个事件携带单个执行的完整事实——角色、父执行、代际、状态、修订——因此从未见过该身份的客户端可以新增它，见过的可以替换它。为宣告一个子执行而重发快照会重置客户端确认位置并重投它已持有的每个条目。

`checkpoints` 携带所属执行，使 resume 与 fork 控件按「属于所选执行的 checkpoint」判定。`resumable` 报告该 checkpoint 现在能否续跑，这与它的记录是否可读不是一回事：引用可能在捕获后停止解析，而那个答案由 checkpoint 服务拥有。

`presentationRefs` 命名该 run 产生的已发布呈现，使客户端无需二次查询即可打开。

## 游标绑定什么

游标绑定 `(principal, run, authorizationRevision)`。它不绑定执行，因为订阅单位是 run：客户端切换所选执行，或附着到同一 run 的另一个执行，都保持同一个游标。

附着原子地取得数据库高水位并在读取快照之前安装实时缓冲，因此附着期间发布的事件不会先于它应在其后的快照到达。无游标时宿主发送快照；有有效游标时回放其后至高水位的获准事件，再顺序排空更新缓冲，然后发送 `caught_up`。

游标历史缺失、过期或授权不匹配时发送 `reset_required`。客户端丢弃该持久投影并不带游标重新附着；它不把连接判为离线，因为连接是好的，投影不是。

## 事件携带什么

每个事件帧携带连接所附着的 run 身份，而不是事件发布时所在的 run。两者按构造是同一个值，只陈述一次意味着客户端永远不必对账：投影按快照的身份索引，并丢弃命名另一个的帧。

对象没有已发布引用的事件不广播。它保持持久，在之后附着的客户端补齐时重放；广播它等于让客户端去读一条不存在的记录。

增量是临时的：它们从不推进游标或确认修订，重连时按原生历史替换，不拼接旧的部分输出。

## 关注与分离

一个连接由读取同一 run 的每个视图共享。每个选中页面持有一个关注引用，因此关闭一个视图只移除它自己的关注，绝不分离同一 run 的另一个视图，也绝不停止执行。

`detach` 结束订阅。它不是停止：关闭视图、移动视图或关闭应用都不发送控制动作，宿主继续执行。

## 拒绝与恢复

| 情形 | 宿主发送 | 客户端行为 |
| --- | --- | --- |
| 主体无权观测所命名的身份 | `error`，`forbidden` | 显示该 run 不可用；不重试 |
| 快照无法读取 | `error`，`observation_unavailable` | 显示该 run 不可用；不回退 |
| 游标历史缺失或不匹配 | `reset_required` | 丢弃持久投影，不带游标重新附着 |
| socket 丢失 | 无 | 重连、重新认证、带游标重新附着 |

客户端挂起会失去连接。唤醒时它重新认证、重新附着并从游标补齐；补齐不重现已显示的内容，断连期间发生的状态变化不会被报告为刚刚发生。界面显示最后确认位置与当前实际状态的差异，而不是把陈旧快照当作现状。

队列溢出断开查看者以便持久补齐，而不是暂停 Agent。心跳失败关闭 socket；时序与队列、帧上限来自配置。

## 验证

检查覆盖：主体无权观测的 run 被拒绝附着、快照无法读取的附着、绑定到 run 的游标在授权变化后被拒、事件送达附着到该 run 子执行的连接、以及帧身份与其后快照一致。录制的帧序列重放到与实时会话相同的投影。
