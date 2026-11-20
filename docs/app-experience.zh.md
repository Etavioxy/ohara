# 应用体验

> - **本文档范围**——定义应用的用户旅程、导航入口与预期效果；视图、Tab 与恢复契约归 [app-workspace](app-workspace.zh.md)，视觉令牌归 [app-design-system](app-design-system.zh.md)，桌面外壳归 [desktop-app](desktop-app.zh.md)。
> - **任务优先**——应用围绕带任务的执行组织；对话界面只是 Fork 的一种呈现，不是产品中心。
> - **附着**——每个视图都附着于宿主拥有的执行；关闭视图从不停止工作。
> - **一事一主**——领域规则留在其归属文档；本文只陈述用户看到什么、能做什么。

术语遵循 [concepts.zh.md §App Workspace](../concepts.zh.md)。应用是一套 Svelte 工作台，由宿主提供，桌面构建中由 Electron 外壳承载。两种构建呈现相同视图与相同导航模型。

## 两种会话界面

```text
Agent Run（带任务）              Fork（卸下任务）
  目标、轮次、投递                 无目标续跑
  RLM 调用                        RLM 调用
  Memory、Probe、Trajectory       Memory、Probe、Trajectory
        │                                  │
        └────────── Chat 界面 ─────────────┘
```

**Chat** 是应用对一种 Fork 的呈现：从 Run 的根检查点出发、卸下任务。它不是新概念，也不是新的执行类型。Chat 与来源共享 RLM 与 Memory，不获得来源没有的能力，也没有自动返回或合并。它不继承来源 Run 的目标续跑、轮次上限或待投递编排。带任务的 Fork 呈现为带任务界面，不呈现为 Chat。

## 每日激活

每日自动激活是一次带任务的 Run。同一天可以存在多次带任务 Run；日期在界面中用于分组，不是身份。

```text
调度 ──→ 宿主提交 start ──→ Run 被接纳
              │
              ├─ 上一次自动 Run 未到终态 → 延后（previous_run_active）
              └─ 到期时刻宿主休眠 → 漏发（不补跑）
```

应用不是调度器。激活由宿主或用户管理的系统调度提交；窗口关闭不会计时，界面也不声称关闭后计时仍在运行。漏发显示其到期时刻，不在唤醒时集中补跑。延后显示原因，并可由用户手动开始。两种状态都不停止也不重启已有 Run。

## 导航模型

下表列出工作台的标签页类型。首页、Run 和 Fork 都是标签页，与搜索、Memory 和编辑器一样。Run 标签页的内容是执行工作台。表中的标识对应各标签页内容的视图类型；视图身份、目标、布局与恢复见 [app-workspace](app-workspace.zh.md)。

| 标签页类型 | 用途 |
| --- | --- |
| `home` | 今日激活、近期 Run、Chat 与未完成工作 |
| `run` | 一次带任务执行：状态、控制、轨迹、成果 |
| `fork` | 一个 Fork：Chat 界面或带任务界面 |
| `probe` | Probe 记录、brief、标签与复用 |
| `memory` | Memory 文档、链接与历史 |
| `search` | 跨获准对象的统一搜索 |
| `toolset` | 受管 CLI 目录与绑定 |
| `storage` | 归档、备份、恢复与索引重建 |
| `configuration` | 模型 profile、限额、价格与连接 |
| `presentation` | 已发布的呈现载荷 |
| `editor` | 编辑文档或草稿 |

应用级目的地（首页、搜索、Probe、Memory、Toolset、存储与配置）通过导航或命令面板进入。具体 Run 或 Fork 从会话列表、搜索或执行引用进入。报告和编辑器标签页由提供目标的对象或操作打开，不在侧栏放常驻按钮。有效引用打开目标；目标不可访问时显示原因。

## 默认构成

```text
工作台窗口
├─ 共用外壳
│  ├─ 工具栏侧栏开关
│  ├─ 侧栏：导航与会话列表
│  ├─ 宿主连接状态
│  └─ 命令面板
└─ 平铺工作区
   ├─ 主标签组
   └─ 文档标签组
```

### 共用外壳

左侧栏在标签页布局之外。窗口工具栏始终保留侧栏开关。隐藏侧栏时，空出的宽度归还标签区，不关闭任何标签页；重新展开只显示侧栏，不切换标签页。开关支持键盘操作并公开展开状态。侧栏关闭时若焦点在其中，焦点返回开关；从开关展开时焦点留在开关，下一次按 Tab 进入侧栏。各窗口分别记住自己的选择。侧栏显隐与窄窗口下文档列的自动折叠相互独立。

在会话列表选择 Run 或 Fork 时，打开或激活其标签页，不改变另一个标签页正在观察的子执行。连接指示器描述宿主连接，不表示执行是否在运行。命令面板是窗口级浮层：布局命令作用于获得焦点的标签组，视图命令使用所属视图的上下文，而不是用户最后访问过的 Run。

### 会话归档

会话列表为条目提供「归档」操作，并提供「已归档会话」入口来查找和恢复归档项。默认列表与首页的近期会话列表不显示已归档条目，但仍可通过搜索找到。归档会话不关闭已经打开的标签页。「恢复到会话列表」让会话重新出现在默认列表中，不打开标签页。会话归档是本地会话整理，与重开已关闭标签页和恢复存储备份不同。

### 平铺工作区

