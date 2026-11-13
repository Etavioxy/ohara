# 记忆

> - **本文档范围**——定义 Memory 访问、修改、链接与订阅投递；物理记录落点归 [storage](storage.zh.md)。
> - **已发布修订**——读者看到已接受的仓库修订，不看到部分修改的工作树。
> - **共享权威**——执行分支引用同一共享 Memory 历史，不维护私有副本。

术语遵循 [concepts.zh.md §Memory 与 §Memory Repository](../concepts.zh.md)。应用读取、初始 prompt 组装、链接查询与订阅均经过同一授权 Interface。

## 访问 Interface

```typescript
interface MemoryRevision {
  documentId: string;
  repositoryRevision: string;
  contentRef: string;
  policyRef?: string;
}
interface MemoryChange {
  requestId: string;
  expectedRepositoryRevision: string;
  edits: { documentId: string; expectedContentRef?: string;
    markdown?: string; delete?: true }[];
  rationale: string;
}
```

`memory` 工具提供 `read`、`change`、`links`、`subscribe` 与 `unsubscribe`，使用 operation 标记载荷。`read` 接受文档标识与可选仓库修订；`links` 接受文档标识、`incoming` 或 `outgoing` 及可选修订；`subscribe` 接受执行标识与文档标识集合；`unsubscribe` 接受订阅标识。已认证身份与作用域由宿主提供。读取在请求的已发布修订或最新已发布修订解析 `documentId`。Identity Gate 同时检查历史资源策略与当前授权；引用旧修订不能恢复被撤销权限。缺少 `policyRef` 表示普通共享 Memory，但仍服从执行作用域。

文档不可用与拒绝访问时，对外返回相同查询结果。派生内容继承来源限制。凭据不进入 Memory 内容。应用资源标识不向调用方暴露受保护的文件系统路径。

## 事务写入

修改在单写入者下校验预期仓库修订与每个被编辑内容引用。创建、替换与删除是显式操作；同一编辑不能同时替换与删除。仅在创建不存在的文档时允许缺少预期内容。空修改被拒绝。

```text
授权并比较修订
       ↓
构建候选 Markdown 修订
       ↓
创建独立 VCS commit
       ↓
以 Git ref 固定候选
       ↓
推进已发布 ref
```

发布前，候选内容对应用读者不可见。一次获准修改事务形成一个独立 Git commit，包含该事务的编辑与理由。宿主以参数数组调用 Git，仅暂存事务候选树，通过 `commit-tree` 创建 commit，不暴露中间工作树。私有 Git ref 在发布前固定每个候选，发布后固定每个已接受 commit；当前已发布修订由该 ref 解析，因此只有 Git 决定读者看到哪个修订。请求标识映射候选与 commit，重试不再创建 commit。修订冲突返回冲突，不自动覆盖或合并。

发布事务重新检查权限与基准修订未变，然后推进已发布 ref。候选 ref 固定候选树、父 commit 与 commit 元数据，使恢复仅凭 Git 即可重现同一 commit 标识。发布前崩溃时，恢复流程按候选 ref 核对 commit 后完成发布，或保留未发布候选并继续暴露旧修订；不把部分编辑集合报告为已提交。链接索引关联来源修订，过时则重建或绕过。

通过修订比较检测仓库外部修改；显式对账之前，应用写入以冲突停止，不静默丢弃外部修改。VCS 仓库是内部持久化入口，不是 Agent 可绕过检查的替代读取路径。

## Memory Link

Bare Git 仓库在树根以文档 UUID 加 `.md` 保存每份文档。Markdown 标题提供显示名称；访问策略是宿主元数据，不是可编辑 frontmatter。URL 的 scheme 为 `ohara`、host 为 `memory_revision`、路径为文档 UUID 的 Markdown 链接产生 Memory Link。可选 `revision` 查询固定历史修订；否则导航解析当前发布版本。Fragment 选择锚点。Markdown 使用 remark-parse 解析，不用正则提取。

链接保存来源文档、目标文档与来源修订。更新 Markdown 时替换该修订的出链集合；入链查询反查已保存的有向关系，不向目标写入反向链接。

目标失效不使源文档无效，导航报告不可用。查询在暴露链接元数据或计数前授权来源与目标。受限入链不通过总数泄露存在性。标题变化不改变文档标识；删除后不将标识分配给另一文档。

## Memory Subscription

订阅记录订阅执行、选定文档标识、已交付仓库位置与启用状态。启用从最新已发布修订开始；历史回填是显式读取，不是订阅隐含重放。

唤醒时，宿主解析该位置之后的变化，构建获准投递批次。展示 diff 的两侧均需可读；新获访问权时可提供当前内容，不暴露未授权旧版本。已撤权文档不贡献内容。没有相关可读变化时产生空批次并推进位置，不打断执行。

批次拥有稳定投递标识、起止修订与获准差异。只有对应原生输入被持久观察后，游标才推进。提交与确认之间崩溃时，先对账该输入，再决定重发或推进。批次不能因游标提前推进丢失，也不因查看者断开而重复。暂停订阅保留位置；恢复后在当前授权下从该位置继续。

## 检查点读取

检查点的 Memory 修订用于依据追溯与获准历史读取。执行接续后的普通读取解析当前已发布 Memory，不回退已发布 ref。即使执行未启用持续订阅，宿主也在需要时从检查点引用提供获准变化批次；恢复批次不隐式建立订阅。

已删除或归档的引用材料通过 [storage](storage.zh.md) 解析；来源不可用时明确报告，不替换为其他文档。
