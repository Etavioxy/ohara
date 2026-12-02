# 持久存储

> - **本文档范围**——定义本地布局、持久标识、数据库所有权、归档与备份；Memory 发布归 [memory](memory.zh.md)。
> - **原生载荷**——Pi 拥有会话格式，应用元数据指向其中位置。
> - **可恢复引用**——移动内容改变定位，不改变标识或访问策略。

术语遵循 [concepts.zh.md §Storage](../concepts.zh.md)。运行数据是私有用户数据，不是源码仓库内容。

## 布局与所有权

根目录为 `$XDG_DATA_HOME/ohara`，缺省为 `~/.local/share/ohara`。配置的绝对根路径覆盖该默认。目录仅宿主可访问，文件仅宿主可读写；根目录不作为原始文件系统资源暴露给 Agent 工具或不可信计算。

```text
data/
├─ state.sqlite       持久应用状态
├─ sessions/          Pi 原生会话文件
├─ objects/           不可变应用载荷
├─ memory/            私有 Git 仓库
├─ archives/          可恢复非活跃载荷
├─ backups/           一致性导出包
├─ secrets/           供应商凭据，每个引用一个文件
├─ toolset/           受管 CLI 目录，按分类路径归档
└─ runtime/           端点发布、宿主专属凭据与租约记录
```

`toolset/` 保存[工具集](tool-execution.zh.md#已有工具与-cli-发现)的受管 CLI 目录，按斜线分隔的分类路径归档为子目录。它由用户或管理动作填充，宿主既不代为创建也不设定它的权限位：该目录的权限属于用户，宿主只读取。目录不存在或为空时读作什么，归[工具执行 §已有工具与 CLI 发现](tool-execution.zh.md#已有工具与-cli-发现)。其内容与 `secrets/` 出于同一理由排除在备份包之外——备份包用于跨机器迁移，而可执行文件的归档方式只描述写下它的那一台机器。

一个宿主进程以写方式打开数据库，并持有活跃 Pi 会话。数据库／会话访问前取得 proper-lockfile lease，阻止第二宿主；CLI 连接已有宿主。宿主串行处理应用修改。SQLite 使用 WAL、外键与 `synchronous=FULL`；事务不含网络调用或 await。该持久性设置保护已接受的本地提交，不保护外部服务效果。

`secrets/` 保存由[引导安装](onboarding.zh.md)写入的供应商凭据，每个凭据引用一个文件，权限 `0600`。凭据绝不存入数据库、会话文件、对象载荷或配置文件；那些只持有引用。该目录默认排除在备份包之外，因为备份包意在可迁移，而凭据不是。派生名对应的环境变量作为自动化覆盖被读取，两者都存在时已存储的文件优先。

## 运行目录

`runtime/` 是宿主向本机其他进程发布自身状态的唯一位置，权限 `0700`。它不是持久状态：内容随宿主进程存在而变化，宿主重启后重新发布。账号上的其他用户读不到该目录。

```text
runtime/
├─ endpoint.json      端点记录，0600；被强杀时可能残留
├─ credential         宿主专属本地凭据，0600；随宿主进程重生成
├─ host-id            此数据根的稳定宿主身份，写入后不再改写
├─ cursor.key         观察游标的签名密钥，32 字节
├─ search-cursor.key  聚合搜索游标的签名密钥，与上一项分开
└─ host.lock/         租约目录
```

`endpoint.json` 是宿主完成绑定后写入的记录：

```typescript
interface PublishedEndpoint {
  pid: number;          // 写出该记录的宿主进程
  instanceId: string;   // 每次 listen 新生成；宿主重启即变化
  origin: string;       // 实际绑定的 `http://127.0.0.1:<port>`
  port: number;         // 与 origin 一致的实际端口
}
```

记录会在宿主正常退出时消失，但**被强杀的宿主留下它**：文件没有 `pid` 之外的方法说明自己是否仍然成立，因此读取方必须核对记录的 `pid` 是否仍在运行。`pid` 指定的进程已经不在时，该记录视为不存在，而不是可复用宿主——把残留记录当活宿主会让这个数据根再也起不来第二个宿主。这是发现方每次都要做的判定，不是启动方的一次性清理。

记录不含稳定 `hostId`。稳定身份另有 `host-id` 文件：首次运行时生成 UUID 并写入，此后只读不写。把两个身份放在一处会诱使读取者以为发布过期即身份变化——`endpoint.json` 失效说明宿主不在了，`host-id` 仍在说明它还是那个宿主。`/api/host` 的 `hostId` 取自这个文件，见 [host-connection-protocol §协商](host-connection-protocol.zh.md#协商)。发布文件因此只回答「本机此刻有没有宿主、它在哪里」，不回答「它是哪个宿主」；身份要经认证握手取得，未认证的发布文件不足以断定它。

`credential` 保存宿主专属本地凭据，32 字节随机值的 base64url 编码，权限 `0600`。它供不经浏览器的本机客户端直接认证，与 [host-connection-protocol §配对与会话生命周期](host-connection-protocol.zh.md#配对与会话生命周期) 所述浏览器会话是两条路径。该文件随宿主进程重新生成：读取旧副本得到的值不再有效，客户端应在每次连接前重新读取，不缓存跨宿主生命周期的值。发现方同时读端点记录与该文件，缺任一项即视为无宿主。

`cursor.key` 与 `search-cursor.key` 分别是观察游标与聚合搜索游标的签名密钥，首次使用时生成并保留，重启后的宿主读回同一条；两者分开，因为它们的签名对象不同。游标因此跨宿主重启仍然兑现，与 `instanceId` 变化互不影响——`instanceId` 说明进程换过，密钥说明签发的游标仍属于这个数据根。密钥长度不符时报错，不静默改用新密钥。

`host.lock/` 是租约目标。宿主在打开数据库与持有会话之前取得排他租约，存活期间阻止第二个宿主占用同一数据根；租约过期阈值为 30 秒，持锁进程每 10 秒续期，取不到即失败而不是等待。

## 标识与内容

应用标识使用 UUID，时间戳使用 UTC RFC 3339 时间点。内容对象是 UTF-8 JSON、Markdown 或不透明字节，按 SHA-256 寻址。先写新的私有临时文件、flush、原子 rename 并 flush 目录，再在 SQLite 发布引用。回收无引用对象前检查进行中的写入与备份清单。

```typescript
type RecordKind = "session_entry" | "probe" | "report" | "material"
  | "checkpoint" | "memory_revision" | "presentation" | "execution"
  | "invocation" | "goal" | "configuration" | "scope" | "policy"
  | "usage" | "assessment" | "command_result" | "message"
  | "orchestration" | "context";
