# 聚合搜索

> - **本文档范围**——定义面向用户的跨对象搜索、ngram 候选索引、筛选与结果导航；Agent 的 Probe 检索仍归 [probe-retrieval](../probe-retrieval.zh.md)。
> - **授权发现**——结果、计数、分面与高亮均不得泄露用户不能读取的对象。
> - **可恢复派生**——搜索索引是可丢弃、可从修订化源对象重建的投影。

聚合搜索既可通过应用命令／搜索入口使用，也可作为持久搜索视图。默认只搜索当前宿主。显式选择其他已登记宿主时切换范围，并标明结果来源；不隐含跨宿主同步或统一排名快照。

## 查询与结果

```typescript
type SearchObjectKind = "run" | "fork" | "probe" | "memory" | "presentation" | "toolset";
interface UnifiedSearchRequest {
  queryId: string;
  text: string;
  kinds: SearchObjectKind[];
  tagKeys: string[];
  tagMode: "all" | "any";
  date?: { from: string; until: string; timeZone: string };
  cursor?: string;
  pageSize: number;
}
interface UnifiedSearchHit {
  kind: SearchObjectKind;
  recordRef: string;
  revision: string;
  title: string;
  excerpt: string;
  originalByteRanges: { start: number; end: number }[];
  anchor?: string;
}
interface UnifiedSearchResult {
  queryId: string;
  snapshotRevision: string;
  hits: UnifiedSearchHit[];
  nextCursor?: string;
  completeness: "complete" | "partial";
}
```

`POST /api/search` 遵循 [host-connection-protocol](../host-connection-protocol.zh.md)。页大小为受配置约束的正整数。文本是用户字面内容，不是 SQL 或 FTS 查询语法。只有空白时执行带筛选浏览；没有文本和筛选时展示最近获准对象，不扫描全部正文。搜索页通过 [app-workspace](../app-workspace.zh.md) 保存查询、宿主、类型、标签、日期、排序和选择。

索引覆盖执行／分叉标题与获准可见条目、已发布 Probe 问题／提要／标签／报告、当前 Memory 标题与正文、已发布呈现文本和登记 CLI 名称／描述。原生会话只被引用，不复制为另一份权威记录。私有草稿、凭据、隐藏模型推理、原始备份与无权记录不进入索引。历史修订通过明确修订引用打开，普通搜索使用各对象当前已发布／可搜索修订。

会话归档、侧栏已加载的页数和最近访问列表不限制索引或查询。仍被保留的 Run，只要获准投影已索引且符合提交的条件，就可以找到。

[搜会话](../app-experience.zh.md#搜会话)是独立的侧栏面板，不是进入本视图的另一个入口。它可以使用同一宿主搜索服务，但请求仅查会话元数据；在排名及分页前执行字段、范围和权限约束，不在侧栏过滤全文结果。

## 搜索历史

搜索框为空时，显示此设备档案上最近提交的搜索。条目只保存提交的搜索词、筛选条件和宿主范围，按提交时间排序；规范条件相同的条目复用并移到顶部。不记录逐字输入、视图恢复、翻页或无条件的默认浏览。条目不保存命中、片段、计数或游标，不写宿主、不跨设备同步。

选择历史条目时，恢复条件并按当前授权重新查询。如果原宿主范围不可用，说明原因，让用户选择如何继续，不静默改查其他宿主。支持删除单条和「清空搜索历史」；两者都不删除命名视图，也不改变当前查询。命名视图和工作台范围的清除操作见 [app-workspace](../app-workspace.zh.md)。

## Ngram 存储

SQLite 是唯一搜索存储。FTS5 内建 `trigram` 支持三个 Unicode 字符的子串，不是可配置的任意 ngram。`MATCH` 无法命中不足三个 Unicode 字符的子串；短 `LIKE` 模式虽可正确扫描，却不提供索引化短词性能。这些是 [SQLite 官方约束](https://www.sqlite.org/fts5.html#the_trigram_tokenizer)，不是把中文两字词报告成无结果的理由。

较长候选使用 FTS5 trigram 投影，两字候选使用配套 SQLite bigram 倒排表。倒排键为 `(gram, documentId, revision)`，索引从 `gram` 开始；应用自行生成，不需要原生自定义 tokenizer 或额外搜索服务。两者都是对同一规范文本构造的 ngram 候选索引。单字符查询在获准来源上有界扫描；达到工作上限时返回部分结果及接续，不伪报完整的零结果。

规范化先切分来源字素，应用 NFKC 与小写转换，同时保留规范片段的原始 UTF-8 字节范围。Ngram 按规范后的 Unicode 标量字符生成，不按字节生成。查询使用同样过程。查询编译器产生绑定、引用后的候选词，用户的引号、标点、`%`、`_` 不能成为操作符。候选交集不是最终命中，必须回到具体来源修订验证规范文本的字面子串匹配。高亮扩展到完整原始字素，不切断编码字节。

标签仍是 [probe-retrieval](../probe-retrieval.zh.md) 定义的修订绑定结构化关系，不插进 MATCH。`all` 要求包含全部已选规范键，`any` 至少包含一项。标签筛选选择 Probe 对象，其他类型排除并明确解释，不静默忽略标签。日期使用对象记录／创建时间，按所选时区转换成半开 `[from, until)` 时间点。Probe 复用事件日期归 [probe-workspace](probe-workspace.zh.md)，不与本对象日期筛选混淆。

## 排序与快照

验证命中后依次按规范标题完全相等、标题前缀、标题子串、仅正文命中分组；组内按不同匹配词数、出现次数、记录时间倒序和稳定类型／引用身份排序。结构化筛选在排名前生效，不直接比较不同索引未经校准的 BM25 值。搜索不判断 Probe 结论能否复用。

游标绑定规范请求、宿主、主体、策略修订和来源索引快照。提交搜索词或更改筛选会开启新查询，清除旧结果列表与续读位置，并显示加载。为同一查询加载下一页时保留已确认的结果。只有当前查询的命中可打开。快照过期或失效时明确请求重新搜索，不在旧视图混入不同修订。客户端丢弃已被新查询 ID 替代的慢响应。索引不完整时显示索引中／部分状态，不显示完整空态。撤权使结果、片段、分面与缓存视图失效。

## 生命周期与导航

来源发布和元数据修改排入特定修订的索引更新，原子移除旧投影并发布新投影。恢复从获准源记录重建，不改变身份。索引失败不回滚源编辑，界面显示等待索引。候选计数与标签建议在暴露前按权限过滤，重建与恢复路径同样执行。

结果显示对象类型、宿主标签、标题、片段与日期。选择产生带确切修订和锚点的公共 ViewIntent，放置与复制视图遵循 [app-workspace](../app-workspace.zh.md)。执行条目命中打开对应事件位置，Memory 命中打开文档及范围，Probe 命中打开报告，不返回脱离对象的文件路径。搜索不通过原生本地文件能力打开远程路径。

## 可观测检查

样本包括英文标识、中文两字词、单字、混合标点、组合／分解 Unicode、FTS 操作符字面量与无权记录。同一源修订在重建前后产生稳定锚点；两字命中不能依赖 trigram MATCH 成功。测试区分无结果、部分扫描、存储不可用与权限不足，并证明打开或恢复结果视图不发送执行命令。
