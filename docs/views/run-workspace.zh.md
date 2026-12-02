# 执行工作台

> - **本文档范围**——定义执行／分叉工作台：会话面、主显示、控制与用量；轨迹由本视图以模态打开，归 [execution-inspector](execution-inspector.zh.md)。传输与应用布局归各自文档。
> - **工作台而非转录**——视图组合会话面与主显示，不是一段带控件的滚动日志。
> - **轨迹是模态**——递归结构按需经检查器查看，不作为页面主体内联渲染。
> - **观察者独立**——查看者丢失只改变连接状态，不改变执行状态。
> - **观察契约**——主执行、子调用与分叉共享观察事实，分别检查控制权限。

术语遵循[概念文档](../../concepts.zh.md)。执行工作台是应用工作台内的一种视图，附着于执行程序提供的执行来源，不拥有宿主，也不代表整个应用。它可以呈现带任务进度或用户主导的分叉对话，不创建 Chat 执行概念。Web 与桌面复用同一视图逻辑。

## 构成

```text
Run 或 Fork 标签页
└─ 执行工作台
   ├─ 执行上下文
   ├─ 会话面
   ├─ 主显示
   ├─ 控制
   └─ 用量计量
```

标签页承载完整的执行工作台。执行上下文展示目标（若有）、执行状态、当前观察的执行，以及当前 Run 或 Fork 的子执行与检查点导航。会话面展示对话轮次、输入和排队的后续消息；主显示展示进展或当前成果。两块内容是并列的：报告不会替换生成它的对话。用量计量与停止、接续、分叉控制属于这个标签页，不挂在窗口级页脚。

