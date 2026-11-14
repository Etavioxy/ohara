# Agent 场景发生器

> - **本文档范围**——定义确定性的 Agent 脚本序列、注入接缝与界面行为样本；生产执行归 [pi-integration](../pi-integration.zh.md) 和 [rlm-runtime](../rlm-runtime.zh.md)。
> - **单一客户端路径**——模拟决策经过正常宿主／数据链路接口，不另造组件专用 mock store。
> - **时间可推动**——进度、闩点与失败显式推进，不依赖 sleep。
> - **证据分离**——模拟界面逼真不证明 provider、持久化或权限实现正确。

管理面板的开发与验证不需要模型供应商凭据或计费调用。发生器提供设计好的 Agent 行为，不是第二套产品运行时，也不生成所谓隐藏推理。它只用于开发／测试，明确标记模拟来源，并绑定隔离的临时数据根；生产正常启动不能静默选中它。

## 接缝与适配

```text
场景程序 ─→ 脚本决策适配 ─┐
                         ├→ 宿主领域模块 → HTTP / WebSocket
已配置 Pi ─→ 生产适配 ───┘                      ↓
                                          投影 → 真实应用
```

接缝位于 [pi-integration](../pi-integration.zh.md) 使用的可控会话／规范事件位置。真实与脚本适配保持相同的启动身份、代际、取消、订阅生命周期和结果／错误语义。脚本适配决定 Agent 说什么、调用什么；领域写入、权限检查、子调用登记和持久请求仍经过所属模块。模拟调用树来自这些决策及记录关系，不把完成的视图模型直接塞进 UI。

两条证据路径共用同一场景定义。界面／交互运行使用脚本会话适配，无需真实模型即可验证管理面板。内核／原生兼容运行在真实 Pi 会话之下使用脚本模型响应适配，Pi、工具、原生历史、宿主传输和存储均保持真实。替换整个会话不能算原生接续测试通过。两种适配只是对决策来源的可选替换，不同时替换宿主、存储与渲染。模型响应适配为绑定 actor 提供上游 `streamSimple`：`say` 在当前响应内产生文本增量，`call` 以工具调用结束该响应，completed 的 `settle` 正常结束响应。工具结果槽依据真实 Pi 的工具完成观察结算，不依据脚本的 call 指令结算。输入闩点可以保持流式响应而无需 sleep；取消只关闭该 actor 的响应。队列容量明确且有界。

宿主尚不支持的特性明确显示不支持，并指出缺少的契约／测试。作者回到对应设计，增加或修改该特性及测试，再重新生成序列。禁止临时加组件专用字段或删掉困难样本来让演示变绿。

## 场景程序

```typescript
interface AgentScenario {
  id: string;
  seed: string;
  epoch: string;
  timeZone: string;
  actors: { key: string; role: "main" | "child" | "fork";
    sourceKey?: string; scopeFixture: string }[];
  initialDataRef: string;
  steps: ScriptedStep[];
  covers: string[];
}
type ScriptedStep =
  | { kind: "say"; actor: string; text: string; chunkKey?: string }
  | { kind: "call"; actor: string; tool: string;
      callKey: string; parameters: unknown }
  | { kind: "await_input"; actor: string; gate: string }
  | { kind: "await_result"; actor: string; callKey: string }
  | { kind: "release"; gate: string }
  | { kind: "advance_time"; to: string }
  | { kind: "fail"; actor: string; code: string; retryable: boolean }
  | { kind: "settle"; actor: string; outcome: "completed" | "limited" | "cancelled" };
interface ScenarioController {
  step(): Promise<{ position: number; blockedOn?: string }>;
  runUntil(gate: string): Promise<{ position: number; blockedOn?: string }>;
  release(gate: string): void;
  reset(): Promise<void>;
  inspect(): { scenarioId: string; seed: string; position: number;
    blockedOn?: string; logicalTime: string; pendingCalls: string[] };
  trace(): readonly ScenarioTraceEntry[];
}
interface ScenarioTraceEntry {
  position: number;
  logicalTime: string;
  kind: ScriptedStep["kind"];
  actor?: string;
  status: "applied" | "blocked" | "unsupported" | "failed";
  code?: string;
}
```

控制器接收负责发言／工具／结算的效果适配与明确的正整数步数上限。效果返回 applied 或带安全原因的 unsupported；效果失败记录错误并停止推进。输入步被阻塞时保留当前位置，直到明确释放命名闩点。时间不得后退。轨迹读取返回分离快照，不暴露可变内部状态。并发控制操作直接拒绝，不交错修改位置。

Actor 和调用键是稳定样本身份；生成的宿主 ID 在轨迹中映射并展示。先有父执行再有子执行，返回结果必须有已记录调用方，分叉只记录来源而没有返回槽。工具参数按真实登记声明校验，身份来自绑定 actor，不接受载荷自报身份。工具失败与拒绝仍是失败，不转成脚本成功。

