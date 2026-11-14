# 探查检索

> - **本文档范围**——定义 Probe 发布、标签、检索与复用评估；递归展开归 [rlm-runtime](rlm-runtime.zh.md)，浏览面归 [probe-workspace](views/probe-workspace.zh.md)。
> - **采用证据**——匹配发现候选，采用要求记录适用性评估。
> - **修订一致性**——片段、提要、标签与报告标识同一已发布记录修订。
> - **标签只描述不授权**——标签是筛选用元数据，不授予访问权，也不拓宽作用域。

术语遵循 [concepts.zh.md §Probe 与 §RAG](../concepts.zh.md)。RAG 是独立模型侧 tool harness，不是 CLI，也不要求 Agent 拼装 shell 搜索命令。

## Probe 发布

```typescript
interface ProbeRecord {
  probeId: string;
  revision: string;
  inquiry: string;
  brief: string;
  tags: string[];
  report: string;
  sources: { sourceRef: string; retrievedAt: string;
    verifiedAt?: string }[];
  applicability: { premises: string[]; coverage: string[];
    period?: { from?: string; to?: string } };
  recordedAt: string;
  policyRef: string;
  producerExecutionId: string;
}
```

发布校验必要字段、一句话提要、规范化标签、可解析来源引用及生产者权限。报告、提要与标签作为同一修订发布；后续修正创建新修订，不静默改变已采用证据。未完整发布的草稿不作为检索候选。记录保存显式发现与引用，不保存模型隐藏推理。

### 提要形式

提要是陈述该记录确立了什么的单句，使读者能判断是否打开报告。其边界按机械规则定义，因为「一句话」否则无法判定。

提要满足以下全部条件时有效：

- 不含换行，不以列表标记开头。
- 以恰好一个 `.` 结尾，且不含其他 `.`、`!` 或 `?`。
- 不含冒号、分号或 Markdown 链接。
- 长度不超过配置的最大字符数。

以缩写句点结尾的提要一律被拒，不做猜测，因此没有提要依赖模糊边界。超出长度上限是校验失败，不是截断；上限属部署配置，此处不写固定数值。

机械有效不等于有用。仅复述问题、或断言报告并不支持的结论的提要，在校验之后的审查中失败。提要按批次筛选，因此必须脱离报告也可理解；它与记录一同撰写，只能通过发布新修订来修改。

`recordedAt` 是发布时间，`period` 描述适用时期，`verifiedAt` 属于来源核验。缺少核验时间时保留缺失，不从发布时间推断。跨执行引用指向同一记录，不复制递归子树。

## 探查标签

标签是附于 Probe 修订的简短描述性标记。Agent 在发布报告与提要时提供标签；宿主校验并与同一修订身份一同存储，因此标签集绝不指向其发布修订之外的修订。

```typescript
interface ProbeTagSet {
  probeId: string;
  revision: string;
  tags: string[];
}
```

标签不携带作者，也不携带来源。它是附于修订的规范化字符串；规范化后相同的两个标签就是同一个标签，与谁写入无关。读者按标签筛选，筛的是那个字符串，不是引入它的人。

比较与存储前先规范化：NFKC、去首尾空白、内部连续空白折叠为一个空格，再转小写。空标签与超过配置长度上限的标签被拒绝，不截断；上限属部署配置，此处不写固定数值。

用户可以增加、删除或纠正标签。编辑携带预期 Probe 修订，产生新 Probe 修订，不就地修改已发布修订。预期修订过期时返回冲突并保持已发布修订不变。手动编辑是用户引入标签的唯一途径；发布是 Agent 引入标签的唯一途径。

标签是描述性元数据。标签不授予访问权、不拓宽作用域，也不使受限 Probe 变为可读。标签计数、建议与筛选只对可读 Probe 计算，因此聚合不能泄露受限记录的标签。

标签筛选是对已存标签关联的结构化查询，不是对报告正文的文本匹配。它在排序前收窄候选集，且绝不替代下文的字面匹配契约：标签筛选选择记录，检索词仍决定其中哪些匹配。

