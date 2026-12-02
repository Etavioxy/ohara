# 应用工作台

> - **本文档范围**——定义视图身份、标签页放置、分屏布局、导航、界面历史与恢复；执行行为归 [run-lifecycle](run-lifecycle.zh.md)，原生集成归 [desktop-app](desktop-app.zh.md)。
> - **内容独立**——移动或恢复视图不重复产生该内容的业务操作。
> - **本地连续性**——布局和阅读状态属于设备档案，不属于远程执行宿主。

术语遵循[概念文档](../concepts.zh.md)。应用工作台容纳内容视图；执行工作台只是其中一种视图，不等于整个应用。Web 与桌面使用相同视图注册表和布局引擎。工作台窗口是承载零个或多个标签页的布局容器，不是执行概念，也不拥有任何执行的存续。

## 视图身份与导航

```typescript
type ViewKind = "home" | "run" | "fork" | "probe" | "memory" | "search"
  | "toolset" | "storage" | "configuration" | "presentation" | "editor";
interface ViewTarget {
  recordRef?: string;
  revision?: string;
  anchor?: string;
}
interface ViewDescriptor {
  viewId: string;
  hostId: string | null;
  kind: ViewKind;
  target: ViewTarget;
  viewState: Record<string, unknown>;
  draftRef?: string;
}
type OpenPlacement = "current" | "tab" | "split-left" | "split-right"
  | "split-up" | "split-down" | "window";
type OpenViewPlacement =
  | { placement: "current"; destinationGroupId?: never; duplicateView?: never }
  | { placement: "tab"; destinationGroupId?: string; duplicateView?: boolean }
  | { placement: Exclude<OpenPlacement, "current" | "tab">;
      destinationGroupId?: never; duplicateView?: never };
type ViewIntent =
  | ({ kind: "open"; view: Omit<ViewDescriptor, "viewId"> } & OpenViewPlacement)
  | { kind: "activate"; viewId: string }
  | { kind: "retarget"; viewId: string; recordRef: string }
  | { kind: "move"; viewId: string; destinationId: string; index: number }
  | { kind: "close"; viewId: string }
  | { kind: "pin_tab"; viewId: string; pinned: boolean }
  | { kind: "close_tabs"; groupId: string; mode: "others" | "unpinned"; keepViewId?: string }
  | { kind: "restore_closed" }
  | { kind: "request_submitted"; hostId: string; requestId: string }
  | { kind: "request_settled"; hostId: string; requestId: string }
  | { kind: "navigate"; viewId: string; direction: "back" | "forward" }
  | { kind: "search_filters"; viewId: string; criteria: SearchCriteria }
  | { kind: "session_archive"; sessionKey: WorkspaceSessionKey;
      archived: boolean; displayName?: string }
  | { kind: "restore_default_layout" }
  | { kind: "clear_history" };
```

注册表统一拥有各视图类型的身份、标题、能力与校验。`hostId` 固定已登记的宿主身份，不是任意 URL；只有不依赖宿主的设置起点和首页可以为空。本构建没有可读的登记记录，所以客户端陈述它被服务的来源并标明二者的差别：在登记身份存在之前，`hostId` 就是服务来源；本构建因此记录这一缺口，不把来源说成登记。目标使用经过授权的逻辑引用，不接受宿主私有文件路径。领域视图只声明自己的可序列化 `viewState` 与支持的意图。未知视图类型保留为可恢复的不可用视图，不执行恢复数据。

`activate` 切换某个区域显示哪个视图，不改变它的位置；`retarget` 把视图重新指向它现在读取的记录——数据集替换使运行换了身份，读它的视图跟着换，而视图自身的身份与阅读状态不变。被替换目标的 `revision` 与 `anchor` 一并丢弃，不随视图带过去：它们指向的是那个已经不存在的数据集里的内容；而视图自己的筛选、查询文本与展开状态描述的是读者在找什么，因此保留。

