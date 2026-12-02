# 桌面应用

> - **本文档范围**——定义 Electron 外壳的进程边界、工作台来源、原生能力与生命周期。共享视图层归 [app-workspace](app-workspace.zh.md)，宿主认证归 [host-connection-protocol](host-connection-protocol.zh.md)，应用包的成员归 [build-and-distribution](build-and-distribution.zh.md)。
> - **外壳而非第二应用**——桌面构建加载与 Web 构建相同的 Svelte 工作台；只有原生能力不同。
> - **远程是数据**——远程宿主是数据连接，从不作为文档载入外壳。
> - **窄桥**——preload 暴露具名能力，不暴露文件系统、shell 或任意网络访问。

术语遵循 [concepts.zh.md §Desktop Shell](../concepts.zh.md)。渲染进程以 `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false` 运行。没有渲染进程把远程 HTML 作为主文档载入。

## 进程边界

```text
主进程 ── 拥有窗口、宿主发现、生命周期
     │
     ├─ preload（隔离）── 窄类型桥
     │
     └─ 渲染进程 ── Svelte 工作台，无 Node 访问
```

渲染进程通过与 Web 构建相同的 HTTP 与 WebSocket 契约接收数据。它不读文件、不派生进程、不抓取任意 URL。

## 工作台来源

外壳从固定应用 origin 加载工作台，而不是从宿主 origin 加载。宿主端口在默认端口被占用时会递增，若页面 origin 随之改变，`localStorage` 与 IndexedDB 会因 origin 变化而整体失效，外观、布局与草稿静默蒸发；固定来源把这三者与宿主的实际端口解耦。

