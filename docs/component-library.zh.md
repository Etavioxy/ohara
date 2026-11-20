# 组件库

> - **本文档范围**——定义共享组件的分层，按契约归属索引组件。视觉令牌归 [app-design-system](app-design-system.zh.md)。
> - **三层，一个方向**——基础件、组合件与深模块只向下依赖；下层绝不导入上层。
> - **只做索引**——具体组件只列名称和归属链接；接口、状态和交互行为只在所属模块文档定义。
> - **组件不取数**——组件接收数据并发出意图；它绝不开启 socket、读取记录或推进游标。

术语遵循[概念文档 §应用工作台](../concepts.zh.md)。组件库是 [app-design-system](app-design-system.zh.md) 令牌的实现；它不定义自己的颜色、间距或动效。

## 分层

```text
深模块      时间线 · 差异查看器 · 编辑器
      ▲
组合件      标签选择 · 筛选栏 · 状态徽标 · 空状态
      ▲
基础件      按钮 · 输入 · chip · 对话框 · 标签页 · 提示
```

基础件是无领域知识的样式化元素。组合件围绕一次领域交互组合基础件。深模块拥有调用方不应重写的实质行为。

方向是单向的：基础件绝不导入组合件，组合件绝不导入深模块。视图组合全部三层。

## 基础件

基础件来自上游组件集，通过令牌重新样式化，而不是分叉。需要不同颜色、圆角或时长的基础件是令牌缺陷，不是新组件。

| 基础件 | 契约归属 |
| --- | --- |
| 按钮 | [app-design-system §组件互操作](app-design-system.zh.md#组件互操作) |
| 输入 | [app-design-system §组件互操作](app-design-system.zh.md#组件互操作) |
| Chip | [app-design-system §组件互操作](app-design-system.zh.md#组件互操作) |
| 对话框 | [app-design-system §组件互操作](app-design-system.zh.md#组件互操作) |
| 标签页 | [app-design-system §组件互操作](app-design-system.zh.md#组件互操作) |
| 提示 | [app-design-system §组件互操作](app-design-system.zh.md#组件互操作) |

基础件暴露该节中的 `default`、`hover`、`active`、`focus-visible`、`selected`、`disabled` 与 `invalid` 状态。

## 组合件

组合件拥有一次交互，不拥有数据访问。它接收所需内容，发出变化。

| 组合件 | 契约归属 |
| --- | --- |
| 标签选择 | [probe-workspace §标签选择](views/probe-workspace.zh.md#标签选择) |
| 筛选栏 | [app-workspace §命名视图](app-workspace.zh.md#命名视图) |
| 状态徽标 | [app-design-system §状态色](app-design-system.zh.md#状态色) |
| 空状态 | 拥有该界面的视图文档 |

## 深模块

深模块是组件库价值所在。它的接口小到一屏可述，行为大到没有调用方应当重写。

| 模块 | 契约归属 |
| --- | --- |
| 时间线 | [execution-inspector](views/execution-inspector.zh.md) |
| 差异查看器 | [workspace-editor §差异](views/workspace-editor.zh.md#差异与选区引用) |
| 编辑器 | [workspace-editor](views/workspace-editor.zh.md) |

每个深模块遵循同一形状，此处陈述一次，因为它是分层规则而非某个模块的接口：

```typescript
interface DeepModule<TData, TViewport, TSelection, TIntent> {
  setSource(source: () => Promise<TData>): void;
  setViewport(viewport: TViewport): void;
  setSelection(selection: TSelection | null): void;
  frame(): unknown;
  hitTest(point: { x: number; y: number }): unknown;
  subscribe(listener: (frame: unknown) => void): () => void;
  onIntent(listener: (intent: TIntent) => void): () => void;
}
```

接口没有布局选项、没有几何、没有渲染回调。调用方提供数据与视口，读取当前帧，询问某点命中了什么，并转发意图。两端之间的一切都是模块自己的事。

## 工作台共用组件

| 组件 | 契约归属 |
| --- | --- |
| 工作台侧栏 | [app-workspace §工作台侧栏](app-workspace.zh.md#工作台侧栏) |
| 侧栏开关 | [app-workspace §工作台侧栏](app-workspace.zh.md#工作台侧栏) |
| 宿主连接指示器 | [app-workspace §窗口控件与布局组件](app-workspace.zh.md#窗口控件与布局组件) |
| 命令面板 | [app-workspace §窗口控件与布局组件](app-workspace.zh.md#窗口控件与布局组件) |
| 工作台标签栏 | [app-workspace §窗口控件与布局组件](app-workspace.zh.md#窗口控件与布局组件) |
| 分屏框架 | [app-workspace §窗口控件与布局组件](app-workspace.zh.md#窗口控件与布局组件) |

## 为什么是模块而不是视图

自己绘制泳道的视图需要知道泳道如何嵌套、可见区域如何裁剪、低缩放时标记如何合并、坐标如何映射回标记。四个视图会实现四遍，并在边界处互相不一致。深模块存在的意义是让这份知识只有一个归属。

同一推理适用于差异查看器：行对齐、折叠、换行与滚动同步是一种行为，不是四种。

## 规则

本库中的组件遵守四条规则。

它接收数据并发出意图。它不取数、不订阅 socket、不读取记录；那些属于组合根。

它消费令牌。硬编码的颜色、圆角或时长是缺陷，修法是加令牌，不是本地覆盖。

它暴露自己可能处于的每个状态。对未处理状态什么都不渲染的组件隐藏了一个缺陷；显式的空、不可用或失败状态是其契约的一部分。

它无需浏览器即可测试。深模块的布局函数是纯的，因此其行为通过调用它来检查；只能靠看才能验证的组件，把逻辑放错了地方。

## 验证

基础件与组合件的检查断言调用方依赖的状态，而不是标记。深模块检查用已记录输入调用纯布局函数并比较结果，因此没有检查需要运行中的 Agent 或浏览器。断言组件不取数的检查，断言其模块图没有导入数据链路。
