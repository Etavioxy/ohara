# 执行生命周期

> - **本文档范围**——定义执行控制、Run Executable 命令面、编排与接续；子调用机制归 [rlm-runtime](rlm-runtime.zh.md)。
> - **持久控制**——接受的控制动作先取得持久标识，再改变执行。
> - **显式接续**——可恢复位置描述已记录工作，不是外部环境快照。

术语遵循 [concepts.zh.md §Agent Run、§Checkpoint 与 §Fork](../concepts.zh.md)。Run Executable 的 CLI 请求到达 [pi-integration](pi-integration.zh.md) 描述的 headless 宿主；启动 CLI 客户端不创建竞争宿主。

## 控制 Interface

```typescript
type ExecutionState = "ready" | "running" | "waiting" | "stopping"
  | "stopped" | "completed" | "failed" | "interrupted";
type ExecutionAction =
  | { kind: "start"; aboutMeRef: string; whitherRef: string; prompt?: string;
      profileId?: string }
  | { kind: "wake"; executionId: string; prompt: string }
  | { kind: "stop"; executionId: string }
  | { kind: "resume"; executionId: string; checkpointId: string }
  | { kind: "fork"; executionId: string; checkpointId: string; question: string;
      direction?: "retain_task" | "release_task" };
```

每个动作还携带 `requestId` 与已认证操作者。针对已有执行的动作要求预期执行修订；`start` 分配新的主执行身份。相同状态／控制契约也作用于子执行与 Fork，但不将它们称为 Agent Run。子执行 `stop` 取消对应递归调用；子执行 resume／fork 仅通过调用方持有的接续动作接受，避免脱离或重复待返回结果。同一请求标识与相同载荷重试时返回已记录结果；换用不同载荷则失败。控制修订随已接受控制与生命周期转换推进，不随 token 增量或普通进度事件推进。过时修订失败，不改变执行。接受与最终完成是不同结果。

Run Executable 与工作台向 Run Executable 的宿主模式提交同一控制动作。应用入口可供用户管理的 cron 以 headless 方式使用，不启动或包裹 Pi CLI。启动应用时先发现已认证的现有宿主，再决定是否创建新宿主。宿主激活使执行生命周期独立于启动终端，仅在初始化完成后发布可用端点；宿主退出与停止单个执行区分。

## Run Executable

