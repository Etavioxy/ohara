# 递归上下文运行时

> - **本文档范围**——定义上下文检查、递归调用、目标推进与通信；执行控制归 [run-lifecycle](run-lifecycle.zh.md)。
> - **上下文外置**——留存材料先按引用检查，再将选定部分送入模型 prompt。
> - **显式返回**——递归结果投递给已记录的调用方，不从无关消息推断。

术语遵循 [concepts.zh.md §RLM Runtime](../concepts.zh.md)。运行时由应用实现；Pi 通过 [pi-integration](pi-integration.zh.md) 提供各个 Agent 执行，不要求独立 RLM 框架或第二套模型调用栈。

## 程序化上下文检查

```text
材料引用 ──register──→ 受作用域约束的上下文句柄
                                  ⇅ inspect / compute
                              调用方 Agent
                                  │ invoke(selected refs)
                                  ↓
                             子 Pi 执行
                                  │ result
                                  └────────→ 调用方
```

上下文句柄解析不可变材料修订、格式与大小，使用时重新检查访问权。检查返回选定范围或带来源偏移的匹配集合，不隐式注入整个来源。计算可以分区、过滤与转换获准材料，返回有界结果及依据。输出过大时报告截断并返回接续句柄，不静默丢弃证据。

计算环境暴露上下文句柄与显式递归调用桥，不暴露宿主文件、进程凭据或无限制网络。执行约束遵循 [tool-execution](tool-execution.zh.md)。检查点之后所需的计算状态以持久输入、输出和待处理调用标识表达，不以活跃 REPL 栈表达。

`context` 工具提供 `open`、`inspect` 与 `compute` 操作。`open` 仅接受 `material`、`probe`、`report`、`memory_revision` 或 `session_entry` 类型的具体内容引用，返回句柄及格式／大小元数据。`inspect` 接受句柄、字节范围或字面匹配词，以及正值的最大结果大小。字节范围按 UTF-8 对齐；匹配偏移对应原始字节。`compute` 接受句柄、TypeScript 程序与正值输出字节上限，返回带依据的输出引用。

计算委派给符合 [tool-execution](tool-execution.zh.md) 的执行能力，输入不可变，通过显式 `context.read(handle, range)`／`rlm.invoke(request)` 回调访问材料与递归。计算能力与 AgentSession 构造分开注入；进程内 SDK 会话不是沙盒。仅 Node `vm` 不满足访问约束。执行器必须支持取消及配置的资源／输出上限；不能落实请求作用域时拒绝计算。Console 输出与回调结果分开捕获。

计算接口接受上下文读取与递归调用，不接受 Memory 修改或通用命令执行。程序发起的子调用与直接工具调用产生相同调用记录。中断后程序从已存源码与不可变输入重启；子请求以计算标识及显式调用键确定幂等身份，使重放复用已记录子结果，不重复启动。

## 调用 Interface

```typescript
interface InvocationRequest {
  requestId: string;
  callerExecutionId: string;
  task: string;
  modelProfileRef: string;
  selectedMaterialRefs: string[];
  requestedScopeRef: string;
  reuseAssessmentRef?: string;
}
interface InvocationResult {
  invocationId: string;
  outcome: "completed" | "limited" | "cancelled" | "failed";
  reportRef?: string;
  probeRecordRefs: string[];
  unresolved: string[];
  error?: { code: string; message: string };
}
```

展开未解决探查前，调用方 Agent 通过 [probe-retrieval](probe-retrieval.zh.md) 搜索留存 Probe 并评估复用。需要补充或新调查时传入评估引用与受支持发现；可直接复用时不启动新子调用。纯上下文转换可通过 `context.compute` 运行，不虚构探查或 Probe。

宿主先认证调用方，检查其代际仍活跃，解析 Model Profile 并预留递归预算，再启动。请求作用域与调用方权限、现有资源策略取交集。缺少必要能力时明确失败，不静默换用无关工具执行。被拒绝的启动不创建子 AgentSession。

