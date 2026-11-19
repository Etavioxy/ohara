# 存储管理

> - **本文档范围**——定义归档、备份、恢复与索引重建的读者面；存储布局、归档格式与备份流程归 [storage](../storage.zh.md)，视图落位归 [app-workspace](../app-workspace.zh.md)。
> - **归档不是删除**——归档改变内容所在位置与读取方式，绝不改变其是否存在或分析是否有效。
> - **备份不是对等端**——备份目标是导出目的地，绝不是第二个活跃宿主。
> - **恢复是新根**——恢复物化到新的私有根并要求显式激活，绝不覆盖活跃数据根。

术语遵循 [concepts.zh.md §Storage、§History Archive 与 §Storage Extension](../../concepts.zh.md)。本文档拥有读者所见与可做的操作；[storage](../storage.zh.md) 拥有每个操作背后的流程与保证。

## 视图契约

下列 Interface 是 [app-workspace §视图身份与导航](../app-workspace.zh.md#视图身份与导航) `ViewDescriptor` 中 `storage` 视图类型的 `viewState` 载荷；视图身份、落位与恢复由该文档拥有，不在此重复声明。

```typescript
interface StorageManagementViewState {
  section: "usage" | "archive" | "backup" | "restore" | "index";
  selectedArchiveId?: string;
  selectedBackupId?: string;
  pendingAction?: { kind: StorageActionKind; requestId: string };
  scrollPx: number;
}

type StorageActionKind = "archive" | "restore_archive" | "backup"
  | "restore_backup" | "rebuild_index";
```

待处理操作显示其请求身份，并在重连后按它核对；该身份由什么构成归 [app-workspace](../app-workspace.zh.md)。恢复视图绝不重发待处理操作。

## 占用

占用区按类别报告已占字节：数据库、原生会话、对象、Memory 仓库、归档与备份。每个数字写明所测类别与测量时间。

无法确定大小的类别显示未知而非零。总数排除未知类别并注明为部分总数，因此部分总数绝不呈现为完整。

## 归档

归档区列出归档包及其清单身份、成员数、大小与状态。

```typescript
interface ArchiveEntryView {
  archiveId: string;
  manifestRef: string;
  memberCount: number;
  bytes: number;
  state: "verified" | "incomplete" | "failed";
  createdAt: string;
}
```

归档把非活跃载荷移入压缩包。界面在操作处说明：已归档记录仍可按身份与访问策略解析，且归档不是删除。

读者请求的已归档记录在显示前经存储解析。归档成员恢复失败时报告可重试存储错误，不渲染空记录。

`incomplete` 或 `failed` 包显示其状态，在通过校验前不作为恢复来源提供。

## 备份

备份区列出导出包及其清单身份、切点位置、大小与状态。

```typescript
interface BackupEntryView {
  backupId: string;
  manifestRef: string;
  cutSequence: number;
  bytes: number;
  destination: { kind: "local_directory"; path: string }
    | { kind: "remote"; remoteName: string };
  state: "complete" | "failed" | "in_progress";
  failureReason?: string;
}
```

备份是只读导出。界面说明备份目标不是活跃宿主，且远端失败不停止本地执行。

失败的远端导出显示失败原因并保留本地包。界面不把删除本地包作为报告失败的一部分提供。

进行中的备份显示为切点暂停了变更，且该暂停在切点完成或导出失败时结束。

## 恢复

恢复区接受备份包并物化到新的私有根。

界面在操作处说明三条边界：目的地不得是活跃数据根；恢复的材料不自动激活；运行时锁、浏览器会话与 provider 凭据不作为活跃权限恢复。

校验失败的恢复报告哪个成员失败，并使目的地不发布定位符。恢复到活跃目的地被拒绝，不合并。

激活是校验通过恢复之后的独立显式操作。激活前，恢复的根可读以检查，且不是宿主的数据根。

## 索引重建

索引区报告派生索引及其状态。重建读取已发布来源修订并保留记录身份。

进行中的重建显示正在重建哪个索引，并说明在新索引发布前读取继续使用现有索引。重建失败保留上一索引并报告失败，不让读者处于无索引状态。

## 空、失败与等待状态

| 情形 | 呈现 |
| --- | --- |
| 无归档 | 空状态说明尚未归档任何内容 |
| 无备份 | 空状态并提供备份入口 |
| 大小未知 | 未知数字，从总数排除并注明部分总数 |
| 归档不完整 | 显示状态，不提供恢复 |
| 备份失败 | 显示失败原因，保留本地包 |
| 恢复目的地活跃 | 拒绝并写明活跃根 |
| 恢复未校验 | 写明成员失败，不发布定位符 |
| 重建失败 | 保留上一索引，报告失败 |
| 操作待处理 | 显示请求身份，重连后对账 |

## 验证

验证使用临时数据根。归档后的记录仍可按身份读取，其访问策略不变。远端不可达的备份标记导出失败并保留本地包完整。恢复到活跃根被拒绝。恢复到新根不激活它。索引重建失败后上一索引继续服务读取。任何验证步骤都不写用户真实数据根。
