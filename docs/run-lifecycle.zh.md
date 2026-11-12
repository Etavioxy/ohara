# 执行生命周期

> - **本文档范围**——定义执行控制、编排与接续；子调用机制归 [rlm-runtime](rlm-runtime.zh.md)。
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

CLI 将 `ohara run start`、`wake`、`stop`、`resume` 与 `fork` 映射到这些动作。针对已有执行的命令接受 `--execution`，resume／fork 接受 `--checkpoint`，start 接受 `--about-me` 与 `--whither` 引用及可选 `--prompt`。`ohara service start|stop|status` 独立于执行控制所有者。Service start 将所有者与调用终端分离，关闭客户端持有的标准流，等待已认证健康端点可用后返回。Service stop 执行下文所有者退出契约。Cron 调用 `run start` 或 `run wake`，不另启不受管 Pi 进程。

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

`waiting` 表示收到输入或已记录条件后可以继续，不表示目标完成。目标分类遵循 [rlm-runtime §Goal Harness](rlm-runtime.zh.md#goal-harness)。Pi 进程退出但未对账出完成记录时，进入 `interrupted` 或 `failed`，不进入 `completed`。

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
    observedEntryId: string; resumeUserEntryId: string; snapshotRef: string }[];
  continuationRef: string;
  memoryVersionRef: string;
  configurationRef: string;
  pendingActionRefs: string[];
}
```

`continuationRef` 解析调用图、待返回子结果、目标计数、接收箱与编排位置，以及截止观测位置的任务／发现／来源引用上下文清单。`snapshotRef` 解析来源会话、完整条目字节长度与前缀哈希的不可变描述。Append-only 原生字节通过 Storage 保持可用；捕获不在每个 hook 复制整个前缀。分支构造按需实体化精确前缀。`resumeUserEntryId` 是 Pi `get_fork_messages` 返回的有效前序用户消息锚点；`observedEntryId` 是实际 hook 位置，两者不必相同。

引用均可解析、每个实体化会话拥有有效锚点、待处理外部效果有已对账处置后，检查点才可接续。Pi 不能恢复进行中的工具帧。所有者从安全锚点重启，将上下文清单与持久子结果作为普通输入提供，不伪造 tool-use／result 配对。待完成 provider 请求按逻辑重启，不接续部分 token 流。

接续在影响活跃代际前预检权限、修订、检查点引用与待处理效果处置，再停止该代际，按下文会话分支构造创建新代际。源代际与后续历史保留。作用域按现有授权重新校验；历史配置不能恢复已撤销权限。当前共享 Memory 仍是权威，自历史引用以来的变化通过 [memory](memory.zh.md) 提供。

### 会话分支构造

所有者在私有会话路径实体化不可变原生快照，启动仅用于构造的 Pi 进程读取该副本，在 `resumeUserEntryId` 请求 RPC `fork`。该进程不打开源执行的活跃文件。Pi 创建新会话身份／文件后，所有者读取状态、记录来源快照关系，仅在创建成功后注册为新代际。构造副本不注册为活跃执行。保留被引用快照，使原生 `parentSession` 引用仍可解析。上游 fork 取消时终止构造，不激活代际。

RPC fork 返回所选用户文本，不自动提交。所有者提交截止 `observedEntryId` 的重建任务上下文、选定结果与待处理调用描述。重建不重放过去外部命令，也不向 Agent 描述检查点管理。中断子结果在新的稳定输入边界投递，不返回已消失的工具回调。未完成子调用从自身安全位置重建；没有安全位置时明确保持未解决。

## 分叉

分叉使用会话分支构造，不停止或改变源执行。从检查点位置与问题创建独立标识的执行，拥有自己的会话、控制修订与状态；记录来源链接，但不设置父结果槽。源执行后续接续不重定向分叉。分叉启动遵循 [rlm-runtime §上下文生命周期](rlm-runtime.zh.md#上下文生命周期) 的精简上下文行为。

检查点缺失、引用不可解析、控制修订冲突与必要能力不可用时，返回明确错误，不部分激活新代际。