标签选择是筛选，不是关于 Probe 的事实。它可以被保存为命名视图并在之后重新打开，每次打开都按当前授权重新求值，因此保存的选择从不携带过期结果集或读者已无权读取的记录。保存选择不给任何对象打标签，也不记录采纳。选择控件本身归 [probe-workspace §标签选择](views/probe-workspace.zh.md#标签选择)。

## 检索 Interface

```typescript
interface RetrievalRequest {
  need: string;
  queryTerms: string[];
  tagFilter?: { tags: string[]; mode: "all" | "any" };
  matchPolicy: { tolerance: "strict" | "broad"; desiredCandidates: number };
  temporalWeight: { basis: "recorded" | "applicability" | "verified";
    referenceTime: string; influence: "none" | "prefer_near" };
}
```

`desiredCandidates` 必须是正整数，表达目标而非保证。严格匹配要求包含全部查询词；宽匹配接纳包含任一查询词的材料。空查询词被拒绝，不解释为无限制枚举。`tagFilter` 在词法匹配前按已存标签关联收窄候选；`all` 要求包含全部所列标签，`any` 要求至少一个，空标签列表被拒绝而非视为无筛选。文本规范化与词法索引由检索 Module 内部处理；本 Interface 不要求 grep 或向量后端。

```text
请求 → 获准词法候选 → 片段 + Probe 标识
                              ↓ 去重
                           批量提要
                              ↓ 选择
                           完整记录
                              ↓ 评估
                       复用／补充／新调查
```

搜索在暴露片段、标识、命中数或排序元数据前过滤获准记录。片段包含记录修订、来源偏移与文本。批量提要读取按 `(probeId, revision)` 去重。全文读取再次检查授权。

排序使用字典序：不同匹配词数量降序、匹配出现总数降序、请求时间距离升序，最后按稳定记录标识。文本与查询词以 `Intl.Segmenter` 按 grapheme 边界分段，各段做 NFKC 规范化与 `toLowerCase` 后拼接，再按字面子串匹配。规范化后相同词只计一次；每词从左到右按不重叠方式计数。每个输出段保留原字节范围，使片段扩展到完整来源 grapheme，不伪造规范化文本中的原始偏移。时间影响用于偏好，不用于排除。日期缺失时不获时间偏好。适用时期内的距离为零；时期之外按最近已知端点计距。缺失端点不凭空产生失效日期。同排名按稳定记录标识排序。分页绑定请求与已发布候选快照；总数不包含不可访问记录。

`rag` 工具提供 `search`、`briefs`、`open`、`assess` 与 `adopt`。`search` 返回查询标识、候选页、不透明游标与显式截断标志。`briefs`／`open` 接受精确 Probe 修订对。`assess` 接受查询标识及下文结构化评估；`adopt` 将评估绑定产出结果。时间影响为 `none` 时省略距离排序键。核验时间距离采用最近已知来源核验；日期缺失排在已知日期之后，不移除记录。

Probe 发布不是检索操作。递归调用通过携带报告、来源、提要与标签的 `finish` 调用发布；宿主校验后创建记录。不带这些字段的 `finish` 只结算调用，不发布记录。[rlm-runtime §调用 Interface](rlm-runtime.zh.md#调用-interface) 定义该调用的形态。

## Reuse Decision Harness

评估记录请求身份、候选修订、结果、理由、受支持发现引用与未解决缺口。结果为 `reuse`、`supplement` 或 `investigate_new`。评估覆盖意图、前提、范围、来源变化、证据、所需把握与访问权。证据未知属于缺口，不视为一致。

`reuse` 标明为请求采用的受支持发现。`supplement` 另列待调查缺失问题，不丢弃受支持发现。`investigate_new` 解释候选为何不支持该请求。这些请求级决定不使记录全局失效，也不授权重复外部操作。

Agent 作出评估；harness 要求结构与支持引用。来源变化检查通过 [tool-execution §Web Search 扩展](tool-execution.zh.md#web-search-扩展) 获取获准新证据。仅靠检索不能证明来源未变化。

## 采用记录

搜索出现、全文读取与采用是不同事件。采用保存 `executionId`、评估标识、`(probeId, revision)`、发现引用及结果报告／输出引用。同一采用标识重复记录不增加复用次数。补充调查可以创建另一 Probe Record，并链接已采用来源修订。

[probe-workspace §复用矩阵](views/probe-workspace.zh.md#复用矩阵) 消费采用记录，不从搜索排名或全文读取推断采用。

## 材料不可用

获准的归档记录展开前通过 [storage](storage.zh.md) 解析。恢复失败向获准调用方返回不可用及可重试存储错误，不返回空报告。索引恢复不改变 Probe 标识或分析适用性。内容损坏或不匹配时，在引用修订可验证前不允许展开。
