# 探查工作台

> - **本文档范围**——定义读者如何浏览、筛选与关联留存 Probe；发布、检索排序与采用事件归 [probe-retrieval](../probe-retrieval.zh.md)，视图落位归 [app-workspace](../app-workspace.zh.md)。
> - **覆盖与频次**——日历格按所选指标统计不同修订，复用矩阵展示每次采用事件。
> - **授权先于聚合**——行、列、总数与标签只由读者可读的记录构建。
> - **使用不等于质量**——频次说明 Probe 被采用过，绝不说明其分析正确。

术语遵循 [concepts.zh.md §Probe、§Probe Brief、§Probe Tag 与 §Reuse Heatmap](../../concepts.zh.md)。本文档拥有 Probe 面的视觉与交互规则；其展示的事实由 [probe-retrieval](../probe-retrieval.zh.md) 拥有。

## 视图契约

下列 Interface 是 [app-workspace §视图身份与导航](../app-workspace.zh.md#视图身份与导航) `ViewDescriptor` 中 `probe` 视图类型的 `viewState` 载荷；视图身份、落位与恢复由该文档拥有，不在此重复声明。

```typescript
interface ProbeWorkspaceViewState {
  calendar: { month: string; timeZone: string; metric: ProbeCalendarMetric };
  filters: { tags: string[]; tagMode: "all" | "any"; producerExecutionId?: string };
  selectedProbe?: { probeId: string; revision: string };
  listScrollPx: number;
  matrix: { axis: "execution" | "probe"; collapsed: boolean };
}

type ProbeCalendarMetric = "published" | "read" | "adopted";
```

`month` 是 `timeZone` 下的一个日历月。读者时区被显式记录，不在渲染时推断，因此恢复的视图显示与之前相同的日期。改变时区会重新分桶事件，不改变存在哪些事件。

`filters` 是本视图的实时筛选状态，也是命名视图捕获的载荷：保存当前选择会把 `{tags, tagMode, producerExecutionId}` 连同名字存下，打开该命名视图则用它初始化新视图的 `filters`。此后修改筛选只改变本视图；命名视图只由显式保存改写。[app-workspace §命名视图](../app-workspace.zh.md#命名视图) 拥有命名视图的身份与生命周期。

## 日历

日历是默认入口。一格是一天；格的强度编码所选指标的计数。

| 指标 | 统计 |
| --- | --- |
| `published` | 当日首次发布的 Probe 修订 |
| `read` | 当日读取过完整记录的不同 Probe 修订 |
| `adopted` | 当日被至少一个执行采用的不同 Probe 修订 |

三个指标彼此独立，绝不汇总成一个「活跃度」数字。大量读取而无采用的一天，与有一次采用的一天，呈现明显不同。

事件按其在 `timeZone` 中发生的日期分桶，不按 Probe 的发布日期。因此旧 Probe 的采用出现在采用当日。底层记录不可用而无法计算计数的格渲染为未知，与零格区分；未获准的 Probe 不贡献任何内容，也不以暴露其存在的占位符表示。

选中某天列出符合当前指标与筛选的 Probe。图例由所显示的计数范围派生，任何阈值都不表示证据质量。

## Probe 列表

每行是一个 Probe 修订，以卡片呈现：

```typescript
interface ProbeCard {
  probeId: string;
  revision: string;
  brief: string;
  tags: string[];
  producerExecutionId: string;
  recordedAt: string;
  lastAdoptedAt?: string;
  applicability: { premises: string[]; coverage: string[] };
}
```

提要是主要文本，标签是主要筛选入口。提要缺失或无效的卡片显示为不可用，不以摘录填充，因为关键词命中不是提要。

筛选可组合：`tagMode: "all"` 要求包含全部所选标签，`"any"` 要求至少一个。标签匹配使用 [probe-retrieval §Probe Tags](../probe-retrieval.zh.md#探查标签) 定义的规范化形式。筛选是对标签关联的结构化查询，不是对报告正文的文本搜索。

## Probe 详情

选中卡片打开详情面，含四个区域：

| 区域 | 内容 |
| --- | --- |
| 报告 | 所选修订的已发布报告及来源 |
| 适用性 | 已记录的前提、覆盖范围与时期 |
| 复用 | 哪些执行采用了它，含已记录理由与所采用发现 |
| 历史 | 更早修订及修订间差异 |

复用条目区分 `reuse`、`supplement` 与 `investigate_new`。`supplement` 条目列出缺失问题；`investigate_new` 条目列出该记录为何不支持该请求。被读取但从未被采用的 Probe 单独显示读取，不显示采用条目。

打开报告、来源或消费执行是转发给视图层的意图。工作台不自行取记录，也不推进任何游标。

## 复用矩阵

矩阵关联 Probe 与采用它们的执行。一轴是 Probe 修订，另一轴是消费执行；格携带该对的不同采用标识。

```typescript
interface ReuseMatrixCell {
  probeId: string;
  revision: string;
  executionId: string;
  adoptionIds: string[];
  decisionRefs: string[];
  outputRefs: string[];
}
```

零格与省略格不同：零表示该执行可读且未采用任何内容，省略表示该对不可读。选中格显示采用理由、所采用发现与结果输出引用。

搜索出现与全文读取不是矩阵条目。点击 Probe 卡片是读取交互，绝不记录为采用。

## 探查标签

Probe Tag 与报告、提要作为同一修订发布。Agent 在发布时提供标签；宿主校验并与同一修订身份一同存储。[probe-retrieval §Probe Tags](../probe-retrieval.zh.md#探查标签) 拥有标签集与其规范化；本节拥有工作台如何呈现、选择与筛选它们。

工作台以规范化形式显示标签，绝不发明会把一个标签拆成两个筛选条目的显示变体。用户可以增加、删除或纠正标签；编辑携带预期 Probe 修订并产生新 Probe 修订，因此工作台显示新修订，不就地修改所显示的修订。预期修订冲突时返回冲突并保持已发布修订不变。

标签是描述性元数据。它不授予访问权、不拓宽作用域，也不使受限 Probe 变为可读。标签计数与建议只对可读 Probe 计算，因此聚合不能泄露受限记录的标签。

## 标签选择

标签选择是一个可复用组件，不是每个视图各自重写的控件。它的交互模型遵循 GitHub 的标签与限定符搜索：一个文本输入框、其下实时筛选的候选列表、以及输入框上方以可移除 chip 呈现的已提交值。

```typescript
interface TagSelection {
  keys: string[];
  mode: "all" | "any";
}

interface TagCandidate {
  key: string;
  count: number;
  lastUsedAt: string;
}

interface TagSelectionProps {
  value: TagSelection;
  /** 为当前查询文本解析候选；由宿主授权。 */
  search: (query: string, signal: AbortSignal) => Promise<TagCandidate[]>;
  onChange: (next: TagSelection) => void;
  /** 恢复视图保存的查询文本与展开状态。 */
  initialQuery?: string;
  disabled?: boolean;
}
```

`search` 是查询接缝，不是预加载数组：组件在读者输入时请求候选，因此大标签集不会被载入每个视图。新的按键通过 `signal` 中止上一个请求，因此慢响应不能覆盖更新的响应。宿主只对可读 Probe 解析候选，这正是补全不会泄露受限记录标签的原因。

### 交互

输入框始终可编辑，打开时即获得焦点。输入筛选列表；列表绝不是读者滚动浏览的静态菜单。

| 输入 | 结果 |
| --- | --- |
| 输入 | 按规范化前缀、再按子串筛选候选 |
| `ArrowDown` / `ArrowUp` | 移动活动候选；到两端时回绕 |
| `Enter` | 把活动候选提交为 chip 并清空查询 |
| 空查询下 `Backspace` | 移除最后一个 chip |
| `Escape` | 关闭列表，保留已提交的 chip |
| 点击候选 | 对该候选等同于 `Enter` |

已提交的键通过其 chip 的移除控件或 `Backspace` 移除，绝不通过编辑查询移除——查询是对可用项的筛选，不是所选内容的表示。

### 候选行

每行显示规范化键、携带它的可读 Probe 修订数量，以及最近携带它的修订。数量是列表有用的原因：在相近的两个键之间选择的读者能看到语料实际在用哪一个。

候选按数量降序、再按新近度排序。匹配只使用规范化键，因此大小写或空白差异不产生两个候选。

### 创建键

查询不匹配任何已有键时，把规范化形式作为新键提供，标记为新，并放在匹配候选之后而不是替换它们。确认它即创建该键；输入与已有键仅大小写或空白不同时归一到已有键，而不是新建第二个。

创建只在调用方允许处提供。不得引入词汇的筛选面传入禁止创建，新键行随之缺席，而不是存在却失败。

### 模式

模式控件位于输入框旁，读作 `all` 或 `any`。它作用于已提交集合，不作用于查询：改变它重新筛选页面，不触碰 chip。

### 无障碍

输入框是带 `aria-expanded`、`aria-controls` 与 `aria-activedescendant` 的组合框；列表是 `listbox`，每行是 `option`。活动候选移动时被播报，因此列表无需视觉即可使用。已提交的 chip 是带标签的独立分组，因此屏幕阅读器把选择与候选读作两件事，而不是一个长列表。

组件只负责呈现。它不写 Probe 修订、不记录采纳、不持久化命名视图；那些是调用方用已提交的 `TagSelection` 执行的动作。

## 标签选择状态

组件自身的状态是页面 `viewState` 的一部分，因此恢复的视图以相同查询文本、相同展开状态与相同选择重新打开。它不是第二个存储：页面拥有状态并传入。

```typescript
interface TagSelectionState {
  selection: TagSelection;
  query: string;
  open: boolean;
}
```

`query` 与 `open` 是临时阅读状态，像其他输入一样合并；它们不是日志条目。`selection` 是有意义的值：已提交的选择记录为筛选变更，因为它改变视图显示的内容。

恢复选择的视图会为恢复的查询重新运行 `search`，而不是恢复候选列表。候选是当前授权的函数，因此恢复的列表可能显示读者已无权读取的键。

## 空、失败与等待状态

| 情形 | 呈现 |
| --- | --- |
| 无可读 Probe | 空状态说明暂无留存分析，不伪造列表 |
| 日历月无事件 | 月网格全零格并显式注明「无已记录事件」 |
| 指标不可用 | 指标选择器显示该指标不可用及原因 |
| 详情读取失败 | 错误状态保留卡片列表，可重试同一修订 |
| Probe 已归档 | 不可用状态写明归档，获准时提供恢复操作 |
| 标签编辑修订冲突 | 冲突提示显示当前修订与尝试的改动 |
| 矩阵对不可读 | 省略该格，并注明部分对未显示 |

## 验证

验证使用已记录的采用、读取与发布事件。切换时区先对同一批事件重新分日，再按日对修订去重；日计数及其合计可以变化。有读取而无采用的一天显示零采用。未获准的 Probe 不出现在格、总数与标签计数中。预期修订过期的标签编辑返回冲突并保持已发布修订不变。仅大小写或空白不同的两个标签折叠为一个筛选条目。同一修订在同一天被采用两次时，`adopted` 日历格计一；相关矩阵格显示两次事件的身份，并链接到当日列表中的该修订。
