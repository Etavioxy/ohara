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
type ViewIntent =
  | { kind: "open"; view: Omit<ViewDescriptor, "viewId">;
      placement: OpenPlacement; duplicateView?: boolean }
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
  | { kind: "search_filters"; viewId: string; criteria: SearchCriteria };
```

注册表统一拥有各视图类型的身份、标题、能力与校验。`hostId` 固定已登记的宿主身份，不是任意 URL；只有不依赖宿主的设置起点和首页可以为空。本构建没有可读的登记记录，所以客户端陈述它被服务的来源并标明二者的差别：在登记身份存在之前，`hostId` 就是服务来源；本构建因此记录这一缺口，不把来源说成登记。目标使用经过授权的逻辑引用，不接受宿主私有文件路径。领域视图只声明自己的可序列化 `viewState` 与支持的意图。未知视图类型保留为可恢复的不可用视图，不执行恢复数据。

`activate` 切换某个区域显示哪个视图，不改变它的位置；`retarget` 把视图重新指向它现在读取的记录——数据集替换使运行换了身份，读它的视图跟着换，而视图自身的身份与阅读状态不变。被替换目标的 `revision` 与 `anchor` 一并丢弃，不随视图带过去：它们指向的是那个已经不存在的数据集里的内容；而视图自己的筛选、查询文本与展开状态描述的是读者在找什么，因此保留。

在当前窗口打开已匹配的目标和视图时默认激活已有视图。`duplicateView` 创建阅读状态独立的新视图身份；`current` 在未固定的当前标签页内导航并加入其历史。固定标签页遇到无关导航时改开新标签页。引用链接、搜索结果与可检查对话框共享放置菜单和键盘动作。`navigate` 意图恢复标签页前一个或后一个描述符，包括宿主、目标与阅读位置，不改变其他标签页。在当前标签页导航到新目标时，清空该标签页的前进历史。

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
}
```

**工作台窗口**是顶层承载面；每个窗口拥有一棵平铺树，`tabs` 叶节点可以承载零个、一个或多个视图。没有视图的窗口是合法状态而非错误：它是最后一个标签页关闭、窗口本身仍打开时留下的结果。**工作台状态**保留的是窗口列表，而不是一个隐式窗口。

比例必须有限且严格处于零和一之间，渲染时按可访问的最小内容尺寸夹取。同一视图身份在已保存窗口集合中只出现一次；同目标的复制视图使用不同视图身份。分屏保留原标签组，并在指定方向加入选中视图。关闭最后一个标签页时折叠空分支；关闭窗口内最后一个视图时窗口变空而不被销毁，关闭最后一个窗口后保留首页。区域最大化是可逆的呈现状态，不销毁其他视图。

标签页支持重排、固定／取消固定、复制视图、关闭、关闭其他、关闭未固定页与重新打开已关闭页。拖动提交前显示目标位置与方向；键盘提供不依赖拖动的等价操作。切换激活标签页保留其余视图状态。窄窗口收起默认构成里的文档列，并保留已保存的平铺布局，不将其覆写为单栏；收起的是哪个区域归 [app-experience](app-experience.zh.md#默认构成)。

视图可以从窗口拖出成为新窗口、在已有窗口之间移动，或在显示器之间移动。跨窗口移动使用一个传递身份，目的窗口确认取得视图所有权前源窗口保留视图；创建失败时视图留在原处，重试确认不产生重复标签页。原生与浏览器窗口能力遵循 [desktop-app](desktop-app.zh.md)；浏览器阻止弹窗时显示放置失败，视图留在原处，不静默丢视图。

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
  closedWindows: WorkspaceWindow[];
  pinnedTabIds?: string[];
  navigation?: ViewNavigation[];
  pendingRequestRefs: { hostId: string; requestId: string }[];
}
interface WorkspaceOperation {
  operationId: string;
  at: string;
  kind: "page_open" | "page_close" | "page_move" | "navigate"
    | "layout_change" | "filter_change" | "selection_change" | "retarget"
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

Web 使用事务化 IndexedDB；桌面通过窄桥接提供等价的私有本地持久化。保存成功以事务提交为准，不依赖退出回调；后台／关闭事件只请求额外刷新，不是唯一保存时机。草稿正文置于由 `draftRef` 定位的私有修订存储中，共享快照和普通操作条目不包含正文。凭据与秘密字段输入不进入这些存储。存储失败时当前视图仍可用，明确显示未保存并提供安全的草稿导出。

各视图按需保存查询词、对象／标签／日期筛选、排序、展开节点、语义滚动锚点、时间范围、缩放、选中事件和草稿引用；不保存 DOM、socket、函数或已缓存授权决定。工作台偏好与历史可以独立于宿主记录清除。撤销布局或导航只影响本地；反向修改远程文档或执行动作必须使用对应领域的显式操作。

## 恢复与多窗口并发

恢复载入最近提交的快照，事务迁移已识别的结构版本，校验视图和布局引用，再重新认证宿主。不支持的版本保留供恢复，不直接覆盖。无法解析的引用显示不可用视图，并提供重试、移除和打开来源。建立当前授权前不显示敏感缓存；权限重置清除有关缓存正文和片段，只在安全时保留不带正文的导航目标。

宿主按登记身份核对，同一地址返回不同宿主身份时不自动信任。断开的宿主保留带过期标识的最近确认位置。待完成请求按 `(hostId, requestId)` 成对查询：请求身份属于宿主，两个宿主可以发出同一个 ID；无法确定结果时保持未知，等待核对或用户明确操作。提交在接受被呈现之前就已记录，其引用由结算该请求的答复删除。恢复绝不发送草稿、重复提交编辑、重新启动执行或重放报告控件。

本地协调者串行提交跨窗口工作台修订：Web 使用同源协调通道与事务存储，桌面使用主进程协调者。不相关的视图状态按视图身份合并；竞争布局变更需要新修订，将未采用的提案保留供撤销，而不是静默覆盖。已关闭窗口的视图保留到用户明确移除。

关闭应用再打开时恢复窗口集合：每个窗口的位置、大小、内部平铺结构与标签页顺序。恢复的是布局而非执行——不重启执行、不重发草稿、不重放报告控件。

窗口历史按关闭顺序记录最近关闭的窗口。重新打开最近关闭的窗口是明确的用户动作，恢复该窗口关闭时的完整平铺树，而不是把它的视图摊平成列表。窗口历史有配置上限，超出后最旧条目被丢弃。

浏览器不能保证创建窗口。恢复多窗口布局时若浏览器阻止创建，界面提供显式的恢复窗口入口，逐个恢复被阻止的窗口。被阻止的窗口保持关闭并留在窗口历史中，既不静默丢失，也不报告为已恢复。

## 清除本地状态

三个入口彼此独立，各自有明确范围：

| 入口 | 删除 | 不删除 |
| --- | --- | --- |
| 清除历史 | 界面操作日志、已关闭视图、窗口历史、导航记录 | 草稿、宿主记录 |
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