引用链接、搜索结果与可检查对话框共享打开位置菜单和键盘动作。打开意图先确定放置方式，再决定是否复用视图：

- **默认打开（`tab`）**：在当前窗口复用宿主、视图类型、资源引用和目标修订相同的标签页。优先使用焦点组中的匹配项，其次按布局与标签顺序取第一个匹配项。没有匹配项时在焦点组新开标签页。
- **在当前标签页打开（`current`）**：在焦点标签页内导航。如果该页已固定，无关导航改在同组新开标签页。没有激活标签页时在焦点组新建。
- **显式放置**：分屏或在新窗口打开时，在指定位置创建独立视图。`tab` 带 `destinationGroupId` 时只在指定组内复用；如果该组已不存在，报告放置失败，不退回其他组。`duplicateView` 始终创建独立视图。移动已有标签页是独立意图。

锚点用于定位目标修订内的内容，不决定标签页身份。复用时，显式锚点会导航到指定位置，并将原位置记入该标签页的历史。不带锚点的打开操作保留阅读位置。`navigate` 意图恢复前一个或后一个描述符，包括宿主、目标和阅读位置，不影响其他标签页。新导航只清空本标签页的前进历史。

## 布局模型

```typescript
type LayoutNode =
  | { kind: "tabs"; id: string; viewIds: string[]; activeViewId?: string }
  | { kind: "split"; id: string; axis: "horizontal" | "vertical";
      ratio: number; first: LayoutNode; second: LayoutNode };
interface WorkspaceWindow {
  windowId: string;
  root: LayoutNode;
  focusedGroupId: string;
  presentation: "native" | "browser";
  bounds?: { x: number; y: number; width: number; height: number };
  sidebarVisible?: boolean;
  sidebarMode?: "index" | "session-search" | "recent";
  sessionFilter?: WorkspaceSessionFilter;
  expandedSessionGroups?: string[];
}

type WorkspaceShellIntent =
  | { kind: "set_sidebar_visible"; windowId: string; visible: boolean }
  | { kind: "set_sidebar_mode"; windowId: string;
      mode: "index" | "session-search" | "recent" }
  | { kind: "set_session_filter"; windowId: string; filter: WorkspaceSessionFilter }
  | { kind: "set_session_group_expanded"; windowId: string;
      groupId: string; expanded: boolean };
```

`sidebarVisible` 是所属窗口的设备本地呈现状态。新窗口或缺少此字段的旧快照使用 `true`。外壳意图通过工作台状态保存明确的取值，不改变平铺树、获得焦点的标签组、激活视图或宿主附着。

`sidebarMode`、`sessionFilter` 与 `expandedSessionGroups` 是同一类状态，走同一条路径：设备本地、归一个窗口所有、经工作台状态保存、随该窗口恢复。缺少它们的窗口从 `index` 开始，筛选为空，没有任何分组展开。恢复它们只是重建读者当时看到的东西：除该窗口本来显示的那一页之外不替读者请求宿主列表，也不计为打开。改变任何一项都不是导航，也不创建视图。

**工作台窗口**是顶层承载面，拥有一棵平铺树。分屏节点排列区域；每个叶节点是一个标签组。组内标签页按顺序排列，非空组有一个激活的标签页。同一窗口可以同时显示多个标签组各自激活的标签页。获得焦点的组决定布局快捷键作用在哪里，不会取消其他组内可见视图的激活状态。

```text
窗口
└─ 平铺树
   ├─ 标签组
   │  ├─ 标签页 → 首页视图
   │  └─ 标签页 → 执行工作台
   └─ 标签组
      └─ 标签页 → 呈现视图
```

每个标签页放置一个视图。组的 `viewIds` 按显示顺序记录这些放置项，`activeViewId` 指向正在显示的视图。移动标签页改变放置，保留视图身份、目标和阅读状态；复制标签页则为同一目标建立另一个视图身份及独立状态。关闭最后一个标签页不会关闭窗口；空窗口是合法状态。**工作台状态**保留窗口列表，不假定只有一个隐式窗口。

