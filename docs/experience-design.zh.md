# 体验设计

> - **本文档范围**——索引体验设计的各个部分，并指明各自归哪份文档拥有；它本身不定义任何行为。
> - **统称，不是机制**——体验设计是一组检查体验的名称；它没有独立的实现。

术语遵循[概念文档 §体验设计](../concepts.zh.md)。体验设计是组织用户如何理解、引导与接收 Agent 执行结果的设计模型。它是一个分组：下列每一部分拥有自己的契约，本文档只说明各自在哪里。

## 组成

| 部分 | 归属文档 | 覆盖 |
| --- | --- | --- |
| 用户指引 | [user-guide](user-guide.zh.md) | 有序引导路径及其完成事实 |
| 呈现工具链 | [presentation-harness](presentation-harness.zh.md) | 能力声明、校验载荷与接收方绑定 |
| 复用热图 | [probe-workspace §复用矩阵](views/probe-workspace.zh.md#复用矩阵) | 哪些留存 Probe 实际被采用，以及何时 |
| 轨迹时间线 | [execution-inspector](views/execution-inspector.zh.md) | 泳道、标记，以及随时间阅读递归结构 |

表格即索引。新增一个部分靠加一行与一条概念条目，不靠改这里的散文。

## 这个分组意味着什么

每一部分都让执行的某个方面对人可读，而不是对模型可读。引导让设置可读，呈现让结果可读，热图让复用可读，时间线让结构可读。

它们不共享实现、数据源或生命周期。改动其中一个不约束其余，这正是各自拥有独立文档、而不是在本文档里各占一节的原因。

## 体验设计不拥有什么

它不拥有视图的排列，那归 [app-workspace](app-workspace.zh.md)。它不拥有执行状态，那归 [run-lifecycle](run-lifecycle.zh.md)。它不拥有视觉令牌，那归 [app-design-system](app-design-system.zh.md)。
