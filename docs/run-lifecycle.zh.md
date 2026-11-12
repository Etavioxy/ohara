# 执行生命周期

> - **本文档范围**——定义执行控制、Run Executable 命令面、编排与接续；子调用机制归 [rlm-runtime](rlm-runtime.zh.md)。
> - **持久控制**——接受的控制动作先取得持久标识，再改变执行。
> - **显式接续**——可恢复位置描述已记录工作，不是外部环境快照。

术语遵循 [concepts.zh.md §Agent Run、§Checkpoint 与 §Fork](../concepts.zh.md)。Run Executable 的 CLI 请求到达 [pi-integration](pi-integration.zh.md) 描述的 headless 所有者；启动 CLI 客户端不创建竞争所有者。

## 控制 Interface

```typescript
type ExecutionState = "ready" | "running" | "waiting" | "stopping"
  | "stopped" | "completed" | "failed" | "interrupted";
type ExecutionAction =
  | { kind: "start"; aboutMeRef: string; whitherRef: string; prompt?: string }
  | { kind: "wake"; executionId: string; prompt: string }
  | { kind: "stop"; executionId: string }
  | { kind: "resume"; executionId: string; checkpointId: string }
  | { kind: "fork"; executionId: string; checkpointId: string; question: string };
```

每个动作还携带 `requestId` 与已认证操作者。针对已有执行的动作要求预期执行修订；`start` 分配新的主执行身份。相同状态／控制契约也作用于子执行与 Fork，但不将它们称为 Agent Run。子执行 `stop` 取消对应递归调用；子执行 resume／fork 仅通过调用方持有的接续动作接受，避免脱离或重复待返回结果。同一请求标识与相同载荷重试时返回已记录结果；换用不同载荷则失败。控制修订随已接受控制与生命周期转换推进，不随 token 增量或普通进度事件推进。过时修订失败，不改变执行。接受与最终完成是不同结果。

Run Executable 与工作台向所有者提交同一控制动作。应用入口可供用户管理的 cron 以 headless 方式使用，不启动或包裹 Pi CLI。启动应用时先发现已认证的现有所有者，再决定是否创建新所有者。所有者激活使执行生命周期独立于启动终端，仅在初始化完成后发布可用端点；所有者退出与停止单个执行区分。

## Run Executable

可执行文件名为 `ohara`。每个控制子命令对应一个控制动作，并在标准输出打印单个 JSON 对象。

```text
ohara start   --about-me <ref> --whither <ref> [--prompt <text>]
ohara wake    <executionId> --prompt <text> [--expected-revision <n>]
ohara stop    <executionId> [--expected-revision <n>]
ohara resume  <executionId> --checkpoint <checkpointId> [--expected-revision <n>]
ohara fork    <executionId> --checkpoint <checkpointId> --question <text>
ohara status  <executionId>
ohara serve   [--port <n>]
ohara tool    <catalog-path> [args...]
```