比例必须有限且严格处于零和一之间，渲染时按可访问的最小内容尺寸夹取。同一视图身份在已保存窗口集合中只出现一次；同目标的复制视图使用不同视图身份。分屏保留原标签组，并在指定方向加入选中视图。关闭最后一个标签页时折叠空分支；关闭窗口内最后一个视图时窗口变空而不被销毁，关闭最后一个窗口后保留首页。区域最大化是可逆的呈现状态，不销毁其他视图。

标签页支持重排、固定／取消固定、复制视图、关闭、关闭其他、关闭未固定页与重新打开已关闭页。拖动预览随候选落点更新，显示目标位置与方向，源标签页留在原处。放置成功后标签页移至已确认的目的地；取消或被拒时撤下预览，标签页留在源位置。减少动态效果时按上述状态直接更新，不做位移过渡，仍显示目标、焦点及等待或失败反馈。键盘提供不依赖拖动的等价操作。切换激活标签页保留其余视图状态。窄窗口收起默认构成里的文档列，并保留已保存的平铺布局，不将其覆写为单栏；收起的是哪个区域归 [app-experience](app-experience.zh.md#默认构成)。

视图可以从窗口拖出成为新窗口、在已有窗口之间移动，或在显示器之间移动。跨窗口移动使用一个传递身份，目的窗口确认取得视图所有权前源窗口保留视图；创建失败时视图留在原处，重试确认不产生重复标签页。原生与浏览器窗口能力遵循 [desktop-app](desktop-app.zh.md)；浏览器阻止弹窗时显示放置失败，视图留在原处，不静默丢视图。

## 工作台外壳组件契约

共享渲染层按工作台窗口组成外壳。面向用户的排布见 [app-experience §共用外壳](app-experience.zh.md#共用外壳)。

### 工作台侧栏

侧栏接收一份列表的可直接显示条目，选择条目发出带目标的打开意图，不发宿主请求。工具栏开关独立于侧栏保持挂载。

```typescript
type WorkspaceOpenIntent = Extract<ViewIntent, { kind: "open" }>;
interface WorkspaceSidebarEntry {
  id: string;
  label: string;
  detail?: string;
  open: WorkspaceOpenIntent;
}
interface WorkspaceSessionKey {
  hostId: string;
  executionId: string;
}
interface WorkspaceSessionEntry extends WorkspaceSidebarEntry {
  sessionKey: WorkspaceSessionKey;
  /** 本设备是否把该会话排除在默认列表之外。 */
  archived: boolean;
}
type WorkspaceSessionGroup = {
  id: string;
  source: WorkspaceSessionEntry | { label: string };
  forks: readonly WorkspaceSessionEntry[];
  expanded: boolean;
};
interface WorkspaceSessionFilter {
  text: string;
  kind: "any" | "run" | "fork" | "chat";
  startDateRange?: { firstDay: string; lastDay: string }; // inclusive local YYYY-MM-DD
}
/** 本设备打开过的一个对象，以标识它的东西为键，而不是以某行显示为键。 */
interface WorkspaceRecentEntry {
  hostId: string;
  kind: "session" | "probe" | "memory" | "report";
  /** 逻辑授权目标：一次执行、一条 Probe 记录、一条 Memory 记录或一个报告修订。 */
  targetId: string;
  /** 上次显式打开时记录的打开意图，重新打开无需额外查询。 */
  open: WorkspaceOpenIntent;
  openedAt: string;
}
/**
 * 一行在命中字段里的标记区间，归一化沿用聚合搜索。
 * `start` 与 `end` 是 UTF-16 码元偏移，指向该字段这一行实际显示的字符串，
 * 因此渲染层用它自己的字符串下标标记，不切字节。
 */
type WorkspaceMatchSpan = { field: "label" | "detail"; start: number; end: number };
interface WorkspaceSidebarProps {
  panelId: string;
  visible: boolean;
  mode: "index" | "session-search" | "recent";
  /** 分组条目；其余模式不分组，此处为空。 */
  sessions: readonly (WorkspaceSessionEntry | WorkspaceSessionGroup)[];
  /** 搜会话的平铺条目，带出这一行命中在哪里的区间。 */
  matches: readonly (WorkspaceSessionEntry & { marks: readonly WorkspaceMatchSpan[] })[];
  /** 最近访问的平铺条目：会话以及本设备打开过的其他对象。 */
  recent: readonly WorkspaceSidebarEntry[];
  sessionState: "loading" | "ready" | "partial" | "unavailable";
  earlier: "available" | "loading" | "failed" | "exhausted";
  sessionList: "default" | "archived";
  sessionFilter: WorkspaceSessionFilter;
  onSessionFilterChange(filter: WorkspaceSessionFilter): void;
  onModeChange(mode: "index" | "session-search" | "recent"): void;
  onGroupExpansionChange(groupId: string, expanded: boolean): void;
  onShowEarlier(): void;
  onSessionListChange(list: "default" | "archived"): void;
  onSessionArchiveChange(sessionKey: WorkspaceSessionKey, archived: boolean): void;
  onOpen(intent: WorkspaceOpenIntent): void;
}
interface WorkspaceSidebarToggleProps {
  panelId: string;
  visible: boolean;
  onVisibilityChange(visible: boolean): void;
}
```

开关使用按钮，`aria-controls` 指向 `panelId`，`aria-expanded` 对应 `visible`；按下时请求相反的值。侧栏使用对应的 ID，关闭时从键盘导航和辅助技术中隐藏。外壳用本窗口的 `windowId` 将回调转换成 `WorkspaceShellIntent`。会话列表处于 `ready` 且无条目时显示空态，与加载中、部分覆盖和不可用区分。归档回调携带会话所属的已登记宿主和执行身份，不使用显示行 ID 或标签。组合根按该键更新设备本地工作台状态中的 `sessionArchive`，不发宿主请求。

三种模式共用这块面板、它的滚动容器与四种状态，而不共用行。`sessions` 是只有索引使用的分组形状，`matches` 是只有搜会话使用的平铺形状，`recent` 是只有最近访问使用的平铺形状，因此组件无法把一种模式的行按另一种的排布渲染出来。切换模式是在原处换一份列表，不是导航，也不创建视图。

| 模式 | 形状 | 排序 | 提供 |
| --- | --- | --- | --- |
| `index` | 按来源 Run 分组 | 会话开始时间 | 分组展开、归档 |
| `session-search` | 平铺，逐行标记命中 | 会话开始时间 | 筛选、归档 |
| `recent` | 平铺，含会话与其他打开过的对象 | 本设备最近一次显式打开 | — |

组合根按配置的侧栏范围提供获准分组、分页状态和打开意图。`runs` 选择里的宿主范围取自 [宿主连接协议 §协商](host-connection-protocol.zh.md#协商) 中宿主自报的 `hostId`，而不是本构建里视图目标所用的「服务来源」`hostId`：两者是不同的值，用来源去限定会在身份持久的宿主上选不到任何一行。宿主未声明 `workspace_queries` 即表示它没有提供这个列表，侧栏据此说明，而不是报告路由的拒绝。所选模式和会话筛选归各窗口所有。索引与搜会话分别保留分页，因为分页属于查询；分组展开只属于索引，另外两种模式不分组。搜索词、类型或日期变化只重查搜会话；归档模式或宿主范围变化使两个列表都失效。答复只应用于发出请求的模式及条件，不复用已替换查询的游标。渲染层发出筛选变化，组合根按配置时区把选中的一天或含首末日的日期范围解析为半开时间区间。

侧栏筛选不记为 `filter_change` 操作：那一类指视图自己的筛选，带 `viewId`，而侧栏不是视图。日志经由上面的外壳意图记录结果的 `sidebarMode`、`sessionFilter` 与 `expandedSessionGroups`，恢复时读回的也是它们。

日期范围整段生效或整段不生效。已保存的筛选可能带有本构建解析不了的一天，只发出能解析的那一端，等于按读者没有确认过的日期收窄列表，而两个控件都还显示着日期；此时丢掉日期收窄，筛选的其余部分照常生效。

命中以区间形式落在行上本来就显示的文本里，标记因此只是渲染动作，无法与它所属的行不一致。组合根按 [聚合搜索 §Ngram 存储](views/global-search.zh.md#ngram-存储)的方式归一化与匹配，并把每个区间扩展到原文的整字素。命中落在行上不显示的字段时，该字段作为这一行的 `detail` 连同区间一并给出，因为没有可见理由的条目说不清自己为什么在这里。

最近访问归设备档案，以 `(hostId, kind, logical target)` 为键记录上次显式打开的位置，不保存记录正文或片段。展示或打开条目前按当前权限复查；撤权时清除受影响的标签和目标。

条目只由一次显式且成功的打开写入：读者点名要那个对象，且宿主或设备状态予以确认。恢复保存的窗口、后台刷新列表、应用布局变化、重新激活已打开的标签页，都不写条目。重新打开同一逻辑目标把已有条目移到最前并替换其打开意图，而不是新增一行。首页、配置与搜索不是最近访问对象，打开它们不写入任何条目。

### 窗口控件与布局组件

| 组件 | 接收 | 发出 |
| --- | --- | --- |
| 宿主连接指示器 | 宿主标签、连接状态 | — |
| 命令面板 | 可用命令、打开状态 | 关闭、调用命令 ID |
| 工作台标签栏 | 组 ID、标签顺序、激活视图 ID | 视图与标签意图 |
| 分屏框架 | 布局树、焦点组 | 聚焦组、拆分、调整尺寸意图 |

工作台标签栏组合通用标签页基础件，以视图身份发出激活、关闭、固定和移动意图，不直接修改描述符。分屏框架在每个可见组放置激活视图的内容，不选择视图目标。组合根根据当前焦点与可用性解析命令面板发出的命令。键盘与焦点行为遵循 [app-design-system §键盘](app-design-system.zh.md#键盘)。

命令面板的命令集是封闭的。除既有的布局与标签命令外，它给每个工作台目的地一条命令，另加一条开工命令：

| 命令 | 启用条件 |
| --- | --- |
| 搜索 | 始终可用 |
| Probe | 始终可用 |
| Memory | 始终可用 |
| 存储 | 始终可用 |
| Toolset | 始终可用 |
| 配置 | 始终可用 |
| 新建 Run | 已配置宿主，且有一份已选定且可解析的模型配置 |

目的地命令按「视图能否打开」启用，不按「宿主能否填满」启用：能力或连接缺失时由视图陈述自己的不可用理由，目的地因此不会仅因当前宿主服务较少就不可达。**新建 Run** 是例外，一个开不出 Run 的对话框无事可做；它继续列出并给出理由，且不自行更换宿主。没有标签页时**新建 Run** 仍可用。这些命令按普通的打开位置把目的地开成视图；它们不是第二套导航机制。

## 状态与有意义的操作

```typescript
interface ViewNavigation {
  viewId: string;
  back: ViewDescriptor[];
  forward: ViewDescriptor[];
}
interface WorkspaceSnapshot {
  schemaVersion: number;
  revision: number;
  profileId: string;
  views: ViewDescriptor[];
  windows: WorkspaceWindow[];
  lastFocusedWindowId?: string;
  pendingRestoreWindowIds?: string[];
  closedWindows: WorkspaceWindow[];
  sessionArchive?: (WorkspaceSessionKey & { archived: boolean; displayName?: string })[];
  pinnedTabIds?: string[];
  navigation?: ViewNavigation[];
  recent?: WorkspaceRecentEntry[];
  pendingRequestRefs: { hostId: string; requestId: string }[];
}
interface WorkspaceOperation {
  operationId: string;
  at: string;
  kind: "page_open" | "page_close" | "page_move" | "navigate"
    | "layout_change" | "filter_change" | "selection_change" | "retarget"
    | "session_archive"
    | "history_cleared"
    | "draft_saved" | "request_submitted" | "request_settled"
    | "window_open" | "window_close" | "window_move";
  viewId?: string;
  windowId?: string;
  subjectRef?: string;
  hostId?: string;
  requestId?: string;
}
```

每个设备档案保存快照和有序界面操作日志。导航、开关视图、放置、有意义的筛选、确认选择和草稿保存均记录；鼠标移动与逐 token 显示不独立记条目。连续滚动、缩放、调整大小与输入合并为最近可恢复状态。请求引用在提交被呈现为留存之前先被记录。该日志不是轨迹，不能用于重放外部副作用。

工作台快照与草稿保存在页面自己 origin 下的事务化 IndexedDB 里：Web 构建的页面 origin 是宿主 origin，桌面构建的是固定应用 origin。保存成功以事务提交为准，不依赖退出回调；后台／关闭事件只请求额外刷新，不是唯一保存时机。草稿正文置于由 `draftRef` 定位的私有修订存储中，共享快照和普通操作条目不包含正文。凭据与秘密字段输入不进入这些存储。存储失败时当前视图仍可用，明确显示未保存并提供安全的草稿导出。

各视图按需保存查询词、对象／标签／日期筛选、排序、展开节点、语义滚动锚点、时间范围、缩放、选中事件和草稿引用；不保存 DOM、socket、函数或已缓存授权决定。工作台偏好与历史可以独立于宿主记录清除。撤销布局或导航只影响本地；反向修改远程文档或执行动作必须使用对应领域的显式操作。

## 恢复与多窗口并发

恢复载入最近提交的快照，事务迁移已识别的结构版本，校验视图和布局引用，再重新认证宿主。不支持的版本保留供恢复，不直接覆盖。无法解析的引用显示不可用视图，并提供重试、移除和打开来源。建立当前授权前不显示敏感缓存；权限重置清除有关缓存正文和片段，只在安全时保留不带正文的导航目标。

宿主按登记身份核对，同一地址返回不同宿主身份时不自动信任。断开的宿主保留带过期标识的最近确认位置。待完成请求按 `(hostId, requestId)` 成对查询：请求身份属于宿主，两个宿主可以发出同一个 ID；无法确定结果时保持未知，等待核对或用户明确操作。提交在接受被呈现之前就已记录，其引用由结算该请求的答复删除。恢复绝不发送草稿、重复提交编辑、重新启动执行或重放报告控件。

本地协调者串行提交跨窗口工作台修订：Web 使用同源协调通道与事务存储，桌面使用主进程协调者。不相关的视图状态按视图身份合并；竞争布局变更需要新修订，将未采用的提案保留供撤销，而不是静默覆盖。已关闭窗口的视图保留到用户明确移除。

恢复已保存的窗口时，还原平台所支持的窗口位置与大小、平铺树、标签页顺序、视图状态和侧栏显隐。刷新仍打开的窗口时恢复原窗口。

工作台协调者在窗口获得焦点时记录 `lastFocusedWindowId`。启动时若该窗口仍在 `windows` 且不处于待恢复状态，则恢复该窗口；否则按保存顺序恢复第一个不处于待恢复状态的窗口。没有符合条件的窗口才打开首页。其余已保存窗口的 ID 进入 `pendingRestoreWindowIds`，不创建窗口。

「恢复窗口」打开所选的一个待恢复窗口。窗口创建成功后才从待恢复集合移除其 ID；创建失败（包括浏览器拦截）时保留供重试。新快照将尚未恢复的窗口描述符保留在 `windows`，对应 ID 跨重启保留。待恢复窗口既不算打开的窗口，也不进入 `closedWindows`。

窗口历史单独记录用户明确关闭的窗口。「重开已关闭窗口」恢复最近关闭条目的完整平铺树，不把视图摊平成列表。窗口历史有配置上限，超出后最旧条目被丢弃。

## 清除本地状态

三个入口彼此独立，各自有明确范围：

| 入口 | 删除 | 不删除 |
| --- | --- | --- |
| 清除历史 | 界面操作日志、已关闭视图、窗口历史、导航记录、最近访问及搜索历史 | 草稿、命名视图、宿主记录 |
| 清除草稿 | 本设备上所有未保存的编辑草稿 | 已保存修订、界面历史 |
| 恢复默认布局 | 把窗口与平铺重置为默认组合，保留视图及其阅读状态，除非用户同时选择关闭 | 用户保留的视图、宿主记录 |

每个入口在执行前列出将被删除的内容类别与数量，执行后报告实际范围。清除操作不触碰宿主记录、不撤销已提交的编辑、不影响正在运行的执行。

## 命名视图

命名视图是作为视图目标保存的具名筛选组合。它记录名字、覆盖的对象种类、筛选条件与可选显示偏好，不记录结果集，因此打开时按当前授权重新求值。

```typescript
interface SavedView {
  viewId: string;
  name: string;
  kinds: ViewKind[];
  filters: Record<string, unknown>;
  display?: Record<string, unknown>;
}
```

命名视图有独立身份，可被重命名、复制与删除；删除视图不删除它曾筛选出的任何对象。打开它产生一个普通视图，拥有自己的阅读位置，因此同一视图可被打开多次并各自保持独立滚动与选中，也像其他视图一样参与布局与恢复。

视图的实时筛选与命名视图是同一形状在不同生命周期上的表现。领域视图声明自己的筛选状态；保存把该状态连同名字捕获下来，打开命名视图则用它初始化新视图的筛选状态。打开后修改筛选只改变该视图，不改写命名视图；命名视图只由显式保存更新。这正是同一命名视图可被多次打开且各自持有不同实时筛选的原因。

`filters` 是所属视图类型自己的筛选载荷，不是第二套 schema：`probe` 命名视图携带 Probe 视图的标签选择与模式，`search` 命名视图携带其查询与对象筛选。命名视图不透明地保存该载荷，并在打开时按该类型声明的形状校验，因此载荷已不匹配其类型的命名视图以不可用状态打开，而不是静默丢弃无法应用的筛选。

三类东西必须分开，不能互相替代：对象的标签描述对象本身，随其修订发布；视图的筛选条件是读者此刻想看什么，属于设备本地视图状态；使用记录是读者打开、收藏或采纳过什么的行为事实。频繁点击不改变对象标签，把一次点击记成采纳会把浏览行为误报为复用决定。

## 内容承载与数据流

可检查内容使用同一个内容模块承载于对话框、侧预览或标签页。Open in Tab 转移其目标、修订、选择和阅读位置，不复制第二套实现。危险操作确认、凭据表单和短暂事务提示仍作为对话框。

呈现工具链输出通常打开为独立报告标签页，保留报告身份、修订与依据。新修订提供刷新或并排比较，不突然移动用户阅读位置。报告生成与控制授权仍归 [presentation-harness](presentation-harness.zh.md)。

组合根将 ViewIntent 转换为布局动作或获准领域操作。渲染模块只消费视图模型并发出意图，不开启 socket、不构造宿主请求、不修改执行投影。宿主数据链路由感兴趣的视图共享；关闭一个复制视图只移除自身关注，不分离其他视图，也不取消执行。后台视图可暂停绘制与临时流，而不丢失持久历史。

## 可观测行为

恢复检查比较退出前后的视图身份、布局、筛选、语义锚点与草稿引用，命令计数不得因恢复增加。跨窗口失败后只有一个视图所有者。撤权检查清除所有相关视图和搜索预览中的受限内容。键盘放置必须产生与拖动相同的布局状态。检查使用真实持久化与窗口适配，不替换被验证的工作台本身。