初始材料经正常发布／仓库接口写入临时根。Probe 报告、提要和标签保持同修订；既有采用引用真实样本输出。标签和入链不授予访问权。种子记录只是准备数据，不证明某次执行真的做过外部操作。每项特性声明同时指出准备记录和之后展示该特性的动作。

`runUntil` 在命名闩点、不可解析依赖、失败或有限程序结束时停止；有配置步数上限，不无限轮询。等待工具／子调用不阻塞宿主事件循环。Reset 只取消自有样本工作、替换该样本隔离状态，不重置用户工作台或真实宿主数据。场景指令不接受 shell 命令或宿主私有路径作为逃生口。

## 特性样本包

| 包 | 设计行为 | 可见证据 |
| --- | --- | --- |
| `daily-and-fork` | 每日与主动 Run、初始检查点、卸任务分叉、用户显式输入 | 任务／对话页独立，源执行不变，不继承自动任务投递 |
| `recursive-work` | 嵌套与并行调用、父级等待、工具、消息、部分结果 | 时间泳道、稳定选择、结果返回关系与等待原因 |
| `failure-and-limits` | 失败、独立重试尝试、取消、深度／轮次上限、缺失用量 | 受限不算成功，未知不算零，停止在确认前保持待完成 |
| `probe-reuse` | 发布、检索、阅读、采用、补充、标签纠正与跨日复用 | Brief／标签、独立指标、明确时区日历与消费矩阵 |
| `memory-and-editor` | 共享 Memory、链接、订阅、新修订与竞争编辑 | 版本差异、草稿保留、明确冲突，不创建分叉私有仓库 |
| `workspace-continuity` | 报告、复制视图、分屏／移动、关闭／重开、重启 | 布局／锚点／筛选恢复，不重复命令 |
| `transport-and-access` | 接受后断线、有效／失效游标与撤权 | 持久补齐、请求对账、清除受限预览 |
| `scale-and-mixed-text` | 密集递归、长标题、未知时刻、中文短词与 Unicode 变体 | 虚拟布局、可读回退、正确搜索锚点、不伪造日期 |

断线与撤权由驱动在真实传输／策略接缝推动，不让假 Agent 宣布网络离线；不再替换这些设施的实现。

## 调试面与轨迹

隔离场景宿主提供正常应用端点及本地开发控制器。应用持续显示模拟来源、场景 ID 与 seed，提供单步、运行到闩点、释放与重置。生产／远程宿主不开放控制器，报告和 Agent 工具不能调用它。开发控件不是普通用户使用产品的强制界面。可选本地接口为 `GET /api/development/scenario` 读取状态，`POST /api/development/scenario` 接受闭合命令：`{kind:"step"}`、`{kind:"run_until",gate}`、`{kind:"release",gate}`、`{kind:"reset"}`、`{kind:"load",packId,seed}`。两者遵循正常宿主认证，变更要求配置的 Origin。未知属性和命令被拒绝；未装配此接口的正常宿主明确不可用，不隐式选择默认场景。加载／重置只替换工厂自有的临时数据集，保留普通应用 Workspace State。

每次运行输出 actor／调用身份映射、逻辑时间、源动作、结果领域引用、请求 ID、发出事实与失败预期。相同程序与 seed 重放得到相同规范轨迹和投影状态，只排除明确记录的传输／进程身份。截图固定视口、主题、字体可用性与逻辑时间，不通过改写源事实隐藏随机生产 ID。

特性清单将每个 `covers` 条目映射到可达脚本动作及其产品契约。未知特性校验失败。缺少样本包或不支持的特性保留为显式缺口；只有清单条目而没有动作和可观测断言不算覆盖。每项声明包含已登记特性、契约锚点、具体步骤或附真实操作者命令的输入闩点，以及有类型的领域观察。必需特性独立于声明，删除声明不能删除义务。加载或校验样本只校验设计，不代表断言通过：未评估项是未知，缺少观察能力是 unsupported。

## 体验与验证

用发生器交互探索阅读、选择、导航、平铺、对话框提升和报告交互，再决定最终 UI 排列。保留截图与动作轨迹，不编造从未发生的真人认可。视觉遵循 [app-design-system](../app-design-system.zh.md)，其独立评审轴与浏览器／运行证据分开。

测试覆盖确定性重放、释放闩点、取消、有界推进、畸形程序、身份冲突与重置隔离。整应用检查使用真实 HTTP／WebSocket、持久化和渲染，只替换一个决策来源。原生会话检查独立运行真实 Pi 路径。两条路径都不需要 provider 秘密，也不证明某个计费模型的回答质量或真实远端连通性。