可执行文件名为 `ohara`。每个子命令在标准输出打印一个 JSON 对象，只有一处例外：面向人而不是面向调用方的运行改为打印文本。[输出模式](#输出模式) 说明何时是哪一种。

```text
ohara onboard [--non-interactive --accept-risk] [--mode <mode>]
ohara verify  [--profile <id>] [--all] [--live]
ohara start   --about-me <ref> --whither <ref> [--prompt <text>] [--profile <id>]
ohara wake    <executionId> --prompt <text> [--expected-revision <n>]
ohara stop    <executionId> [--expected-revision <n>]
ohara resume  <executionId> --checkpoint <checkpointId> [--expected-revision <n>]
ohara fork    <executionId> --checkpoint <checkpointId> --question <text> [--direction retain_task|release_task]
ohara status  <executionId>
ohara serve   [--port <n>]
ohara tool    <catalog-path> [args...]
ohara backup  --to <directory>
ohara restore --from <bundle> --to <directory>
ohara archive <reference>
ohara probe   <term> [term...]
ohara memory  <read|change|links> [args...]
ohara scenario --pack <id> --seed <value> [--port <n>]
```

`backup`、`restore`、`archive`、`probe` 与 `memory` 是 [storage](storage.zh.md) 记录的归档与知识读取；`scenario` 启动一个隔离的开发宿主，提供该包指定的脚本决策源并打印其发布端点——它属于 [agent-scenario-generator](testing/agent-scenario-generator.zh.md) 拥有的无凭据探索通道，不是控制动作。

`restore` 把一份备份包的哈希校验进一个新的私有根，并拒绝活跃目标。它出现在这份清单上，因为该能力可达：存在于服务里却不在可执行文件里的恢复，是没人用得上的能力。

`probe` 接受检索词并打印一页结果；`memory` 接受三个动词之一并打印该动词的结果。两者都不接受分类路径：它们读宿主已经发布的东西，而一个路径参数会暗示它们操作调用方指名的文件。

`start`、`wake`、`stop`、`resume` 与 `fork` 提交对应动作并打印 `{ "requestId": string, "accepted": boolean, "state": ExecutionState }`。`status` 打印当前执行行，不提交动作。`serve` 在前台启动宿主，就绪后打印一行 JSON：

```typescript
interface ServeReport {
  origin: string;        // 实际绑定的来源，不是配置端口
  port: number;
  instanceId: string;
  workspaceUrl?: string; // 可直接打开的工作台地址，携带一次性配对令牌
  alreadyRunning?: boolean; // 端点已存在时，本次未启动新宿主
}
```

`workspaceUrl` 承载[配对令牌](host-connection-protocol.zh.md#配对与会话生命周期)，使浏览器或命令行用户不必自行拼装一次配对就能打开工作台。它只在本次运行签发令牌时出现；端点已经存在时不由这里转发那个宿主自身的令牌，字段因此缺席。`origin` 与实际端口一致，配置端口被占用而递增时以递增后的值为准。

`tool` 解析分类路径并执行受管 CLI；解析与权限规则归 [tool-execution §调用入口](tool-execution.zh.md#调用入口)，`_` 是同一子命令去掉前缀的形式。

`onboard` 不提交控制动作：它写入配置并验证它。其提问、模式、可续跑性与验证步骤归[引导安装](onboarding.zh.md)。

`verify` 问的是文档已声明的一份配置能不能用。它不是控制动作，也不写任何执行：它读取文档、解析一份配置，并报告解析的结果。[引导安装 §验证](onboarding.zh.md#验证) 拥有一次配置验证检查什么、花什么；本节只拥有它为什么是自己的子命令，而不是 `onboard` 的一个参数。

验证是一个有自己对象的动作，因此是一个子命令。作为 `onboard` 的一种模式，它做不到它被造出来要做的那件事：一次引导运行是在它写下的那一份配置上收敛的序列，而出问题的人问的是「我有几份配置，坏的是哪一份」。`verify` 对文档里任意一份回答这个问题，也对全部一起回答。它也让答案可以在不重新进入产生那份配置的流程的前提下被读到，而那正是静默失败把人留在了其中的状态。

退出码：`0` 表示请求已接受或读取成功，`2` 表示参数格式错误，`3` 表示宿主不可用，`4` 表示修订冲突，`5` 表示动作被拒。被拒动作仍打印 JSON 体，调用方以退出码而非解析文字区分拒绝与传输失败。

### 输出模式

每次运行打印这两种中的哪一种，由 stdout 的去向决定，不由开关决定，因为读者就在流的那一端。

| stdout | 打印 |
| --- | --- |
| 终端 | 文本：发生了什么，接下来跑什么 |
| 不是终端 | 一个 JSON 对象，别无其他 |

`onboard` 是这条规则要紧的子命令：它是唯一会等人作出反应的那个，因此它的输出有一位不做解析的读者。`serve` 两种情形都打印它那一行 JSON，因为宿主的端点是人也读、脚本也解析而不希望改写格式的事实。

stdout 被重定向的运行是机器运行，即使它的 stdin 是终端；因此被管道的 `onboard` 输出对象，而它仍然需要的提问走终端的 stderr。两位读者，两条流。

可执行文件从 [storage](storage.zh.md) 描述的私有运行目录读取宿主端点与本地凭据。它不假定端口 `4511`，在租约存活时不创建第二个宿主。`--expected-revision` 可选；省略时宿主对当前修订执行动作并报告所用修订。

## 状态与激活

```text
ready ──start──→ running ──await input──→ waiting
                  ↑                       │
                  └────────wake───────────┘
running / waiting ──stop──→ stopping ──settle──→ stopped
running ──goal fulfilled──→ completed
running ──failure──→ failed
running / stopping ──host lost──→ interrupted
stopped / completed / failed / interrupted ──resume──→ running
```

`start` 解析可读的 About Me 与 Whither，在提交工作前保存配置引用。输入缺失或未授权时不激活。对运行中执行的 `wake` 排队为下个投递边界的 follow-up，对等待中的执行则激活工作。已停止执行要求显式 resume，不隐式 wake。终态执行拒绝 wake。

`start` 是唯一选定配置的动作，`profileId` 是它的指名方式。指名的启动使用该配置；未指名的启动使用文档的选定，因此代一位没有选择模型的读者提交时，调用方不必编造一个。指名了文档未声明的配置，或既无选定又无指名，是被拒绝的动作，而不是用替代配置启动：解析配置的挂点在会话存在之前就拒绝，因此拒绝不创建任何 AgentSession。子调用继承其调用方代际启动时的配置，除非该调用自己指名，这条规则归 [rlm-runtime](rlm-runtime.zh.md)。

### 输入解析

输入从数据根按固定文件名读取，返回时已移除其 HTML 注释。

```typescript
interface InputFiles {
  aboutMe: string;
  whither: string;
}
```

引用段与文件名刻意不同：调用方输入 `ohara://input/about-me`，它到达的文件是 `AboutMe.md`。段是标识符；文件名是人打开的文档。

HTML 注释是给编辑这份文件的人看的引导，因此在正文进入 prompt 前被剥离。从未编辑过的占位因此解析为空正文，而不是解析为用户并未写下的一组指令。剥离不是 Markdown 解析：输入是散文，注释由 `<!--` 与 `-->` 界定，出现在哪里都一样。

缺失输入与不可读输入是同一结果：调用方拒绝激活，而不是在没有上下文的情况下启动执行。不指向这两份输入的引用同样不可读，因此这条路径无法读取任意文件。

没有输入的数据根会为每份写一个占位，只写一次，绝不覆盖。占位内容归 [user-guide §输入占位](user-guide.zh.md#输入占位)。

宿主在首次运行时写入占位，与创建数据根、写入初始配置是同一个动作。因此跳过引导安装的用户仍有文件可打开。[app-configuration §配置文件](views/app-configuration.zh.md#配置文件) 拥有该首次运行动作，同一节也陈述全新文档含有什么、不含有什么。

`waiting` 表示收到输入或已记录条件后可以继续，不表示目标完成。目标分类遵循 [rlm-runtime §Goal Harness](rlm-runtime.zh.md#goal-harness)。宿主／会话失败但未对账出完成记录时，进入 `interrupted` 或 `failed`，不进入 `completed`。驱动宿主创建的子执行或已完成对账的保留执行之前，宿主向控制服务内部登记其权威身份、不透明代次、状态与修订。登记不发提示、不恢复也不创建任务；已有身份不能通过登记覆盖。这不是 HTTP 控制动作，也不是 Agent 工具。

## 停止

停止先禁止新的编排投递与子调用启动，再请求取消活跃的所属调用与 Pi 工作。确认终止或稳定结束前保持 `stopping`。停止期间到达的结果保留，但不触发下一轮。分叉独立，不随源执行停止而取消。

工具报告外部效果已完成、失败或未知。未知效果保留在被中断动作上供检查；停止不报告回滚。重试这种动作要求先对账，而非自动重放。宿主退出时记录被中断工作并释放资源；查看者断开不等于宿主退出。

## Run Orchestration

投递记录包含 `deliveryId`、执行代际、prompt 引用、条件与投递状态。条件为 `initial`、带时间点的 `time`，或带可观测事件引用的 `hook`。宿主检查到期条件；cron 仅激活面向宿主的 CLI。

编排接受 `executionId`、预期修订、prompt，以及 `{kind:"time",at}` 或 `{kind:"hook",eventKind}`。Hook 种类为 `task_transition`、`invocation_started`、`invocation_finished` 与 `turn_settled`。每个编排仅投递一次；重复投递要求另建显式编排。取消仅在提交前成功，否则返回已记录投递状态。宿主不求值模型生成的任意条件代码。

宿主串行处理已接受投递，重新检查授权，并关联原生已提交输入。提交结果不明时，先从原生历史对账，再决定重试。Pi 已确认的投递不因调用方断开而重发。停止与接续使被替代代际的待投递失效，但保留可检查记录，不删除。

到期时刻落在宿主休眠期间的投递记为漏发，并保留其原到期时刻。漏发不在唤醒后集中补跑；用户可显式再次发起该次激活。记录区分漏发、从未排期与已投递三种情况。

## 会话命名与归档

执行或分叉可以携带显示名。名字是用户赋予的标签而非执行身份：改名不改变执行 ID、不产生新执行、不使任何记录引用失效。未命名会话按起始时间与首个任务摘要显示。

归档把会话移出默认列表，同时保留其全部记录、保持可被搜索命中并可被显式恢复。归档不是删除，不是记录压缩，也不是停止请求；归档一个仍在运行的会话不改变其状态。归档与取消归档是可撤销的本地操作，不写宿主记录。

### 会话列表

会话列表是读者可见的一页会话，不是宿主状况的报告。筛选条件封闭：

```typescript
interface SessionSelection {
  hostIds: string[];
  startedAfter?: string;
  startedBefore?: string;
  roles?: ("main" | "child" | "fork")[];
  direction?: "retain_task" | "release_task";
}
```

每一行携带 `executionId`、`startedAt`、`firstTaskSummary`、`role`、`parentId` 与 `direction`，读者据此排序、把分叉与对话挂到来源执行之下、区分卸载任务的分叉与保留任务的，无需第二次请求。`startedAt` 是该执行的接受时刻，按 [storage §数据库关系](storage.zh.md#数据库关系) 所记，重试的请求因此复现同一个值；接受早于该时间戳打点的行不带开始时间，读作未知，而不是被后来写它的那一刻顶替。归档归属是设备状态，不在此列表内；客户端自行移除它已知的已归档行。行按 `startedAt` 倒序，以执行身份破平，游标按同一顺序续页，不重复也不跳行。宿主无法满足的筛选返回明确错误，而不是空页。

### 记录上的分叉方向

分叉创建时的方向记在它的执行行上，而不仅留在创建它的请求里：`retain_task` 与 `release_task` 产出的执行读回来就是不同的。没有记录方向的行早于该记录方式，读作未知；它既不是对话，也不是保留任务的分叉。应用依据这个已记录的方向与初始检查点来源判定什么算对话，因此该区分在重启后仍在，也不需要 Chat 角色。

## 检查点

投递任务初始输入前，宿主记录 `initial` 检查点，使用不可变 `initialContextRef` 保存已解析的用户／背景／资源引用。该位置没有进行中调用，也可以没有原生会话位置；宿主不为空会话伪造原生叶节点。它用于根部分叉，不是可恢复工具帧，普通 resume 以 `initial_not_resumable` 拒绝。任务切换按下文规则产生 `continuation` 检查点。两者均由应用管理，对模型无感知。

Checkpoint Hook 监听显式任务转换信号及递归进入／返回事件，不从自由文本猜测任务切换，也不向模型暴露检查点工具。信号启动捕获；发布等待一致的原生条目边界与应用状态。

```typescript
interface CheckpointState {
  kind: "initial" | "continuation";
  initialContextRef?: string;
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

引用均可解析、每个实体化会话拥有有效锚点、待处理外部效果有已对账处置后，检查点才可接续。Pi 不能恢复进行中的工具帧。宿主从安全锚点重启，将上下文清单与持久子结果作为普通输入提供，不伪造 tool-use／result 配对。待完成 provider 请求按逻辑重启，不接续部分 token 流。

接续在影响活跃代际前预检权限、修订、检查点引用与待处理效果处置，再停止该代际，按下文会话分支构造创建新代际。源代际与后续历史保留。作用域按现有授权重新校验；历史配置不能恢复已撤销权限。当前共享 Memory 仍是权威，自历史引用以来的变化通过 [memory](memory.zh.md) 提供。

### 会话分支构造

宿主解析保留的原生快照，通过其 SessionManager 的 `createBranchedSession(resumeEntryId)` 创建新身份的原生会话文件。该操作不移动源活跃会话的叶节点，也不释放源会话。宿主以独立 SessionManager 打开结果文件，按解析后的作用域／模型配置／资源创建 AgentSession，并在激活前安装观察。被引用原生父文件保持可解析。构造失败不发布活跃代际。

安全叶节点早于观测 hook 时，宿主将截止 `observedEntryId` 的任务上下文、选定结果与待处理调用描述作为普通输入提供。不重放过去外部命令、不注入孤立工具结果，也不向 Agent 描述检查点管理。中断子结果在新稳定输入边界到达，不经过随旧宿主消失的回调。未完成子调用从自身安全位置重建；没有安全位置时明确保持未解决。

## 分叉

分叉在不停止或改变源执行的前提下创建独立身份。接续检查点使用上文会话分支构造，初始检查点则从已验证上下文清单建立全新 Pi 会话，不向 `createBranchedSession` 传入伪造的空叶节点。每个分叉有自己的会话、控制修订与状态，记录来源链接，不设置父结果槽；源执行接续不能重定向分叉。精简启动遵循 [rlm-runtime](rlm-runtime.zh.md)。

`direction` 默认 `retain_task`；显式 `release_task` 只允许用于初始检查点。卸载任务保留获准背景、来源与共享 Memory，不将源任务作为活跃指令，不继承源目标自动推进或待投递编排。权限取当前与来源授权交集，仍受正常递归／资源限制，不复制待返回结果槽或外部效果。App 可将该分叉呈现为对话，不创建 Chat 执行身份、持久类型或平行运行时。

卸载任务的分叉在回答用户一轮后进入 `waiting`，等待下次显式 wake，不完成或继续源目标。停止／接续仍遵循普通显式生命周期。从对话开始任务是带获准背景引用的独立 start，不静默转换或合并。CLI 可以传入 `--direction retain_task|release_task`；`--checkpoint initial` 在提交动作前解析来源执行已记录的初始检查点。

检查点缺失、引用不可解析、控制修订冲突与必要能力不可用时，返回明确错误，不部分激活新代际。