`start`、`wake`、`stop`、`resume` 与 `fork` 提交对应动作并打印 `{ "requestId": string, "accepted": boolean, "state": ExecutionState }`。`status` 打印当前执行行，不提交动作。`serve` 在前台启动所有者，就绪后打印实际来源。`tool` 解析分类路径并执行受管 CLI；解析与权限规则归 [tool-execution §调用入口](tool-execution.zh.md#调用入口)，`_` 是同一子命令去掉前缀的形式。

退出码：`0` 表示请求已接受或读取成功，`2` 表示参数格式错误，`3` 表示所有者不可用，`4` 表示修订冲突，`5` 表示动作被拒。被拒动作仍打印 JSON 体，调用方以退出码而非解析文字区分拒绝与传输失败。

可执行文件从 [storage](storage.zh.md) 描述的私有运行目录读取所有者端点与本地凭据。它不假定端口 `4511`，在租约存活时不创建第二个所有者。`--expected-revision` 可选；省略时所有者对当前修订执行动作并报告所用修订。

## 状态与激活

```text
ready ──start──→ running ──await input──→ waiting
                  ↑                       │
                  └────────wake───────────┘
running / waiting ──stop──→ stopping ──settle──→ stopped
running ──goal fulfilled──→ completed
running ──failure──→ failed
running / stopping ──owner lost──→ interrupted
stopped / completed / failed / interrupted ──resume──→ running
```

`start` 解析可读的 About Me 与 Whither，在提交工作前保存配置引用。输入缺失或未授权时不激活。对运行中执行的 `wake` 排队为下个投递边界的 follow-up，对等待中的执行则激活工作。已停止执行要求显式 resume，不隐式 wake。终态执行拒绝 wake。

`waiting` 表示收到输入或已记录条件后可以继续，不表示目标完成。目标分类遵循 [rlm-runtime §Goal Harness](rlm-runtime.zh.md#goal-harness)。所有者／会话失败但未对账出完成记录时，进入 `interrupted` 或 `failed`，不进入 `completed`。

## 停止

停止先禁止新的编排投递与子调用启动，再请求取消活跃的所属调用与 Pi 工作。确认终止或稳定结束前保持 `stopping`。停止期间到达的结果保留，但不触发下一轮。分叉独立，不随源执行停止而取消。

工具报告外部效果已完成、失败或未知。未知效果保留在被中断动作上供检查；停止不报告回滚。重试这种动作要求先对账，而非自动重放。所有者退出时记录被中断工作并释放资源；查看者断开不等于所有者退出。

## Run Orchestration

投递记录包含 `deliveryId`、执行代际、prompt 引用、条件与投递状态。条件为 `initial`、带时间点的 `time`，或带可观测事件引用的 `hook`。所有者检查到期条件；cron 仅激活面向所有者的 CLI。

编排接受 `executionId`、预期修订、prompt，以及 `{kind:"time",at}` 或 `{kind:"hook",eventKind}`。Hook 种类为 `task_transition`、`invocation_started`、`invocation_finished` 与 `turn_settled`。每个编排仅投递一次；重复投递要求另建显式编排。取消仅在提交前成功，否则返回已记录投递状态。所有者不求值模型生成的任意条件代码。

所有者串行处理已接受投递，重新检查授权，并关联原生已提交输入。提交结果不明时，先从原生历史对账，再决定重试。Pi 已确认的投递不因调用方断开而重发。停止与接续使被替代代际的待投递失效，但保留可检查记录，不删除。

## 检查点

Checkpoint Hook 监听显式任务转换信号及递归进入／返回事件，不从自由文本猜测任务切换，也不向模型暴露检查点工具。信号启动捕获；发布等待一致的原生条目边界与应用状态。

```typescript
interface CheckpointState {
  checkpointId: string;
  runId: string;
  generation: string;
  sessionPositions: { executionId: string; sessionId: string;
    observedEntryId: string; resumeEntryId: string; snapshotRef: string }[];
  continuationRef: string;
  memoryVersionRef: string;
  configurationRef: string;
  pendingActionRefs: string[];
}
```

`continuationRef` 解析调用图、待返回子结果、目标计数、接收箱与编排位置，以及截止观测位置的任务／发现／来源引用上下文清单。`snapshotRef` 解析来源会话、完整条目字节长度与前缀哈希的不可变描述。Append-only 原生字节通过 Storage 保持可用；捕获不在每个 hook 复制整个前缀。分支构造按需实体化精确前缀。`observedEntryId` 是实际 hook 位置；`resumeEntryId` 是该位置或工具调用／结果历史完整的前序原生条目。SDK 分支可直接定位原生条目，不限于用户消息。仍有工具调用等待结果的条目不能作为可接续模型上下文叶节点。

引用均可解析、每个实体化会话拥有有效锚点、待处理外部效果有已对账处置后，检查点才可接续。Pi 不能恢复进行中的工具帧。所有者从安全锚点重启，将上下文清单与持久子结果作为普通输入提供，不伪造 tool-use／result 配对。待完成 provider 请求按逻辑重启，不接续部分 token 流。

接续在影响活跃代际前预检权限、修订、检查点引用与待处理效果处置，再停止该代际，按下文会话分支构造创建新代际。源代际与后续历史保留。作用域按现有授权重新校验；历史配置不能恢复已撤销权限。当前共享 Memory 仍是权威，自历史引用以来的变化通过 [memory](memory.zh.md) 提供。

### 会话分支构造

所有者解析保留的原生快照，通过其 SessionManager 的 `createBranchedSession(resumeEntryId)` 创建新身份的原生会话文件。该操作不移动源活跃会话的叶节点，也不释放源会话。所有者以独立 SessionManager 打开结果文件，按解析后的作用域／模型配置／资源创建 AgentSession，并在激活前安装观察。被引用原生父文件保持可解析。构造失败不发布活跃代际。

安全叶节点早于观测 hook 时，所有者将截止 `observedEntryId` 的任务上下文、选定结果与待处理调用描述作为普通输入提供。不重放过去外部命令、不注入孤立工具结果，也不向 Agent 描述检查点管理。中断子结果在新稳定输入边界到达，不经过随旧所有者消失的回调。未完成子调用从自身安全位置重建；没有安全位置时明确保持未解决。

## 分叉

分叉使用会话分支构造，不停止或改变源执行。从检查点位置与问题创建独立标识的执行，拥有自己的会话、控制修订与状态；记录来源链接，但不设置父结果槽。源执行后续接续不重定向分叉。分叉启动遵循 [rlm-runtime §上下文生命周期](rlm-runtime.zh.md#上下文生命周期) 的精简上下文行为。

检查点缺失、引用不可解析、控制修订冲突与必要能力不可用时，返回明确错误，不部分激活新代际。
