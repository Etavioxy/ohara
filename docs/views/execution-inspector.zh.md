# 执行检查器

> - **本文档范围**——定义读者如何按时间检查执行结构与进展；视图身份、Tab 落位与恢复归 [app-workspace](../app-workspace.zh.md)，状态迁移归 [run-lifecycle](../run-lifecycle.zh.md)。
> - **结构来自记录**——泳道与标记由已记录的执行关系和原生条目派生；检查器不绘制任何未被记录的调用。
> - **单一深模块**——小 Interface 接受数据源、视口与选择；布局、虚拟化与命中检测留在内部。
> - **缺失不是零**——缺失时刻或未记录边界渲染为未知，不渲染为窗口边缘的时刻。

术语遵循 [concepts.zh.md §Trajectory、§Trajectory Timeline、§RLM Invocation 与 §Checkpoint](../../concepts.zh.md)。检查器在执行工作台视图内呈现**轨迹时间线**；该概念由[概念文档](../../concepts.zh.md)拥有，本文档只拥有其渲染契约——几何、虚拟化、命中检测与选择。它是 [storage](../storage.zh.md) 与 [rlm-runtime](../rlm-runtime.zh.md) 所拥有记录的阅读面；它不拥有执行状态，也不启动、停止或引导任何执行。

## 视图契约

