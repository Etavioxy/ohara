# Memory 工作台

> - **本文档范围**——定义读者如何浏览 Memory 文档及其链接、修订与订阅；访问与事务写入归 [memory](../memory.zh.md)，视图落位归 [app-workspace](../app-workspace.zh.md)。
> - **单一共享历史**——工作台读取已发布仓库修订，绝不把部分修改的工作树呈现为当前。
> - **链接有向**——出链来自文档本身，入链来自已存反向查询，两者都不授予对另一端的访问权。
> - **限制随导航保留**——读者不可读的文档报告为不可用，不渲染为空文档。

术语遵循 [concepts.zh.md §Memory、§Memory Link 与 §Memory Subscription](../../concepts.zh.md)。本文档拥有浏览、比较与订阅面；访问 Interface 与写入事务由 [memory](../memory.zh.md) 拥有。

## 视图契约

下列 Interface 是 [app-workspace §视图身份与导航](../app-workspace.zh.md#视图身份与导航) `ViewDescriptor` 中 `memory` 视图类型的 `viewState` 载荷；视图身份、落位与恢复由该文档拥有，不在此重复声明。

```typescript
interface MemoryWorkspaceViewState {
  documentId?: string;
  revision?: string;
  mode: "read" | "diff" | "links";
  diffBase?: string;
  linkDirection: "outgoing" | "incoming";
  searchTerms: string[];
  outlineCollapsed: boolean;
  scrollAnchor?: string;
}
```

`revision` 缺失表示最新已发布修订。`scrollAnchor` 是标题或块身份，不是像素偏移，因此修订变化后恢复的视图仍落在相同内容上。

## 文档浏览

浏览器列出可读文档及其显示标题。标题来自文档的 Markdown 标题；文档标识在标题变化后保持稳定，删除后不复用给另一文档。

选中文档打开阅读器，含由标题派生的目录、以结构化 Markdown 渲染的正文，以及文档当前修订。正文中的原始 HTML 不执行；不支持的节点渲染为文本。

文档搜索使用与 [storage §词法索引](../storage.zh.md#词法索引) 相同的获准词法路径，返回文档身份、修订与匹配片段。片段显示其来源位置，使读者能在该位置打开文档。

## 链接

```typescript
interface MemoryLinkView {
  documentId: string;
  revision: string;
  direction: "outgoing" | "incoming";
  target: { documentId: string; anchor?: string; revision?: string };
  available: boolean;
}
```

出链从所选修订读取。入链从该修订的已存反向关系读取。带固定 `revision` 的链接解析该历史修订；不带则解析当前发布。

断链目标渲染为不可用并保留已记录目标身份，不使来源文档失效。读者不可读的目标渲染为不可用且不暴露其标题，入链总数排除它，因此计数不能泄露受限文档的存在。

导航链接是转发给视图层的意图。工作台不自行解析目标，也不因跟随链接而拓宽访问权。

## 修订与差异

历史列表显示所选文档的已发布修订及其提交身份与时间。选中两个修订打开差异。

差异在同一文档的两个已发布修订之间计算，显示新增、删除与未变行及其在各修订中的位置。不同文档之间的修订差异被拒绝，不渲染为整文档替换。

读者不可读的修订不出现在历史列表中，也不显示为锁定条目，因为列表本身是获准投影。可读修订与不可读修订比较时报告比较不可用。

## 执行引用

视图展示每个文档被哪些执行引用或修改过：读取它的执行、提交其修订的执行，以及每次修改产生的修订。

```typescript
interface MemoryExecutionReference {
  executionId: string;
  kind: "read" | "modified";
  revision: string;
  at: string;
  timelineRef?: string;
}
```

引用与修改是两类事实：引用表示某次执行读取了该文档的某个修订，修改表示某次执行提交了一个新修订。两者都带执行身份与时间，都可以跳到对应的时间线位置。

只列出读者有权查看的执行。不可见的执行既不计入数量，也不以占位符暗示其存在，因此计数不会泄露读者看不到的工作。

## 订阅

```typescript
interface SubscriptionView {
  subscriptionId: string;
  executionId: string;
  documentIds: string[];
  deliveredRevision: string;
  enabled: boolean;
  pendingChanges: number;
}
```

订阅面列出订阅及其投递位置与启用状态。启用从最新已发布修订开始；历史回填是显式读取，不是隐含的订阅重放。

`pendingChanges` 统计自投递位置以来的可读变更。无可读变更的订阅显示零，不表示中断。暂停保留位置；恢复从该位置在当前授权下继续。

## 编辑入口

编辑文档是打开编辑器视图的意图，以该文档与修订为目标。写入本身遵循 [memory §事务写入](../memory.zh.md#事务写入)：预期修订、一次独立提交、基线过期时冲突。工作台不直接写 Memory，也不提供绕过事务的保存路径。

## 空、失败与等待状态

| 情形 | 呈现 |
| --- | --- |
| 无可读文档 | 空状态说明暂无可用 Memory，不是空文档 |
| 文档不可用 | 不可用状态写明文档身份，不含内容 |
| 断链目标 | 不可用条目保留已记录目标身份 |
| 差异基线不可读 | 比较报告为不可用，仍显示可读修订 |
| 仓库冲突 | 冲突提示写明基线修订与当前修订 |
| 订阅已暂停 | 暂停状态显示保留位置 |
| 订阅无变更 | 待处理变更为零，不表示中断 |

## 验证

验证使用已记录仓库修订。在固定修订读取文档返回该修订内容，后续发布不改变固定读取。入链查询在条目与总数中排除不可读目标。同一文档两修订的差异列出变更行；跨文档差异被拒绝。编辑时预期修订过期返回冲突并保持已发布修订不变。暂停的订阅从其保留位置恢复。