type ResourceAction = "read" | "write" | "invoke" | "control" | "present";
interface RecordReference {
  kind: RecordKind;
  id: string;
  revision: string;
}
```

各归属契约中的不透明 `*Ref` 字符串将该对象编码为经验证的 `ohara://kind/id?revision=...` URI。原生条目修订由会话标识与条目标识组成；Memory 修订是 Git commit。数据库定位映射引用到宿主私有路径或归档成员。公开客户端不能提供任意文件系统路径。可变的最新内容选择在使用前解析为具体引用。

## 数据库关系

以下是逻辑表契约；JSON 列在写入前按归属文档校验。SQLite 列以 TEXT 保存标识／JSON／时间点，INTEGER 保存计数，BLOB 保存哈希。外键覆盖持久对象关系，包括已删除但仍被引用的记录。

```text
executions
  id PK, root_run_id FK, role, parent_id FK?, active_generation,
  state, revision, started_at?, first_task_summary?, direction?
execution_generations
  execution_id FK, generation, session_id UNIQUE, scope_ref,
  configuration_ref, read_policies_json, state,
  PRIMARY KEY(execution_id, generation)
requests
  id PK, actor_id, payload_ref, payload_hash, execution_id FK?, expected_revision,
  state, result_ref?, native_input_entry_id?
records
  id, revision, kind, content_locator, sha256, policy_ref,
  producer_id FK?, recorded_at, PRIMARY KEY(id, revision)
native_entries
  session_id, entry_id, parent_entry_id?, session_locator,
  PRIMARY KEY(session_id, entry_id)
events
  seq INTEGER PK, root_run_id FK, execution_id FK, generation,
  kind, payload_ref?, native_session_id?, native_entry_id?,
  source_key UNIQUE, policy_ref, recorded_at
checkpoints
  id PK, execution_id FK, generation, state_ref FK, event_seq FK
invocations
  id PK, request_id UNIQUE FK, caller_id FK, child_id UNIQUE FK?,
  depth, state, result_ref?, parent_tool_call_id
orchestration
  id PK, execution_id FK, generation, condition_json, prompt_ref,
  state, request_id UNIQUE FK?
goals
  execution_id PK FK, assessment_ref?, rounds_consumed, round_ceiling
memory_links
  source_id, target_id, source_commit,
  PRIMARY KEY(source_id, target_id, source_commit)
subscriptions
  id PK, execution_id FK, documents_json, delivered_commit, enabled
inbox
  id PK, recipient_id FK, sender_id FK?, kind, payload_ref,
  source_refs_json, state, native_input_entry_id?
probe_revisions
  probe_id, revision, record_id, brief, inquiry, applicability_json,
  sources_json, PRIMARY KEY(probe_id, revision)
probe_tags
  probe_id, revision, tag_normalized,
  PRIMARY KEY(probe_id, revision, tag_normalized),
  FOREIGN KEY(probe_id, revision) REFERENCES probe_revisions
audit_entries
  entry_id PK, subject_kind, subject_id, revision, actor_id, recorded_at,
  change_json, INDEX(subject_kind, subject_id, revision)
diagnostic_entries
  entry_id PK, recorded_at, source, level, code, message, context_json, trace_id,
  INDEX(recorded_at), INDEX(trace_id)
diagnostic_traces
  trace_id PK, started_at, ended_at, operation, outcome, entry_ids_json
probe_reads
  id PK, actor_id, probe_id, probe_revision, request_id, recorded_at,
  UNIQUE(actor_id, request_id, probe_id, probe_revision)
adoptions
  id PK, execution_id FK, decision_ref, probe_id, probe_revision,
  findings_json, output_ref, recorded_at
presentations
  id PK, execution_id FK, revision, capability_id, payload_ref,
  source_refs_json, state
configuration
  id, revision, kind, payload_ref, PRIMARY KEY(id, revision)
resources
  id PK, kind, parent_id FK?, policy_ref
policies
  id PK, revision, grants_json, inherited_refs_json
archives
  id PK, manifest_ref, bundle_locator, sha256, state
```