主标签组初始获得焦点，显示首页标签页。默认打开操作需要新建标签页时，使用当前获得焦点的标签组。打开 Run 会在标签页中展示完整的[执行工作台](views/run-workspace.zh.md#构成)，而不是在外壳上展示固定的执行面板。右侧文档组按需展开，承载读者希望与主视图并排查看的文档、报告和成果。在 Run 内查看成果与把成果打开为独立标签页，是两种不同的呈现。

窗口变窄时，默认文档列收起，不改写保存的排布。若原先焦点在文档组，焦点回到主组。折叠的文档组有标签页时，窗口工具栏的「文档」按钮可让文档组临时占用主组的位置。打开成功后目标标签页必须可见，无论是新建还是复用。如果目标在折叠组，则显示该组并聚焦目标标签页。「返回主区」将焦点交回主组，恢复其原先的激活标签页与阅读状态。这种切换是临时呈现，不在组之间移动标签页。窗口变宽时，两组连同各自的标签页与阅读状态重新并排显示。用户自己拆出的区域不当成默认文档列收起。

默认展示进展与成果；调试信息、原始记录引用与内部标识默认折叠，需要时展开。默认平铺是初始状态：读者可以移动、拆分或关闭标签组，并显式恢复默认排布。

## 旅程

### 首次运行

首次启动提供明确的模拟样本或附着已有宿主。真实宿主使用已配置的模型 profile，并准备 About Me／Whither，不收集 provider 秘密；模拟路径不需要任何 provider 凭据即可到达设计好的递归工作与报告。[user-guide](user-guide.zh.md) 拥有引导与失败分支。

### 每日运行

用户打开 `home`，看到今日激活及其状态，打开 Run 视图阅读进展。进展以随时间推进的执行及嵌套递归工作呈现，而非平铺对话；[execution-inspector](views/execution-inspector.zh.md) 拥有该呈现。

### 介入

停止、恢复与 fork 从 Run 视图以控制所作用那个执行的修订提交。界面把接纳与完成分开显示；未被答复的提交如何找回，归 [app-workspace](app-workspace.zh.md)。[run-lifecycle](run-lifecycle.zh.md) 拥有动作与状态。

### 调查

Probe 可从 Run、搜索或 Probe 视图打开。Probe 视图把记录确立了什么与它如何被使用分开：brief 与标签描述记录；检索出现、阅读与采纳描述使用。[probe-workspace](views/probe-workspace.zh.md) 拥有该区分。

### 知识

Memory 视图呈现文档、出链与入链、历史，以及引用过它们的执行。[memory-workspace](views/memory-workspace.zh.md) 拥有它。

### 搜索

统一搜索查找 Run、Chat、Probe、Memory 文档、呈现与目录条目，并打开它找到的确切位置。[global-search](views/global-search.zh.md) 拥有排序、筛选与短词处理。

### 呈现

已发布的呈现默认作为独立视图打开，并保留来源引用。[presentation-harness](presentation-harness.zh.md) 拥有载荷与动作；[app-workspace](app-workspace.zh.md) 拥有视图如何打开与恢复。

## 模块对照

| 关注点 | 文档 |
| --- | --- |
| 视图、Tab、布局、恢复 | [app-workspace](app-workspace.zh.md) |
| 令牌、主题、键盘、无障碍 | [app-design-system](app-design-system.zh.md) |
| 首次引导与恢复文案 | [user-guide](user-guide.zh.md) |
| 执行时间线与递归检查 | [execution-inspector](views/execution-inspector.zh.md) |
| Probe 记录、标签与复用 | [probe-workspace](views/probe-workspace.zh.md) |
| Memory 浏览 | [memory-workspace](views/memory-workspace.zh.md) |
| 编辑与草稿 | [workspace-editor](views/workspace-editor.zh.md) |
| CLI 目录浏览 | [toolset-browser](views/toolset-browser.zh.md) |
| 归档、备份与恢复 | [storage-management](views/storage-management.zh.md) |
| 统一搜索 | [global-search](views/global-search.zh.md) |
| 配置编辑 | [app-configuration](views/app-configuration.zh.md) |
| 桌面外壳 | [desktop-app](desktop-app.zh.md) |
| 宿主连接 | [host-connection-protocol](host-connection-protocol.zh.md) |

## 失败与恢复

| 情况 | 用户看到 |
| --- | --- |
| 宿主不可达 | 连接状态 `offline`、最后确认位置、变更类控件禁用 |
| 执行失败 | 保留的轨迹、停止原因、可用恢复动作 |
| 修订冲突 | 冲突的修订与重新加载动作；不静默覆盖 |
| 未授权目标 | 引用显示为不可用，而非空内容 |
| 视图目标无法恢复 | 视图空开并指出缺失目标 |

连接状态与执行状态分开显示。离线视图从不暗示执行已停止。

## 验证

首次运行完成、每日激活状态、介入接纳与视图间引用导航是浏览器通道的目标；今天只有窄窗口构造成了一条真正的浏览器检查，其余仍是契约而非通过的证据。刷新后视图恢复在工作区保存于内存期间根本不可观测——这一点记在 [verification](testing/verification.zh.md)。录制的帧序列重放出与实时会话相同的视图模型，见 [run-workspace §客户端数据链路与渲染](views/run-workspace.zh.md#视图派生与渲染)。无凭据交互检查使用 [agent-scenario-generator](testing/agent-scenario-generator.zh.md) 的脚本来源和正常宿主、数据链路与渲染；原生兼容由其真实 Pi 路径单独证明，不从模拟会话推断。