检查器是 `run` 与 `fork` 视图类型。下列 Interface 是 [app-workspace §视图身份与导航](../app-workspace.zh.md#视图身份与导航) `ViewDescriptor` 的 `viewState` 载荷；视图身份、落位与恢复由该文档拥有，不在此重复声明。

```typescript
interface ExecutionInspectorViewState {
  zoom: { unit: "day" | "hour" | "minute" };
  scroll: { leftMs: number; topPx: number };
  selectedMarkId?: string;
  expandedExecutionIds: string[];
  laneOrder: "start" | "depth";
  filters: { kinds: TimelineMarkKind[]; onlyUnsettled: boolean };
  textFallback: boolean;
}
```

`scroll.leftMs` 记录恢复时使用的视口左缘，不是缩放焦点。恢复视图恢复该状态并重新读取记录，不重放控制动作。

## 时间线模型

一条泳道是一个执行；一个标记是该泳道上的一条已记录事件。子执行与 Fork 泳道按已记录父关系嵌套，不另成第二个列表。

```typescript
type TimelineMarkKind = "message" | "tool_call" | "tool_result"
  | "probe_published" | "checkpoint" | "invocation_start"
  | "invocation_end" | "control";

type TimelineMarkState = "pending" | "running" | "waiting" | "limited"
  | "settled" | "failed" | "cancelled";

interface TimelineMark {
  markId: string;
  executionId: string;
  kind: TimelineMarkKind;
  at?: string;
  interval?: { start?: string; end?: string };
  state: TimelineMarkState;
  label: string;
  recordRef?: string;
}

interface TimelineLane {
  executionId: string;
  role: "main" | "child" | "fork";
  parentExecutionId?: string;
  depth: number;
  state: TimelineMarkState;
  startAt?: string;
  endAt?: string;
  marks: TimelineMark[];
}
```

`markId` 跨读取稳定：由产生该标记的记录身份派生，因此同一窗口重读得到相同标识，选择在刷新后仍有效。记录不携带时刻时 `at` 缺失，该标记放入显式未知时间槽，不放在窗口起点。区间缺一端时向该方向渲染为开放区间。

`waiting` 与 `limited` 是可读状态，不是装饰。等待中的泳道显示等待原因与已持续时长；受限泳道显示限制留下的未解决工作。两者都不渲染为成功，也不在时间线其余部分推进时被隐藏。

## 视觉形态

时间线在同一表面上呈现递归结构与时间顺序。两者不是可切换的两种模式，也不是一棵树加一份独立转录。

```text
时间 ──────────────────────────────────────────▶
main      ●──────●──────────●────────────●
child-a            ●────●
child-b            ●──────────────●
child-a/grandchild        ●──●
未知时间槽  ○  ○
```

横轴是时间，纵轴是执行泳道。一条泳道是一次执行；子执行与分叉泳道按记录的父子关系嵌套在父泳道之下，而不是并列成第二份列表。沿一条泳道向下读，得到该执行按时间排列的记录；横向跨泳道读，得到递归结构。嵌套表达递归，标记顺序表达时间；两者不互相替代，也不允许只保留其中一个。

条带表示执行区间，点表示单个已记录事件：消息、工具调用与结果、检查点、Probe 发布、调用开始与结束、控制动作。并行执行在同一时间段内并列显示。等待显示为区间内的空档，并标注原因与已等待时长。失败与取消在条带上以终止形态结束，绝不画成正常完成。

缩放从「这一天做了什么」逐级深入到一次调用。缩放保持读者关注的时刻不动，而不是以窗口边缘为锚。选中一个标记打开其详情，不把正文塞进图形。

没有记录时刻的标记放在独立的未知时间槽，不放在窗口起点。

线性文本经过不是第二个视图，而是同一份布局结果的另一种呈现：它按时间顺序列出标记，带泳道标签、状态与种类，并暴露相同的选择与激活行为。两种呈现对顺序与身份的判断必须一致，因此它们读同一份布局结果，而不是各自推导一遍。

## 模块深度

时间线由本项目自己实现，不套用树图或图形库，也不把绘图细节暴露给调用方。

对外只暴露四类东西：执行数据、视口、选择、操作意图。调用方提供数据源与视口，读取当前帧，询问某个坐标命中了什么，订阅帧变化，转发选择与激活意图。接口里没有布局选项、没有泳道几何、没有渲染回调、没有缩放策略参数。

布局、增量更新、虚拟化、缩放换算、命中检测、键盘导航、文本回退全部收在模块内部。深度来自小接口承载丰富行为，而不是来自代码本身复杂：调用方不需要知道泳道如何排布、可见区域如何裁剪、标记如何合并，也能得到正确结果。

布局是纯函数：给定窗口、视口与泳道顺序，返回相同结果，不读时钟、不做 I/O。虚拟化是内部实现，只有与视口相交的泳道与标记被物化，同时报告总范围，使滚动条在内容分页载入时保持稳定。

数据源是一个接缝：一次读取有上限，达到上限时报告截断与续读位置，界面显示截断而不是把部分窗口当作完整窗口。授权在数据源返回之前完成，模块不会收到一个必须先隐藏的标记。

读取失败不清空上一帧，截断不冒充完整，未知时间不落在窗口起点。这三条是模块自身的责任，不依赖调用方补救。

## 相互定位

时间线、线性文本经过与 Probe 来源三者指向同一批记录，任意一处选中都能定位到另外两处。

从时间线的标记可以打开对应的文本位置与产生它的来源；从文本可以回到它在时间线上的位置；从 Probe 可以回到发布它的执行与那次调用的位置。

定位是导航，不是重新执行：跳到某个位置不重放该位置的动作，也不改变执行状态。

## 数据源

模块只经一个接缝读取，其余均为内部实现。

```typescript
interface TimelineWindowQuery {
  rootRunId: string;
  from: string;
  to: string;
  kinds: TimelineMarkKind[];
  maxMarks: number;
}

interface TimelineWindow {
  lanes: TimelineLane[];
  truncated: boolean;
  continuation?: string;
}

interface TimelineSource {
  readWindow(query: TimelineWindowQuery): Promise<TimelineWindow>;
}
```

`maxMarks` 限定单次读取。达到上限时窗口报告 `truncated` 与 `continuation`；检查器显示截断，不把部分窗口静默呈现为完整。授权由数据源在返回标记前施加，检查器不会收到必须隐藏的标记。

## 模块 Interface

```typescript
interface ExecutionTimeline {
  setSource(source: TimelineSource): void;
  setViewport(viewport: TimelineViewport): void;
  setSelection(selection: TimelineSelection | null): void;
  frame(): TimelineFrame;
  hitTest(point: TimelinePoint): TimelineHit | null;
  subscribe(listener: (frame: TimelineFrame) => void): () => void;
}
```

Interface 不携带布局选项、泳道几何或渲染回调。`frame()` 返回当前视口已物化的行；`hitTest` 把点映射到标记、泳道或空白区域。布局是窗口、视口与泳道顺序的纯函数：

```typescript
function layoutTimeline(input: TimelineLayoutInput): TimelineLayoutResult;
```

`layoutTimeline` 不读时钟、不做 I/O，相同输入返回相等结果。虚拟化在内部：只物化与视口相交的泳道与标记，结果报告总范围，使内容分页载入时滚动条保持稳定。

## 交互

缩放改变 `unit` 并更新 `leftMs`，让焦点时刻保持同一横向位置。指针在时间轴上发起缩放时用指针所指时刻；其余入口使用可见所选标记的已记录时刻，没有这样的时刻则用视口中心。滚动改变阅读位置，不改变选择。

选择是单个标记或泳道。键盘导航在泳道内按时间顺序移动标记，用纵向键跨泳道移动，用激活键打开所选记录，用取消键清除选择。指针与键盘产生相同选择。筛选、折叠或读取不完整可以使选择暂时不可见；标明其不在可见范围并保留身份。确认记录不存在时清除选择。权限撤销时清除选择及详情，并丢弃仍会暴露该记录的画面。

续读截断窗口将获准记录补入原窗口，不跳动视口或更改选择。从文本或 Probe 证据定位时，读取目标窗口并显露同一稳定标记；需要解除筛选时说明原因。目标不可用时报告状态，不跳到附近事件。

打开标记记录是转发给视图层的意图，不是检查器自己执行的导航。检查器不开 socket、不取记录、不推进任何游标。

## 空、失败与等待状态

| 情形 | 呈现 |
| --- | --- |
| 窗口内无执行 | 空状态，写明窗口范围并提供放宽范围的操作 |
| 有执行但范围内无标记 | 绘制泳道并显示「该范围内无已记录活动」带 |
| 读取失败 | 错误状态，保留上一帧，重试重读同一窗口 |
| 读取被截断 | 可见截断提示与从 `continuation` 继续的操作 |
| 标记无时刻 | 放入未知时间槽，标注为未记录时间 |
| 执行等待中 | 泳道显示等待原因与已持续时长 |
| 执行受限 | 泳道显示未解决工作与使其停止的限制 |

读取失败时仅保留仍获准的上一帧。截断窗口不呈现为完整范围。

## 文本回退

`textFallback` 置位或图形渲染不可用时，检查器渲染线性文本表示：按时间顺序列出标记的泳道标签、状态、类型与标签，并提供相同的选择与激活行为。回退是同一布局结果的呈现，不是第二次派生，因此两种呈现的顺序与身份一致。

## 调试边界

检查器保留可观察执行事实与断点语义所需的记录位置：每个标记携带稳定的 `markId`、执行身份，以及已记录时的时刻与区间。由这些寻址的位置是持久的，因此后续调试面可以引用它而不必重新定义记录模型。

```typescript
interface DebugPosition {
  markId: string;
  executionId: string;
  at?: string;
  recordRef?: string;
}
```

边界不包含交互式单步、变量检查与调用栈浏览。这些是缺席而非占位：界面不提供入口，也没有占位控件暗示即将可用。保留位置模型不等于拥有调试器。

## 验证

验证使用已记录窗口，不使用运行中的执行。同一记录窗口经 `layoutTimeline` 重放两次得到相等结果；同一窗口换视口得到相同标记标识。含无时刻标记的窗口把它放入时间槽，绝不放在范围起点。截断窗口报告截断与接续。键盘与指针选择产生相同 `TimelineSelection`。文本回退与图形帧按相同顺序列出相同标记。任何验证步骤都不要求运行中的 Agent。