执行 `role` 为 `main`、`child` 或 `fork`；仅 `main` 表示 Agent Run。非主执行行保留根执行与来源关系。`started_at` 是该执行被接受的时间，`first_task_summary` 是随任务提供的开场任务文本，`direction` 是创建该执行时的分叉方向——`retain_task` 或 `release_task`，其余执行与早于该列的行都不带。前两项是未命名会话的显示依据，因此它们是存储事实而非视图状态——[run-lifecycle §会话命名与归档](run-lifecycle.zh.md#会话命名与归档) 依赖它们做显示、排序与日期匹配，而这三者都无法从身份推出。JSON 状态引用包含 [run-lifecycle](run-lifecycle.zh.md) 的接续专属字段。Toolset 目录、Alias 绑定与提示模板作为本存储的带修订配置载荷保存，不建立独立权威注册库。载荷契约遵循 [tool-execution](tool-execution.zh.md)。领域状态值来自归属文档，不在存储层另设状态机。可变领域行是查询投影；每个已发布修订另有供事件引用的不可变 `records` 载荷。即使当前 `policies` 行推进，历史策略修订仍可在其中寻址。

`policies` 表是存储记录，不是领域概念：它保存 [tool-execution §能力约束](tool-execution.zh.md#能力约束) 为执行作用域求值的授权，以及 [concepts.zh.md §Identity Gate](../concepts.zh.md) 施加于受限 Memory 的授权。策略包含 principal 标识与获准资源动作（`read`、`write`、`invoke`、`control`、`present`）。每份受管文档归属其 Memory 或 Probe 集合资源，集合与成员均绑定策略。实际访问权为资源授权与执行作用域的交集。宿主认证的用户访问与 Agent 身份区分。对未授权调用方，拒绝与不可得不可区分。派生策略保留继承策略引用，要求全部授权通过；求值解析其当前修订，使撤权传播到派生内容。循环继承被拒绝。策略变化递增策略修订并使访问缓存失效。

Probe 标签与记录修订原子发布，规范键遵循 [probe-retrieval](probe-retrieval.zh.md)。标签关系是结构化投影，不将字段插入 `probe_fts` MATCH。获准读取记录去重的读取身份，发布时间来自源记录，采用时间来自采用记录。[probe-workspace](views/probe-workspace.zh.md) 拥有日期分桶与指标选择。本地视图／布局日志归 [app-workspace](app-workspace.zh.md)，不写入远程宿主轨迹。

## 审计日志

审计日志是「谁在何时改动了什么」的只追加记录。它是存储模块，不是它所描述之物的属性：标签集回答哪些标记适用，日志回答谁编辑了那个修订。检查历史的读者读日志；筛选的读者读标签集，从不查日志。

```typescript
interface AuditEntry {
  entryId: string;
  subjectKind: "probe_tag" | "memory_document" | "policy" | "configuration";
  subjectId: string;
  revision: string;
  actorId: string;
  at: string;
  change: Record<string, unknown>;
}
```

条目只追加。纠正是一条新条目，绝不编辑更早的条目，因此日志不能被改写以掩盖改动。`change` 是领域自己的差异形状，不透明保存，由拥有它的 subject kind 校验。

日志与它所记录的改动在同一事务中写入。改动提交而条目缺失，或条目存在而改动缺失，都是缺陷而非可恢复状态。

读取日志要求对它所描述的主体具备授权，在读取时求值。主体对读者不可读的条目从结果中缺席而非被遮蔽，因为被遮蔽的条目仍然泄露「发生过改动」。

日志不是轨迹。轨迹记录执行做了什么；审计日志记录用户或宿主改动了什么。两者互不替代，也互不写入对方的存储。

## 诊断记录

诊断记录捕获应用与宿主做过什么，以便事后观测缺陷。它有两个来源、两种形态与一个关联身份。

```typescript
interface DiagnosticEntry {
  entryId: string;
  at: string;
  source: "app" | "host";
  level: "debug" | "info" | "warn" | "error";
  code: string;
  message: string;
  context: Record<string, string | number | boolean>;
  traceId?: string;
}

interface DiagnosticTrace {
  traceId: string;
  startedAt: string;
  endedAt?: string;
  operation: string;
  outcome: "completed" | "failed" | "abandoned";
  entryIds: string[];
}
```

`source: "app"` 覆盖面向用户的行为：导航、视图操作、控制提交及其结果。`source: "host"` 覆盖 O'Hara 自身的运行时：错误、读取失败、写入被拒与意外状态。`code` 是读者可搜索的稳定标识；`message` 面向人，可以变化。

条目是一次发生。追踪是一次操作在两个来源中产生的条目的关联，因此一次失败的控制提交与它引起的宿主错误被一起阅读，而不是两条无关的行。追踪不是第二个存储：它是其条目共享的身份，加上该操作的开始、结束与结果。

永不结束的追踪记为 `abandoned` 而非 `completed`。进程在操作中途死亡会留下没有结束的条目，把它报告为成功会掩盖这些记录本应暴露的失败。

记录为观测而写，不为重放。读取条目绝不重新执行它所描述的动作，也没有任何代码路径把存储当作队列。

条目不携带消息正文、记录内容或凭据。`context` 保存标识与计数，不保存载荷；会携带内容的字段是调用点的缺陷，而不是由存储来遮蔽。

存储有界。超过配置保留期的记录被丢弃，上限属部署配置，此处不写固定数值。存储满时丢弃最旧记录而不是拒绝新记录，因为在高负载下停止记录的诊断设施，恰好在最需要它的时候失效。

诊断记录不是轨迹，也不是审计日志。轨迹记录执行做了什么；审计日志记录谁改动了持久记录；诊断记录捕获软件在服务请求时做了什么。调试失败的读者读诊断记录；询问谁编辑了标签的读者读审计日志。

读取诊断记录要求宿主用户授权。它们不暴露给执行、Agent 工具或远程查看者，因为它们描述宿主的内部行为，而不是读者自己的内容。

## 事件与原生历史

Trajectory 以 `events` 与 `native_entries` 存储。原生消息与工具结果留在 Pi 会话文件中；`native_entries` 索引其标识与父子关系；`events` 记录控制变化、调用关系、投递结果与任务迁移。Trajectory 读取按会话与条目标识连接两者，因此没有消息体被复制进数据库。

应用事件保存控制变化、调用关系、投递结果与原生条目引用，不复制完整消息历史。宿主事件以操作标识、事件种类与领域修订共同作为 `source_key`；原生条目事件使用会话／条目标识。唯一键使对账幂等。

流式 token 增量为临时数据；完整消息与工具结果通过原生历史解析。发布检查点原生前缀描述前，宿主 flush 引用会话文件并验证完整条目前缀哈希；不完整 JSONL 尾部不能成为检查点位置。重启扫描未索引原生条目，对账请求／结果位置，在接受接续前发布缺失元数据。外部效果与原生结果之间崩溃时保留未解决动作，不推断成功。

数据库事件序列是回放位置，不是获准事件数量。客户端游标是 AES-256-GCM 加密／认证令牌，绑定 principal、根执行、授权修订与序列。宿主在私有运行目录持久保存游标密钥，每个令牌使用新的密码学 nonce，认证失败时不解析内容。不使用仅 base64 编码并签名的序列，因为它会暴露隐藏事件位置。不暴露原始序列值或不可访问事件总数。授权修订改变时要求新的获准快照。

## 词法索引

Probe 报告通过 SQLite FTS5 的 trigram tokenizer 建索引，同时保存规范化文本用于精确子串回退。短于三个 Unicode code point 的词，通过 `instr` 在获准规范化报告中匹配，不按字节长度作判断。该行为遵循 [FTS5 trigram semantics](https://sqlite.org/fts5.html#the_trigram_tokenizer)，覆盖短中文查询。检索 Adapter 将每个规范化词编码为 FTS 引号字面量，对内嵌引号作双写转义，按请求的 AND／OR 策略组合，再将表达式绑定为参数。原始用户文本不作为 FTS 文法接受。候选行在排序前按字面匹配契约核对。[probe-retrieval](probe-retrieval.zh.md) 拥有匹配与排序行为。

```sql
CREATE VIRTUAL TABLE probe_fts USING fts5(
  probe_id UNINDEXED, revision UNINDEXED, normalized_report,
  tokenize='trigram case_sensitive 1'
);
```

`probe_fts` 保存派生规范化文本；原偏移映射是按 Probe 修订寻址的派生对象。区分大小写索引避免应用规范化后 tokenizer 再次改变大小写。授权连接在候选投影前使用 Probe 标识／修订；短词回退查询同一规范化列，不使用 MATCH。

FTS 行、入链加速与 UI 缓存可重建。执行、检查点、发布记录、接收箱交付位置与采用记录是权威元数据，必须备份。索引重建读取已发布来源修订，保留记录标识。

聚合搜索按 [global-search](views/global-search.zh.md) 使用独立跨对象 trigram 与 bigram 投影。来源引用、规范文本与原始偏移映射均可重建，不成为第二发布存储。短词加速不改变既有 RAG 匹配／排序契约。

## History Archive

仅非活跃载荷可转入 gzip 压缩 tar 包。活跃会话文件与用于写入的 Memory 仓库不原地归档。清单记录每个引用、内容哈希、原定位与策略引用。宿主先写入并校验完整归档包，以事务发布定位变化，再删除冗余活跃载荷副本。

恢复在实体化前检查授权，校验清单与成员哈希，只将声明的普通文件成员解压到私有暂存目录。绝对路径、路径穿越与链接被拒绝。成功解压后发布定位。中断移动按清单恢复；发布完成前至少保留一个已验证副本。

## Storage Extension 与备份

备份是只读导出包，不是第二活跃写入者。宿主短暂停止新修改，等待 Pi 在原生条目边界稳定结束；不能取得一致切面时明确导出失败，不发布部分备份。通过 backup API 快照 SQLite，并复制不可变对象、原生会话与可达 Memory commits，再恢复本地工作。清单绑定数据库切面、文件、哈希与策略元数据。

本地目录导出采用原子发布。远端导出通过 rclone 调用用户配置的 crypt remote；凭据配置仅宿主可读。远端失败只标记该导出失败，不阻塞执行或删除本地包。恢复先校验全部哈希并写入新私有根目录，拒绝活跃目标，要求用户显式激活；不合并历史，也不自动激活恢复工作。运行锁、浏览器会话与 provider 凭据不作为活跃授权恢复；重新配置凭据，并在新宿主下重置客户端游标。工具集目录同样不恢复。备份包的清单把它们作为 `excluded` 发布，因此恢复不会带回什么，随包一并说明，而不是事后才发现。四个名字里两个是目录、两个是种类：`runtime` 与 `toolset` 是 `data/` 下的目录项，`browser_sessions` 与 `provider_credentials` 则是恢复时不得当作活跃授权的东西，这份清单用它们指浏览器会话与已存凭据，后者正是 `secrets/` 存放的内容。