一次调用拥有一个子会话及其结果槽。RLM 工具可以等待，宿主同时消费子事件；等待不能阻塞 SDK 事件处理、其他会话或控制请求。宿主对每个结果槽只结算一次，并作为父 Pi 工具结果返回。宿主重启后，旧工具回调不复存在。对账遵循 [run-lifecycle §检查点](run-lifecycle.zh.md#检查点)，将持久结果作为普通 follow-up 输入交付重建调用方，不作为未配对原生工具结果。

终结结果保留可用的部分报告。调用完成不证明调用方目标完成。取消沿所属后代传播；迟到结果保留，但不能结算已被替代的调用方代际。独立 Fork 执行没有递归结果槽。

`rlm` 工具提供 `invoke`、`status`、`cancel` 与 `finish`。`status`／`cancel` 仅针对调用方持有的递归调用。子调用以报告引用、Probe 引用、未解决问题与终结结果调用 `finish`；宿主校验并暂存，原生轮次结束后结算。携带报告、来源、提要与标签的 `finish` 同时按 [probe-retrieval §Probe 发布](probe-retrieval.zh.md#probe-发布) 发布 Probe 记录；标识、发布时间、生产者与实际策略由宿主持有。标签经规范化后与报告、提要存于同一修订，因此已发布标签集绝不指向其他修订。轮次结束仍无有效结果时，记录 `failed` 与 `missing_result`，保留可用部分输出。程序调用方使用同一 `InvocationRequest`，另携带显式稳定调用键用于重启对账。

## Model Input

输入组装解析子调用指令、允许的工具声明、任务、选定 Memory 与 Probe 材料，以及必要的调用方消息／工具结果。每项资源按子调用的已解析作用域检查。初始输入携带选中材料的内容及其来源引用——选择由调用方作出，这正是它保持精简的原因；它从不携带全部持久内容或父会话副本。

解析后的 provider／模型／设置及输入引用随调用记录。配置编辑影响后续调用；运行中的模型请求不静默改变身份或权限。选定配置不能满足必要模型能力时，启动明确失败，不任意替换 provider。

`modelProfileRef` 是该调用自己的选定：子调用使用它指名的配置，未指名的继承调用方代际的那份，因为重新推导模型的子调用，会把「哪个模型跑了这件事」答得与父调用不同。继承来的引用不再可解析时启动失败，而不是回退到文档当前的选定，因此运行中 Run 的子调用保持父调用启动时的身份。

## 递归限制

限制作用于嵌套深度、累计启动子调用数与同时可运行子调用数。等待自身后代的子调用挂起并释放运行许可，在请求下一模型轮次前重新取得许可。重新取得许可前，宿主保持异步工具回调待完成，使 Pi 不能自动越过等待继续。等待中的 AgentSession 仍可观察，避免父调用持有唯一许可、排队子调用永远无法启动。取值来自 Recursion Limit Config；本文不引入固定数值默认。后代共享祖先计数，不能通过再创建子调用重置树预算。启动预留与运行许可释放由宿主持久化、串行处理。子调用结束不减少累计启动数；仅在启动前取消的预留才退还。深度按持久父链计算，不采信模型声明。

达到深度或累计限制时，工具返回 `limited` 及未解决工作。并发容量已满时，工作进入可取消队列，启动前重新检查限制与作用域。调低限制后阻止超额的新启动；已启动工作继续计数，只有显式控制动作才取消。

## Goal Harness

`goal` 工具提供 `assess` 与 `transition`。`transition` 记录任务标签与显式任务变化理由，不暴露检查点控制；宿主以该可观测信号触发 Checkpoint Hook。`assess` 暂存 Agent 的目标判断，在轮次结束时结算。在稳定结束的轮次，Agent 提供带支持结果引用的 `fulfilled`，或带未解决工作与下一方向的 `unfulfilled`。运行时校验评估结构，不裁定分析真实性。评估缺失或畸形不表示完成。

目标未完成时，自动推进先持久消耗一个目标 round，再投递下一 prompt。一个 round 是一次 Goal Harness 接续周期，不是子调用、工具调用或 provider 重试。上限独立于递归限制配置。耗尽后目标仍未完成，执行进入等待并显示停止原因。时间／hook／用户输入使用 [run-lifecycle](run-lifecycle.zh.md) 的投递机制。

## Agent Messaging

消息包含 `messageId`、发送方、接收方、来源材料引用与内容。宿主认证两端，按接收方权限校验内容来源；受限材料派生内容继承其限制。来源不明时拒绝，不当作公开内容。投递时再次检查接收方授权。

接受的消息进入持久接收箱，在稳定输入边界投递，不打断工具调用。投递标识防止重复注入。消息不能结算递归结果槽或合并 Fork。投递拒绝的错误不暴露受限来源内容。

## 上下文生命周期

Pi 执行工作上下文压缩；应用接续状态独立保留持久材料与调用引用。Fork 启动从可读 Memory、已记录任务／结果摘要与选定来源引用重建精简上下文，不要求全量历史输入。可用的 provider 缓存前缀仅作为优化，不要求构建输入前预测命中；缓存过期或缺失因此使用同一精简路径。缓存可用性是效率信号，不决定权限或记录保留。

主执行与子执行通过 [run-workspace](views/run-workspace.zh.md) 暴露相同的基本状态／历史／工具进度观察能力。可观察不等于获准绕过调用方独立引导子调用。
