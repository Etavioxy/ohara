# 工作台编辑器

> - **本文档范围**——定义共享编辑面、草稿处理与按目标路由的写入；视图落位归 [app-workspace](../app-workspace.zh.md)，各目标的写入契约归拥有它的文档。
> - **一个编辑器，多个所有者**——编辑器提供文本编辑与比较，绝不拥有被编辑对象的事务。
> - **草稿属于本地**——未保存草稿属于读者设备，绝不作为修订发布。
> - **不做路径翻译**——远程目标经其所属宿主 Interface 编辑，绝不通过本地文件系统写入。

术语遵循 [concepts.zh.md §About Me、§Whither、§Memory 与 §Probe Record](../../concepts.zh.md)。编辑器是共享能力；各目标的权限与事务仍归该目标所属文档。

## 视图契约

下列 Interface 是 [app-workspace §视图身份与导航](../app-workspace.zh.md#视图身份与导航) `ViewDescriptor` 中 `editor` 视图类型的 `viewState` 载荷；视图身份、落位与恢复由该文档拥有，不在此重复声明。

```typescript
interface EditorViewState {
  target: EditorTarget;
  mode: "edit" | "preview" | "diff";
  diffBase?: string;
  cursor?: { line: number; column: number };
  selection?: { from: number; to: number };
  scrollTopPx: number;
  draftRef?: string;
}

type EditorTarget =
  | { kind: "about_me" }
  | { kind: "whither" }
  | { kind: "memory"; documentId: string; revision?: string }
  | { kind: "probe"; probeId: string; revision: string }
  | { kind: "file"; hostId: string; path: string };
```

`draftRef` 标识本地草稿。恢复视图恢复草稿引用与光标，不重发保存。

## 目标路由

每种目标有一个所有者与一条写入路径。编辑器收集文本并提交给该所有者，不实现第二条写入路径。

| 目标 | 所有者 | 写入形态 |
| --- | --- | --- |
| `about_me`、`whither` | [run-lifecycle](../run-lifecycle.zh.md) 输入契约 | 用户撰写输入的整文件替换 |
| `memory` | [memory §事务写入](../memory.zh.md#事务写入) | 预期仓库修订、一次独立提交 |
| `probe` | [probe-retrieval §Probe Tags](../probe-retrieval.zh.md#探查标签) 与发布 | 新 Probe 修订，绝不就地编辑 |
| `file` | 拥有该路径的宿主 | 该宿主授权下的宿主侧写入 |

所有者拒绝写入时，编辑器报告所有者的错误。编辑器不换路径重试、不回退为本地写入、不静默丢弃改动。

编辑 `about_me` 或 `whither` 改变后续执行的输入，不改变已在运行的执行；编辑器在保存处说明该边界，不暗示实时生效。

编辑 Probe 绝不修改已发布修订。修正产生新修订，编辑器显示其所基于的修订。

## 草稿

草稿在读者输入时写入本地，以目标身份与基线修订为键。它不是修订，对任何执行不可见，也不进入宿主数据备份。草稿正文存于 [app-workspace §状态与有意义的操作](../app-workspace.zh.md#状态与有意义的操作) 所拥有的私有修订化草稿存储；本文档拥有草稿对被编辑目标意味着什么，不拥有存储位置。

```typescript
interface EditorDraft {
  draftRef: string;
  target: EditorTarget;
  baseRevision?: string;
  text: string;
  updatedAt: string;
  state: "clean" | "dirty" | "conflicted";
}
```

带草稿重新打开目标时恢复草稿而非已发布内容，并显示所呈现文本未保存。基线修订已非当前的草稿标记为 `conflicted`；读者在保留草稿、丢弃草稿与重新载入当前修订之间选择。编辑器绝不静默替读者决定。

丢弃草稿需要显式操作。关闭有脏草稿的视图保留草稿；关闭应用同样保留，因为草稿存储在视图生命周期之外。

## 保存与冲突

保存把目标的预期修订与文本一同提交。预期修订过期时返回冲突；编辑器保留草稿、显示当前修订，并提供草稿与当前内容的差异。

保存成功清除草稿并显示新修订。保存失败保留草稿并报告所有者错误码。所有者报告为部分应用的保存不呈现为成功。

## 差异与选区引用

差异视图比较草稿与其基线修订，或同一目标的两个已发布修订，显示新增、删除与未变行及两侧位置。跨目标差异被拒绝。

编辑与比较都使用 CodeMirror 6。编辑器是带 `@codemirror/lang-markdown` 的 `EditorView`；差异是 `@codemirror/merge`，即同一作者在同一编辑模型之上的比较层。不存在第二套文本引擎。

### 两种构造，不是一个模式

并排与内联是两种不同的构造，不是同一实例上的运行时开关。在两者之间切换会销毁并重建视图。

```typescript
// 并排：两个编辑器左右排列，未变行对齐。
new MergeView({
  a: { doc: base, extensions: [EditorState.readOnly.of(true), EditorView.lineWrapping] },
  b: { doc: current, extensions: [EditorState.readOnly.of(true), EditorView.lineWrapping] },
  parent,
  highlightChanges: true,
  gutter: true,
  collapseUnchanged: { margin: 3, minSize: 4 },
});

// 内联：一个编辑器，删除的文本以 widget 形式显示在新文本之上。
new EditorView({
  doc: current,
  extensions: [
    EditorState.readOnly.of(true),
    EditorView.lineWrapping,
    unifiedMergeView({
      original: base,
      highlightChanges: true,
      gutter: true,
      mergeControls: false,
      allowInlineDiffs: true,
      collapseUnchanged: { margin: 3, minSize: 4 },
    }),
  ],
  parent,
});
```

`collapseUnchanged.margin` 是变更周围保留可见的未变行数；`minSize` 是折叠发生前必须存在的可折叠行数。两者都是库自身的选项，不是本项目发明的取值。

`allowInlineDiffs` 只存在于内联构造：它把看起来像行内编辑的块渲染为行内，而不是独立的删除行与插入行。并排没有对应选项，因为它本来就展示两侧。

`wrap` 是来自 `@codemirror/view` 的 `EditorView.lineWrapping`，施加于每个编辑器。它不是 merge 的选项，且只改变呈现：同一对修订在任一设置下产生相同的块。

### 只读比较

差异是阅读面。两种构造都设置 `EditorState.readOnly.of(true)`，内联构造设置 `mergeControls: false`，因此不出现接受或拒绝按钮。并排构造出于同样理由省略 `revertControls`。

想改动内容的读者回到编辑器；差异不会意外变成编辑面。

### 块与导航

`@codemirror/merge` 把比较暴露为块而非行：

```typescript
interface Chunk {
  readonly changes: readonly Change[];
  readonly fromA: number;
  readonly toA: number;
  readonly fromB: number;
  readonly toB: number;
  readonly precise: boolean;
}
```

`precise` 为 false 表示差异回退到更快但不够精确的算法——例如在很大且差异极大的输入上。视图报告这一点，而不是把近似对齐呈现为精确。

`goToNextChunk` 与 `goToPreviousChunk` 在变更之间移动；`getChunks` 读取当前集合。这些是库的命令，因此变更之间的键盘导航不需要第二套实现。

### 页面拥有什么

页面拥有比较哪两个修订、只读标志，以及两种构造之间的选择。它不拥有行对齐、折叠、滚动同步或差异算法。

Memory 修订差异与草稿差异用同一构造、不同文档；两者都不实现自己的比较。

选中文本产生一个引用，读者可将其附于后续指令。引用携带目标身份、修订与所选范围，使引用它的指令指向之后仍可重读的内容。指向草稿的引用标明草稿而非已发布修订，并标记为未保存。

## 远程目标

`file` 目标写明宿主与该宿主上的路径。编辑器经该宿主 Interface 读写；不挂载远程路径、不翻译为本地路径、不通过本地文件系统调用写入。

宿主不可达时，编辑器报告目标不可用并保留草稿。它不在匹配路径创建本地文件，因为本地写入会与读者以为正在编辑的远程内容静默分叉。

授权由所属宿主在读取与写入时检查。读者不可写的路径报告为不可用，不提供在保存时才失败的只读编辑器。

## 空、失败与等待状态

| 情形 | 呈现 |
| --- | --- |
| 目标尚未载入 | 载入状态写明目标身份，无可编辑正文 |
| 目标不可用 | 不可用状态写明宿主或记录，保留草稿 |
| 草稿冲突 | 冲突横幅，含保留、丢弃与重新载入操作 |
| 保存被拒 | 错误状态含所有者错误码，草稿完整 |
| 远程宿主不可达 | 离线状态，禁用编辑，保留草稿 |
| 只读目标 | 只读状态说明缺少哪项权限 |
| 新建空文档 | 空编辑器含显式创建操作，不隐式保存 |

## 验证

验证使用已记录修订与替身宿主。预期修订过期的保存返回冲突并保持已发布修订不变。草稿在关闭并重新打开视图后仍存在且未被发布。宿主不可达的 `file` 目标不产生本地文件。Probe 编辑产生新修订且旧修订仍可读。选区引用在视图恢复后解析到相同范围。
