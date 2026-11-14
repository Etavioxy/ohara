# 工具集浏览器

> - **本文档范围**——定义读者如何浏览受管 CLI 目录节点及其描述、特征与绑定；目录数据契约与执行约束归 [tool-execution](../tool-execution.zh.md)，视图落位归 [app-workspace](../app-workspace.zh.md)。
> - **浏览即读取**——展开、选择与搜索节点绝不执行命令，也不授予权限。
> - **单一描述**——浏览器渲染获准目录修订，不保留第二份描述副本。
> - **不可用可见**——依赖无法解析的节点显示为不可用，不隐藏也不默认为可用。

术语遵循 [concepts.zh.md §Toolset、§Alias 与 §Command Traits](../../concepts.zh.md)。本文档拥有浏览面；[tool-execution §CLI 描述](../tool-execution.zh.md#cli-描述) 拥有节点、描述与特征数据。

## 视图契约

下列 Interface 是 [app-workspace §视图身份与导航](../app-workspace.zh.md#视图身份与导航) `ViewDescriptor` 中 `toolset` 视图类型的 `viewState` 载荷；视图身份、落位与恢复由该文档拥有，不在此重复声明。

```typescript
interface ToolsetBrowserViewState {
  selectedNodeId?: string;
  expandedNodeIds: string[];
  searchTerms: string[];
  detailTab: "description" | "traits" | "binding";
  treeScrollPx: number;
  detailScrollPx: number;
}
```

浏览器读取一个获准目录修订。修订变化时刷新树；所选节点消失时清除详情，不显示过期内容。

## 树

树显示分类路径。每个节点以最后一段路径为标签、以完整路径为位置，因此归档在不同分类下的两个可执行文件仍可区分。

```typescript
interface CatalogTreeNode {
  nodeId: string;
  label: string;
  classificationPath: string[];
  childCount: number;
  availability: "available" | "unavailable" | "unknown";
  hasDescription: boolean;
}
```

分类节点展开为子节点；可执行节点无子节点。展开与折叠是读取操作。树不枚举普通 Bash 命令，获准目录为空时显示空状态，不伪造列表。

可用性在实际执行环境中解析。依赖缺失的节点显示 `unavailable` 并列出缺失依赖名；无法确定可用性的节点显示 `unknown`，不视为可用。

## 搜索

搜索匹配节点标签、分类路径、描述文本与已声明特征。结果显示匹配字段，使读者能区分名称匹配与描述匹配。

搜索是对获准目录修订的筛选。它不查询文件系统、不运行 CLI 自身的帮助输出、不为发现能力执行任何东西。

## 详情

选中节点显示含三个页签的详情。

| 页签 | 内容 |
| --- | --- |
| 描述 | 用途、用法、输入、输出、依赖、副作用与失败行为 |
| 特征 | 已声明效果与资源类，含只读或改变状态的分类 |
| 绑定 | Alias 绑定、其提示模板引用与渲染后的指引预览 |

描述以文本渲染。导入的 CLI 说明文字位于带标签的数据区，不渲染为标记，也不渲染为指令。

特征页签说明已声明特征是证据而非权限：声明 `read` 的节点仍在执行自身限制下运行。浏览器绝不把已声明特征呈现为权限。

绑定页签显示 Agent 将收到的渲染后指引。渲染预览不创建或改变绑定；编辑绑定是 [tool-execution §Alias 工具](../tool-execution.zh.md#alias-工具) 拥有的修订校验配置写入，浏览器仅在读者持有该权限时提供入口。

## 键盘与指针一致

键盘选择、展开与搜索到达与指针交互相同的详情状态。用方向键移动选择更新详情；激活键展开分类或打开所选可执行文件的详情；搜索框无需指针即可到达。

修订变化后消失的选择被清除，详情显示空状态而非前一节点内容。

## 空、失败与等待状态

| 情形 | 呈现 |
| --- | --- |
| 获准目录为空 | 空状态说明未注册受管 CLI |
| 节点不可用 | 不可用徽标及缺失依赖名 |
| 可用性未知 | 未知徽标，不视为可用 |
| 描述缺失 | 详情说明未注册描述，不虚构描述 |
| 绑定缺失 | 绑定页签说明无绑定，获准时提供绑定入口 |
| 目录读取失败 | 错误状态保留上一棵树，可重试 |
| 修订已变化 | 树已刷新，过期选择已清除 |

## 验证

验证使用已记录目录修订。展开与选择节点不发出执行请求。依赖缺失的节点渲染为不可用，其详情列出该依赖。按描述短语搜索返回该节点并标明匹配字段。移除所选节点的修订变化清除详情。键盘与指针选择产生相同详情状态。任何验证步骤都不运行目录命令。
