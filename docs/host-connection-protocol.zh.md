# 宿主连接协议

> - **本文档范围**——定义本地与远程客户端的端点发现、认证、HTTP 操作及观察帧；执行载荷归 [run-lifecycle](run-lifecycle.zh.md)，本地界面状态归 [app-workspace](app-workspace.zh.md)。
> - **宿主权威**——远程访问只改变传输，不改变执行与策略的权威宿主。
> - **投递对账**——连接中断不能证明已提交动作失败。

Web 与 Electron 使用同一套 HTTP／WebSocket 应用协议，不采用 Pi CLI／RPC。连接档案将端点绑定到已登记宿主身份与信任策略。备份目标不是执行宿主。带凭据消息与认证头不进入日志。

## 发现与信任

本地宿主从配置端口开始绑定 `127.0.0.1`，默认 `4511`。只有 `EADDRINUSE` 才递增尝试下一个整数端口，其他错误直接失败，耗尽有效端口范围时明确失败。就绪后打印实际 origin，并按 [storage §运行目录](storage.zh.md#运行目录) 发布端点记录与本机凭据。CLI 与桌面发现该地址，不假定端口。端点不可用时先核对租约与存活状态，再决定启动另一宿主。

Loopback 模式拒绝非 loopback 的 Host 值以防 DNS rebinding，不公开监听。远程模式是显式部署，位于经过认证的 TLS 终止层或用户配置的安全隧道之后，连接同一个私有宿主；其公开 authority 与客户端 origin 白名单明确配置，不意味着通配 CORS 或无认证公网绑定。HTTPS 文档不能连接不安全的远程 HTTP。证书失败、origin 不匹配和宿主身份变化均阻止连接，不静默降级。远程部署管理员通过带外途径配置可信关系和登记。

Web 静态应用可以由其宿主提供，Electron 从固定应用 origin 提供打包资源，只为数据连接宿主。跨源客户端要求显式登记 origin。

```text
宿主自身 origin          始终允许（Web 构建由宿主提供时的同源情形）
已登记的客户端 origin     由 trustedClientOrigins 配置，逐条精确匹配
其他                     拒绝
```

登记项是完整 origin，含 scheme 与端口，比较不做前缀匹配。拒绝了什么与允许了什么同样要能查到：被拒请求返回 `403`，响应码是 `forbidden_origin`，不返回任何已登记 origin 的值。

CORS 只允许已编译的 origin、方法与头；禁止反射任意 origin、凭据化通配访问和环境 cookie。预检只对这些 origin 应答，未登记的 origin 得到的预检结果与没有 CORS 支持时相同。`Origin: null` 不作为可信桌面身份。没有 Origin 的原生 CLI 使用 [storage §运行目录](storage.zh.md#运行目录) 发布的宿主专属本地凭据，不借用浏览器会话权限。

观察连接在升级时执行同一判定：升级请求的 Origin 必须属于同一组允许值，才进入认证帧交换。被该判定拒绝的升级不建立连接，也不返回认证错误——它没有通过来源检查，不是认证失败。

## 配对与会话生命周期

执行程序从宿主取得一次性配对令牌。本地工作台链接可通过 `/#pair=token` 携带令牌，客户端立即移除 fragment，在 `POST /auth/exchange` 交换，不将该 fragment 保存进导航历史。远程登记通过可信渠道交付同类短期令牌，不使用不安全查询参数。交换原子消费令牌，并将会话绑定到已认证主体、宿主、获准 origin 和当前实例。

执行程序负责报告它签发的地址：[运行生命周期 §Run Executable](run-lifecycle.zh.md#run-executable) 的 `ServeReport.workspaceUrl` 就是该地址，里面带着本次运行签发的令牌，供浏览器或命令行用户直接打开。

桌面不用这个地址认证。它是本机非浏览器客户端，经 [storage §运行目录](storage.zh.md#运行目录) 发布的宿主专属凭据认证，令牌因此完全不进渲染进程。两条路径分开：配对令牌换得浏览器会话，发布的凭据认证原生进程。

浏览器 bearer token 保存于 origin 作用域的 `sessionStorage`；桌面由**桌面外壳**的会话代理在进程内持有，由它施加于发往该宿主的请求，不进视图快照。HTTP 使用 Authorization。令牌不成为 loopback cookie、URL 查询参数、普通工作台历史或 Agent 可读资源。登出撤销会话并清除受保护缓存。宿主重启后重新认证，稳定宿主身份不等于活跃会话。配置只暴露受保护凭据引用。Provider 秘密配置属于外部宿主管理，不是 App 表单、普通配置响应或通用资源编辑；管理协议不新增 provider key 端点。

## 协商

交换后，`GET /api/host` 返回：

```typescript
interface HostHello {
  hostId: string;
  instanceId: string;
  protocol: { major: number; minor: number };
  capabilities: string[];
  configurationRevision: string;
}
```

初始协议为 major 1、minor 0。主版本不匹配时禁止修改并报告 `protocol_incompatible`。更高次版本只使用已理解字段和已声明能力，缺少能力时禁用对应功能，不回退到无限制访问。能力名包括 `run_control`、`observe`、`resource_edit`、`unified_search`、`probe_tags`、`workspace_queries`；连接可以只提供其中一部分，未知能力忽略。每个请求固定所属宿主，视图移动不静默更换目标。

## HTTP 接口

```text
POST   /auth/exchange                消费配对令牌
POST   /auth/logout                  撤销会话
GET    /api/host                     已认证身份与能力
POST   /api/requests                 持久执行控制
GET    /api/requests/:id             持久修改对账
GET    /api/executions/:id/history   原生历史分页
GET    /api/configuration            宿主配置修订
PUT    /api/configuration            修订校验配置更新
PUT    /api/policies/:id             宿主用户授权更新
GET    /api/toolset                  获准目录与绑定
GET    /api/records/:id              具体获准修订
POST   /api/query                    获准工作台读模型
POST   /api/search                   聚合搜索
POST   /api/resources/:id/revisions 修订校验内容或标签编辑
POST   /api/presentation-actions     已注册报告交互
POST   /api/orchestration            安排 prompt 投递
DELETE /api/orchestration/:id        取消待投递
```

路由 schema 引用各自真源：控制与编排归 [run-lifecycle](run-lifecycle.zh.md)，配置与授权编辑归 [app-configuration](views/app-configuration.zh.md)，目录归 [tool-execution](tool-execution.zh.md)，搜索归 [global-search](views/global-search.zh.md)，报告动作归 [presentation-harness](presentation-harness.zh.md)。历史请求携带会话身份、可选原生游标和有界正整数页大小，保留树关系。记录读取要求具体的 `revision` 查询参数，按 [storage](storage.zh.md) 解析引用。响应为 `{id, revision, kind, encoding, body}`，encoding 为 `utf8` 或 `base64`；元数据与内容均在授权后返回。未装配记录读取器时显式返回能力不可用，不可访问与不存在的记录返回相同的资源不可用响应。原生定位符与凭据值不属于响应字段。

`/api/query` 接受 `{queryId, kind, selection, cursor?, pageSize}`。种类为 `runs`、`invocations`、`probes`、`probe_activity`、`memory`、`memory_links`、`memory_history`、`memory_subscriptions`、`storage`；各类校验领域模块拥有的闭合 schema，拒绝任意 SQL、路径与可执行谓词。`runs` 采用 [run-lifecycle §会话列表](run-lifecycle.zh.md#会话列表) 定义的筛选。响应包含 `{queryId, snapshotRevision, items, nextCursor?, completeness}`，完整性为 `complete` 或 `partial`。游标绑定主体、策略修订、宿主、种类和规范化选择。未知种类返回 `unsupported_query`，持久数据不可用时明确报错，不返回空集合伪装成功。

资源编辑针对获准逻辑资源 ID，接受 `{requestId, expectedRevision, operation, payload}`。操作为编辑文本的 `replace_text` 和 Probe 元数据的 `set_probe_tags`；载荷验证与事务提交遵循 [workspace-editor](views/workspace-editor.zh.md)、[memory](memory.zh.md) 和 [probe-retrieval](probe-retrieval.zh.md)。一个逻辑资源只有一个内容所有者。Provider 凭据、宿主私有路径、策略授权和任意文件系统操作不属于内容编辑。成功修改记录操作者与结果修订。

修改请求 ID 的范围是已认证主体和宿主。同 ID、同规范载荷重试返回原结果，换载荷返回冲突。控制先持久记录才算接受。异步工作返回 202 和请求 ID，同步已提交编辑返回新修订。请求查询返回等待、完成或失败及安全错误和结果引用。网络超时不授权调用方换新请求身份重试。

JSON 失败包含 `code`、安全 `message` 和可选 `requestId`。400 表示无效输入，401 未认证，403 来源未获准，404 资源不可用或不可访问，409 修订／请求冲突，413 超出配置载荷限制，429 有界容量耗尽，503 宿主能力不可用。调用方点名的资源读不出是 404；宿主自己够不着的资源是 503——进程读不了的配置文档属于宿主自身的能力不足，此时答以该状态，而不是答一份 200 把空文档当成用户的文档。错误不泄露受保护资源存在性。修改先校验会话、配置 Origin 和当前资源权限。查询计数、分面与片段在分页和投影前过滤权限。

## 观察帧

`/api/observe` 升级时检查 Origin，会话有效前只接受认证。认证必须在配置心跳周期内完成，每次重连重新认证。撤权关闭相关 socket；畸形和超大帧在访问未检查 JSON 属性前拒绝。

非浏览器连接不必发送认证帧：升级请求上的 bearer 即可认证，宿主在任何帧到达之前说明它解析出的身份。携带宿主无法兑现的 bearer 时升级以 `401` 拒绝，而不是打开一个任何帧都无法认证的连接。不带 bearer 的升级照常放行并等待其认证帧，那是浏览器的路径。

```typescript
interface ExecutionFact {
  id: string; role: "main" | "child" | "fork"; parentId?: string;
  generation: string; state: ExecutionState; revision: number;
}
type WorkspaceEvent =
  | { kind: "execution"; executionId: string; revision: number;
      execution: ExecutionFact }
  | { kind: "native_entry"; executionId: string; revision: number;
      recordRef: string; position: number; parentEntryRef?: string }
  | { kind: "checkpoint" | "invocation" | "presentation" | "usage";
      executionId: string; revision: number; recordRef: string };
type ClientFrame =
  | { type: "authenticate"; token: string }
  | { type: "attach"; requestId: string; runId: string; cursor?: string }
  | { type: "detach"; runId: string }
  | { type: "select"; runId: string; executionId: string;
      presentationInterest: boolean };
type ConnectionState = "connecting" | "live" | "reconnecting" | "offline";
type ServerFrame =
  | { type: "authenticated"; principalId: string }
  | { type: "snapshot"; runId: string; cursor: string; state: RunSnapshot }
  | { type: "event"; runId: string; cursor: string; event: WorkspaceEvent }
  | { type: "delta"; executionId: string; streamId: string;
      part: "text" | "reasoning"; text: string }
  | { type: "caught_up"; runId: string; cursor: string }
  | { type: "reset_required"; runId: string }
  | { type: "connection"; state: ConnectionState }
  | { type: "error"; requestId?: string; code: string; message: string };
```

`connection` 由客户端传输层贡献，不由宿主发送，录制它才能同时重放持久投影和连接呈现。`RunSnapshot` 是执行数据，不等于 [app-workspace](app-workspace.zh.md) 的本地布局快照，其字段归属 [run-observation-attachment](run-observation-attachment.zh.md)。

附着命名什么、其快照枚举什么、其游标绑定什么、事件携带什么、关注与分离如何工作、拒绝与恢复如何表现，归 [run-observation-attachment](run-observation-attachment.zh.md)。游标保留遵循 [storage](storage.zh.md)。授权变化使相关读模型和受保护缓存失效。

`native_entry` 事件携带条目位置与父引用，使客户端按事件排序而非按到达顺序，重放因此与实时流得到相同顺序。

`delta` 指明它增长的是消息的哪一部分，因为读者可能看着到达的两部分不可互换：答案正文与模型的推理块是两个独立内容块，合并它们的客户端在只有一者在增长时说不清是哪一者。该部分取封闭的两种取值而不是自由字符串，未知流因此不会被当作正文渲染。

原生历史观察在公开事件分派之后核对所属 SessionManager，不把 `message_end` 通知假定为叶节点已经追加。记录器将每个确认的原生条目发布为不可变 `session_entry` 记录，并以事务同时登记原生身份和去重的 `native_entry` 事件。保留条目身份与原生位置，不把最新叶节点分配给每个排队消息。每个所属会话合并记录任务，错误保持显式，flush 只确认调用前已接受的工作。

## 失败与恢复检查

检查覆盖端口冲突与实际 origin 发现、令牌重放、错误 Origin、宿主替换、主版本不匹配、能力缺失、撤权和命令待完成时重连。延迟 provider 响应由显式测试闩控制，不使用 sleep，真实 Pi、HTTP、观察与存储仍在链路中。传输中断后必须只有一份持久动作，补齐不重复增量，也不声称执行已停止。