在执行上下文中选中子执行，仅改变本视图的观察对象，不打开另一个标签页，也不改变其他视图的目标。子执行与检查点选择、阅读位置和草稿引用按视图保留。读取选择与控制权限的区别见[视图派生与渲染](#视图派生与渲染)。Run 与 Memory 并排时，只有 Run 标签页提供执行控制。

标签页按需以模态打开[轨迹检查器](#轨迹模态)。模态不替换会话面或主显示，也不是标签页内联区域。

## 附着与数据链路

端点发现、认证、HTTP 路由、`ClientFrame`、`ServerFrame` 与连接状态只有一个真源：[host-connection-protocol](../host-connection-protocol.zh.md)；附着命名什么、其快照枚举什么、其游标绑定什么归 [run-observation-attachment](../run-observation-attachment.zh.md)。宿主提供 Web 构建资源，桌面使用打包资源，均不要求 SvelteKit、SSR 或生产前端守护进程。shadcn-svelte 交互基础仍使用上游依赖，不自行重写。

```text
ServerFrame → ObservationSocket → ProjectionStore → deriveViewModel → Component
```

数据链路拥有传输、投影与游标，渲染是派生视图模型的函数。渲染器开启 socket、读宿主记录或推进游标即越过接口。应用组合按已登记宿主和执行区分数据链路；各视图选择独立，两个视图不共享可变阅读位置。关注引用计数防止关闭一个视图分离另一视图。

```typescript
interface ExecutionRow {
  id: string;
  role: "main" | "child" | "fork";
  parentId?: string;
  generation: string;
  state: ExecutionState;
  revision: number;
  /** 宿主接受该执行的时刻；未命名会话据此排序与显示。 */
  startedAt?: string;
  /** 该执行开始时的任务，显示在未命名会话的起始时间旁。 */
  firstTaskSummary?: string;
  /** 早于方向记录方式的行没有该字段，读作未知。 */
  direction?: "retain_task" | "release_task";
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

`apply` 对格式良好的 ServerFrame 全域不抛异常，无法应用时返回原因。`reset_required` 清除受影响持久投影并不带游标重新附着，不将连接改为离线。增量只改临时文本，不推进游标／确认修订。客户端传输贡献的 `connection` 帧同样经过此入口，保留既有状态单入口与可回放性。

## 视图派生与渲染

```typescript
interface SessionTurn {
  entryRef: string;
  role: "user" | "assistant" | "tool";
  label: string;
  body: string;
  streaming: boolean;
  reasoning?: { text: string; redacted: boolean; streaming: boolean };
}
interface MainDisplay {
  kind: "progress" | "report" | "document" | "result" | "empty";
  recordRef?: string;
  revision?: string;
  title?: string;
}
type NewRunReadiness =
  | { kind: "ready"; host: string; profile: ResolvedProfile;
      aboutMe: string; whither: string }
  | { kind: "no_selection"; next: string }
  | { kind: "broken_selection"; selectedId: string; next: string }
  | { kind: "unavailable"; reason: string; next: string };
interface ResolvedProfile { id: string; provider: string; model: string }
interface WorkspaceViewModel {
  connection: { state: ProjectionState["connection"]; lastConfirmedRevision: number };
  unavailable?: { code: string; message: string };
  executions: { id: string; role: "main" | "child" | "fork"; state: ExecutionState;
    selected: boolean; stateToken: string; stateLabel: string; stateShape: string }[];
  session: SessionTurn[];
  mainDisplay: MainDisplay;
  trajectoryAvailable: boolean;
  trajectory: TrajectoryRow[];
  timeline?: TimelineWindow;
  checkpoints: { id: string; executionId: string; resumable: boolean }[];
  resumeChoices: { id: string; executionId: string; resumable: boolean }[];
  controls: { stop: boolean; resume: boolean; fork: boolean; wake: boolean };
  pending: { hostId: string; requestId: string; executionId: string; answer: string; answered: boolean }[];
  refusedRequest?: { requestId: string; code: string; message: string };
  layout: LayoutViewModel;
  commands: ShellCommand[];
  activeView?: ViewViewModel;
  sidebar: WorkspaceSidebarProps;
  input: { available: boolean; effect: "queue" | "activate"; reason?: string };
  newRun: NewRunReadiness;
  usage: {
    observed: Record<"inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens",
      { kind: "known"; value: number } | { kind: "unknown"; reason: string }>;
    estimated: { currency: string; amount: number; profileId: string }[];
    billed: { currency: string; amount: number }[];
    unavailableReason?: string;
  };
  simulated?: SimulatedSource;
}
interface ShellCommand {
  id: string;
  label: string;
  /** The chord that runs it, when one is declared; a palette-only entry has none. */
  shortcut?: string;
  enabled: boolean;
}
interface ViewInputs {
  bodies: ReadonlyMap<string, string>;
  unreadable: ReadonlySet<string>;
  selectedExecutionId: string | undefined;
  heldExecutionId: string | undefined;
  workspace: WorkspaceSnapshot | undefined;
  executions: readonly ListedExecution[] | undefined;
  sessionQueries: SessionQueryStates;
  sessionList: "default" | "archived";
  newRun: NewRunReadiness;
  hostId: string;
  simulated: SimulatedSource | undefined;
  pending: { hostId: string; requestId: string; executionId: string; answer: string; answered: boolean }[];
  overlay: "trajectory" | "palette" | undefined;
  usage: readonly UsageReading[];
}
function deriveViewModel(state: ProjectionState, inputs: ViewInputs): WorkspaceViewModel;
```

每个输入都是必填。漏传一个会得到一个静默丢掉它的视图模型——正文读作未读、待定动作读作已完成——而没有任何东西报告这处遗漏；把字段设为必填，就在唯一的派生处变成编译错误。取值可以合法缺席的字段类型为 `| undefined`，但仍必须传入，所以「必填」指调用方必须点名该输入，不指取值必须存在。`checkpoints` 携带所属执行，使 resume 与 fork 能按「属于所持执行」而非「任意可续」来判定。

`sidebar` 与 `executions` 不在此声明。两者都指会话列表本身，而非本视图派生的东西：`sidebar` 是 [app-workspace §工作台侧栏](../app-workspace.zh.md#工作台侧栏) 的 `WorkspaceSidebarProps`，`executions` 是它的 `ListedExecution` 列表，于是排序、分组与显示共用一种行形状，不再有第二种更窄的形状把这些动作需要的字段漏掉。

`selectedExecutionId` 与 `heldExecutionId` 分开，因为显示与控制读的不是同一件事。显示呈现读者正在观察的执行，因此停止观察后重新显示该运行的默认执行；控制作用在连接所持有的选择上，而 [run-observation-attachment](../run-observation-attachment.zh.md#关注与分离) 在撤回之后仍保留它。用「正在读的选择」派生 `controls`，会出现为 A 显示可停、实际停的是 B。

每个 Run 标签页单独标明拟操作的执行，不以阅读选中项代替操作目标。观察同一 Run 的标签页共享连接持有的唯一执行。要更换连接持有的执行，用户明确选择「使用此执行的控件」，由组合根通过该连接发送 `select`。这只改变持有的选中，不授予操作者权限。聚焦标签页或浏览子执行、检查点和轨迹标记，既不改变连接持有的执行，也不改变任何标签页的操作目标。

只有本标签页标明的目标与连接持有的执行匹配，且操作者获准执行相应动作时，才启用停止、接续或分叉。持有的选中发生变化或被宿主拒绝时，禁用受影响的控件，不把它们改指其他执行。提交使用发起标签页所显示的目标和修订；派发前任一项已变化时，用户需要在更新后的状态下重新操作。

`commands` 是 [app-design-system](../app-design-system.zh.md#键盘) 声明的全部快捷键的唯一清单，由派生产生而不是写进外壳：外壳按它分发，命令面板按它渲染，因此快捷键不可能被处理却无从发现，也不可能被列出却无人处理。`enabled` 报告该命令能否在当前排布上生效——作用于聚焦区域的命令需要一个视图，区域命令需要两个区域，关闭需要有待关闭之物，即打开的浮层或读者可以清除的已陈述选择——所以面板不会提供按下去什么也不发生的条目，也不会隐瞒按键能够执行的条目。面板自身不执行任何动作：选中一条就运行与该按键相同的命令。

派生同步且纯：同状态产生同输出，无 I/O、不读时钟。会话轮次按记录位置和稳定条目身份排序。子执行不作为轮次出现。执行上下文与轨迹模态读取同一份获准的子执行事实，不各自建立投影。

`reasoning` 承载某一轮次中模型自身的思虑。它与正文读取同一份消息内容——推理块是同一条助手消息内文本块的兄弟，不是独立条目——因此继承该条目的授权、位置与留存：不能读这条消息的读者，同样收不到它的推理。消息不含推理时该字段缺席，这与「推理为空」不是同一件事。

`redacted` 说明提供方没有给出文本，只在原位置留有不透明签名。视图报告「发生过推理且被隐去」，绝不把该签名当作思虑渲染，因为一段要回传给提供方的字符串不是给读者看的句子。

轮次推理默认折叠，由读者展开，因此长篇思虑不会把答案挤出表面。推理块上的 `streaming` 与轮次的 `streaming` 分开：只有当提供方先给出答案时，才可能出现轮次已判定而推理块仍在到达的情形，用一个标志代表两者会声称错误的那个仍在流动。

`mainDisplay` 说明工作台正在展示什么，而不是如何渲染。报告是带记录引用与修订的 `report` 显示；仍在工作的执行是 `progress` 显示。主显示为空时视图不把轨迹内联为回退——空显示就是 `empty`，结构留在模态里。

`trajectoryAvailable` 报告所选执行能否打开检查器。所选执行尚无已记录结构时为 false，因此控件被禁用，而不是打开一个空模态。

`app/link/` 拥有网络、投影与视图派生，`app/render/` 拥有样式和事件转发，只从数据链路导入视图模型接口／派生。链路不导入渲染。本地布局 reducer 位于 `app/workspace/`，组合位于 `app/`。禁止共享可变状态或互相导入内部实现。需要新内容时调整声明视图模型或查询接缝，不让组件自行请求。

按视图的编辑状态遵循同一规则，但不并入投影。搜索会话与配置会话各自在派生视图模型旁边发布一个单元，按视图身份寻址，因为它们的值不是投影事实：查询的分页游标、配置草稿与保存所期望的修订都描述某个视图正在做什么，而投影保存运行记录了什么。组件读取该单元并发出意图；组合根拥有会话、其传输与草稿，并在视图关闭时丢弃会话，使已关闭的标签页不会保留无人可见的文本。

投影只有一个入口和一份客户端实现。ObservationSocket 不重复暴露 ProjectionStore 已回答的查询。历史与正文使用 QueryCache，键为 `(hostId, recordRef, revision, authorizationRevision)`，避免不同宿主同引用或撤权缓存碰撞。新修订使旧项失效，授权重置清除有关内容。数据集替换是第三种情形：reset 或 load 给运行一个新身份时，客户端在重新附着之前丢弃上一数据集下读到的正文，因为被替换运行的引用并不指向新数据集中的内容。缓存只保存请求过的正文，不是第二个执行投影；宿主发布事实，不复制客户端投影逻辑。

## 轨迹模态

模态原样承载 [execution-inspector](execution-inspector.zh.md)：检查器拥有泳道、标记、几何、虚拟化、命中检测与选择，模态只拥有放置与关闭。

打开模态不改变所选执行、不分离数据链路，也不暂停会话面的流式输出。关闭后焦点回到打开它的控件。同一执行再次打开时保留模态内的选择，因为选择属于检查器的视图状态，而不属于模态的生命周期。

模态是阅读面，不提供控制动作；停止、接续与分叉仍在工作台控制中，因此用户不会在检查覆盖层里误停执行。

## 控制与视图形态

视图将执行状态与 connecting／live／reconnecting／offline 分别显示。离线视图标明最近确认位置并禁用修改，不暗示执行停止。控制在持久接受前保持待确认，断网后按 `(hostId, requestId)` 成对核对，因为单看 ID 只能在同一宿主内命名一个请求。`controls` 只报告可用性，不构造动作载荷。

停止、接续与分叉使用 [run-lifecycle](../run-lifecycle.zh.md) 的动作和控制所作用那个执行的修订——是所持的那个，不是界面恰好显示的那个。接续要求选择检查点并解释外部效果／当前 Memory 的影响。子调用视图显示消息、工具进度、用量和错误，控制反映调用方拥有的权限。分离、关标签页、移动视图、关应用均不发送停止。

起点询问分叉打开为对话呈现的 `fork` 视图，保留来源和正常工具／递归观察，不把源任务显示为其当前任务。后续消息只有显式提交才成为输入，不自动沿源目标续跑。带任务分叉保留任务呈现。切换阅读形态不改变正在执行的任务；卸载任务属于显式分叉动作。

输入区区分排队 follow-up 与已接受的新轮次。流式输出时用户向上阅读不被强行拉回底部，回到实时输出是明确动作。输入草稿是本地可恢复状态，提交前不是宿主待投递消息。报告结果经公共视图意图打开，渲染／控制归 [presentation-harness](../presentation-harness.zh.md)。

## 用量计量

每次 provider 响应按执行／会话／尝试身份计量。根总量包括后代，不再将同一调用当作父用量叠加。缺失用量显示未知，不当作零。失败／取消尝试只要报告用量就保留。估算费用记录所用价格配置，按币种分组，不隐式换汇。Provider 缓存 token 在乘价前规范为互斥费用类别，并保留原始用量。实际账单要求独立 provider 依据，缺失时不可用，不复制估算值。

## 其他应用视图

这些视图可从本视图到达，但不保存在执行投影中。

| 视图 | 归属 |
| --- | --- |
| 配置 | [app-configuration](app-configuration.zh.md) |
| CLI 浏览 | [toolset-browser](toolset-browser.zh.md) |
| 首次与上下文引导 | [user-guide](../user-guide.zh.md) |

全局标签页与平铺遵循应用工作台，不强制固定执行布局。

## 可观测行为

录制帧应重放出相同视图模型，包括客户端贡献的连接帧。浏览器与 Electron 检查独立复制视图、连接／执行状态区分、待控制核对与来源独立的分叉；检查点警示与关闭不停止属契约，目前没有任何检查执行它们。真实 SDK／扩展构造遵循 [pi-integration](../pi-integration.zh.md)，模型响应替身不替换真实会话、记录或观察传输。