该方案在创建任何窗口之前注册为 `standard` 与 `secure`。这两项不是可选修饰：渲染层的 Web 存储在 Electron 的非 standard 方案下不可用，注册晚于窗口创建同样无效。资源由此方案提供，取自应用包内的资源目录，层级归 [build-and-distribution §桌面应用包](build-and-distribution.zh.md#桌面应用包)。

固定来源的代价是每次请求都跨源，因此外壳必须让宿主认识自己的来源，见下节 §凭据。

由于文档与数据分属不同来源，仅以路径表示的请求会解析到只发文档、不应答 API 的方案上。因此渲染层不在调用点拼地址：`app/link/host-request.ts` 的 `hostRequest(input, path, init)` 是唯一调用 `fetch` 的模块，其地址取自 `app/link/host-address.ts` 的 `hostUrlOf`——来源决策与 URL 构造在此合并的唯一之处。调用点只持有路径。

## preload 能力

桥只暴露以下具名操作，别无其他：

```typescript
interface DesktopBridge {
  viewState: {
    read(scope: string): Promise<unknown>;
    write(scope: string, value: unknown): Promise<void>;
  };
  window: {
    openView(intent: ViewIntent): Promise<string>;
    focus(windowId: string): Promise<void>;
    close(windowId: string): Promise<void>;
  };
  external: { open(url: string): Promise<void> };
  host: {
    discover(): Promise<{ origin: string; instanceId: string } | null>;
    start(): Promise<{ origin: string; instanceId: string }>;
    ownedLifecycle(): Promise<"owned" | "attached" | "none">;
  };
  files: { pickOpen(options: { extensions: string[] }): Promise<string[]> };
  notifications: { publish(input: { title: string; body: string }): Promise<void> };
}
```

`ViewIntent` 与 `OpenPlacement` 是 [app-workspace](app-workspace.zh.md) 拥有的类型；桥不定义第二套视图模型，`openView` 接受与 Web 构建相同的意图。`external.open` 只接受 `http` 与 `https`，拒绝其他协议。没有任何操作接受用于读写的文件系统路径、shell 命令或任意 URL 抓取。

## 宿主发现与归属

发现读取私有运行目录并返回已发布的 origin；它从不假定 `4511`，在租约存活时从不启动第二宿主。由本应用启动的宿主为 `owned`；发现已在运行的宿主为 `attached`。

窄桥只为本应用启动的宿主回答 `owned`，只为它发现已在运行的宿主回答 `attached`。既没找到宿主、也没有启动的启动过程回答 `none`，而不借用其中任何一个词：`attached` 会说另一个客户端的宿主在运行，`owned` 会提供一个停止不存在宿主的动作。两种词都不能用于第三种情形，因为两者都会被读成关于某个宿主的事实。

确立 `owned` 需要两个答复，而不是一个。发布记录指明写下它的进程，本应用以该 pid 认出自己的子进程；在已发布 origin 上应答的宿主随后报出记录所指的 `instanceId`——这正是 [storage §Runtime directory](storage.zh.md#runtime-directory) 所说「身份来自已认证握手，而非记录」的含义。两者缺一即可在没有宿主的情况下满足：记录会比被杀死的宿主活得更久，pid 也可能被继承。

| 状态 | 关闭窗口 | 退出应用 |
| --- | --- | --- |
| `owned` | 执行继续 | 执行继续；只有显式动作才停止宿主 |
| `attached` | 执行继续 | 执行继续；宿主不受影响 |

退出应用与停止宿主是两个动作。退出路径从不隐式停止宿主，停止宿主动作在运行前指出它将要中断的执行。

## 远程宿主

远程宿主由用户以 TLS 或隧道配置，并通过 [host-connection-protocol](host-connection-protocol.zh.md) 的连接契约到达。外壳不把远程宿主的 HTML 作为主文档载入，不向远程 origin 授予桌面能力，也不把文档自报的宿主当作权威。远程路径从不解析为本地路径：文件选择与外部打开只作用于本机，远程记录引用通过拥有它的宿主打开。

## 窗口与布局

每个原生工作台窗口都是一个独立的标签页平铺容器。窗口可以为空，可以只有一个标签组，也可以横向或纵向拆分为多个标签组。每个可见组各自显示激活的标签页，可与其他组的内容同时显示。同一窗口内支持所有工作台标签页类型，包括 Run 和 Fork；打开标签页不会打开新的原生窗口。

Web 与 Electron 的共享渲染层负责[工作台布局与标签页行为](app-workspace.zh.md#布局模型)，包括标签栏、固定、复制、分屏、关闭与重开。Electron 管理原生窗口及其边界。应用支持多个原生窗口，各窗口分别恢复自己的标签组、视图状态和侧栏显隐。

- 恢复的边界被夹取到当前已连接的显示器；保存的显示器已不存在时，窗口在主显示器以默认尺寸打开。
- 视图在窗口间移动是原子交接：目标先收到视图状态，源再移除它，且该移动不重发控制动作。
- 用户明确执行恢复窗口命令时，可以创建原生窗口。启动与已保存窗口集合遵循 [app-workspace §恢复与多窗口并发](app-workspace.zh.md#恢复与多窗口并发)。

由外壳派发的关闭——窗口控件、文件菜单——把窗口隐藏而不是销毁，激活应用时再把同一个窗口显示出来。这类关闭可以阻止，隐藏的窗口还能再显示，销毁的不能。窗口在这段间隔里保留自己的布局与活的连接，读者关闭后回来看到的是离开时的样子，而不是重建的。

退出不被拦截。应用菜单与操作系统发起退出，它先经过 `before-quit` 才关窗口，一路关掉的窗口正是它可以销毁的：无条件隐藏会取消退出，应用再也结束不了。

## 系统托盘

托盘是快捷面：承载用户不打开窗口就想触达的动作，外加少量监控。它不是第二个应用，也不是仪表盘。

```text
托盘
├─ 打开 O'Hara
├─ 最近会话      与窗口同一份列表，最近的在前
├─ 新建执行
├─ ─────
├─ 连接          宿主 origin 与连接状态，只读
├─ 需要处理      仅在确有事项需要用户时出现
└─ 退出
```

快捷项镜像窗口已有的动作；托盘不新增窗口没有的动作。最近会话是同一份列表，不是另一份历史。

监控刻意保持很小：连接状态与一个需要处理指示。该指示仅在某个会话等待输入或某次控制失败时出现，并指出是哪个会话，而不是计数。托盘不报告执行数量、用量总量或进度百分比——那些属于窗口，那里有空间读它们。

托盘状态与主窗口状态读取同一份数据与同一套设计令牌；托盘不维护第二份副本，也不定义自己的指标。关闭主窗口既不停止执行，也不退出应用。退出是明确动作，且不隐含停止宿主。

托盘不可用时，同样的入口在主窗口内仍然可达，因此缺少托盘不减少任何能力。

## 通知

会话进入终态、失败或开始等待输入时，通过 `notifications.publish` 发出操作系统通知。通知是让没在看窗口的用户知道有事需要他的方式。

```typescript
interface NotificationRequest {
  kind: "completed" | "failed" | "waiting";
  sessionId: string;
  title: string;
  body: string;
}
```

仅在窗口未聚焦时发出通知。已经在看该会话的用户不需要操作系统重复屏幕上的内容。

正文只携带会话名与结果，绝不携带消息、报告或草稿的内容。通知会出现在锁屏与通知中心，因此按公开信息对待。

激活通知会聚焦窗口并打开它所指的会话。所指会话此后已被归档时，通知仍然打开它；通知是指向会话的指针，不是其状态的副本。

通知属于客户端偏好，可按种类关闭。关闭通知不改变执行，只是不再请求操作系统显示它们。

## 凭据

凭据值通过操作系统钥匙串或 Electron `safeStorage` 存储。两者都不可用时，应用报告安全存储不可用并拒绝以明文持久化凭据；它不会静默降级。

凭据由主进程的会话代理持有。会话代理把一个 bearer 绑定到签发它的 origin，只向该 origin 呈现；比较是整 origin 且不区分大小写，前缀匹配会让形似的 origin 花掉发给真实 origin 的 bearer。

```typescript
interface BrokeredSession { token: string; origin: string }
interface SessionBroker { read(): Promise<BrokeredSession | undefined> }

sessionTokenFrom(input: { origin: string; broker: SessionBroker }): Promise<string | undefined>;
```

`sessionTokenFrom` 对「没有会话」与「会话属于另一个 origin」同样返回 `undefined` 而不抛错：两者的下一步相同，都是报告未找到宿主；抛错会把从未配对过的机器变成启动失败。

会话代理向握手请求呈现 bearer：外壳在 `GET /api/host` 上携带 Authorization，取得已认证身份与已声明能力。凭据值不进渲染进程状态、布局状态、草稿或日志。

### 业务请求的凭据

渲染进程不持有凭据，也不从自身存储取令牌。它与宿主之间的每次 HTTP 请求与观察连接由外壳附加 Authorization：外壳按目标 origin 从会话代理取 bearer，匹配失败则不加。

会话代理的值来自宿主发布在运行目录里的宿主专属凭据，见 [storage §运行目录](storage.zh.md#运行目录)。外壳在附着宿主时读取该文件，因为本机原生客户端直接用它认证，而不经配对令牌交换；配对令牌属于浏览器路径，见 [host-connection-protocol §配对与会话生命周期](host-connection-protocol.zh.md#配对与会话生命周期)。

这意味着外壳必须让宿主认识自己的来源。桌面构建从固定应用 origin 提供打包资源，该 origin 因此登记在宿主的 `trustedClientOrigins` 中，见 [host-connection-protocol §发现与信任](host-connection-protocol.zh.md#发现与信任)。未登记时宿主拒绝业务请求与观察升级，外壳表现为连上端点但不可用，而不是报告未找到宿主——端点确实存在，被拒的是来源。

凭据与来源绑定，外壳只向登记过的那个宿主 origin 呈现它，不作跨宿主复用。它也与存活的宿主绑定：只有当记录所指的进程仍在运行时，窄桥才作答——按 [storage §运行目录](storage.zh.md#运行目录)，记录会比被杀死的宿主活得更久，其旁的 bearer 否则会交给此刻在该端口上监听的任何东西。记录与凭据同理要一起读，两次读之间 origin 变了就不作答。

这项检查决定答案，但不会让其后的间隔消失：宿主可以在窄桥作答与携带该 bearer 的请求真正上线之间退出，在这段路径上再加检查也只是把间隔挪个位置，而不会消除它。残余风险有界的原因在于凭据不是长期有效的秘密——[storage §运行目录](storage.zh.md#运行目录) 让它随宿主进程重新生成，因此签发者退出后才被附上的值认证不了任何东西，该端口上的下一个宿主签发的是另一个值。外壳因此把这段间隔当作有界，而不是当作已关闭。

## 更新

更新替换应用代码。它不在后台重启宿主，不停止运行中的执行，不回滚用户数据。更新所需的宿主重启作为显式动作呈现，并指出它将要中断的执行。

## 验证

Playwright 驱动打包后的外壳，验证窗口恢复夹取、视图原子交接、手势门控的窗口打开，以及退出与停止的区别。渲染进程测试断言桥面与上述接口一致，且没有暴露其他通道。无真实 provider 时，仅以唯一模型替身替换模型响应；Pi、宿主与存储保持真实。
