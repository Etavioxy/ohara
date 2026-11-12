# 持久存储

> - **本文档范围**——定义本地布局、持久标识、数据库所有权、归档与备份；Memory 发布归 [memory](memory.zh.md)。
> - **原生载荷**——Pi 拥有会话格式，应用元数据指向其中位置。
> - **可恢复引用**——移动内容改变定位，不改变标识或访问策略。

术语遵循 [concepts.zh.md §Storage](../concepts.zh.md)。Node.js 所有者通过 better-sqlite3 使用 SQLite，通过 node:fs 保存不可变内容，通过 Git 管理 Memory 版本，通过 node:zlib 与 tar 归档。运行数据是私有用户数据，不是源码仓库内容。

## 布局与所有权

根目录为 `$XDG_DATA_HOME/ohara`，缺省为 `~/.local/share/ohara`。配置的绝对根路径覆盖该默认。目录仅所有者可访问，文件仅所有者可读写；根目录不作为原始文件系统资源暴露给 Agent 工具或不可信计算。

```text
data/
├─ state.sqlite       持久应用状态
├─ sessions/          Pi 原生会话文件
├─ objects/           不可变应用载荷
├─ memory/            私有 Git 仓库
├─ archives/          可恢复非活跃载荷
├─ backups/           一致性导出包
└─ runtime/           锁与进程记录
```

一个所有者进程以写方式打开数据库，并持有活跃 Pi 会话。数据库／会话访问前取得 proper-lockfile lease，阻止第二所有者；CLI 连接已有所有者。所有者串行处理应用修改。SQLite 使用 WAL、外键与 `synchronous=FULL`；事务不含网络调用或 await。该持久性设置保护已接受的本地提交，不保护外部服务效果。

## 标识与内容

应用标识使用 UUID，时间戳使用 UTC RFC 3339 时间点。内容对象是 UTF-8 JSON、Markdown 或不透明字节，按 SHA-256 寻址。先写新的私有临时文件、flush、原子 rename 并 flush 目录，再在 SQLite 发布引用。回收无引用对象前检查活跃修改意图与备份清单。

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

各归属契约中的不透明 `*Ref` 字符串将该对象编码为经验证的 `ohara://kind/id?revision=...` URI。原生条目修订由会话标识与条目标识组成；Memory 修订是 Git commit。数据库定位映射引用到所有者私有路径或归档成员。公开客户端不能提供任意文件系统路径。可变的最新内容选择在使用前解析为具体引用。

## 数据库关系

以下是逻辑表契约；JSON 列在写入前按归属文档校验。SQLite 列以 TEXT 保存标识／JSON／时间点，INTEGER 保存计数，BLOB 保存哈希。外键覆盖持久对象关系，包括已删除但仍被引用的记录。

```text
executions
  id PK, root_run_id FK, role, parent_id FK?, active_generation,
  state, revision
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
memory_publication
  singleton PK, commit_id, mutation_request_id FK
memory_mutations
  request_id PK FK, base_commit, candidate_commit?, edits_ref, state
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
adoptions
  id PK, execution_id FK, decision_ref, probe_id, probe_revision,
  findings_json, output_ref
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

执行 `role` 为 `main`、`child` 或 `fork`；仅 `main` 表示 Agent Run。非主执行行保留根执行与来源关系。JSON 状态引用包含 [run-lifecycle](run-lifecycle.zh.md) 的接续专属字段。Toolset 目录、Alias 绑定与提示模板作为本存储的带修订配置载荷保存，不建立独立权威注册库。载荷契约遵循 [tool-execution](tool-execution.zh.md)。领域状态值来自归属文档，不在存储层另设状态机。可变领域行是查询投影；每个已发布修订另有供事件引用的不可变 `records` 载荷。即使当前 `policies` 行推进，历史策略修订仍可在其中寻址。

策略包含 principal 标识与获准资源动作（`read`、`write`、`invoke`、`control`、`present`）。每份受管文档归属其 Memory 或 Probe 集合资源，集合与成员均绑定策略。实际访问权为资源授权与执行作用域的交集。所有者认证的用户访问与 Agent 身份区分。派生策略保留继承策略引用，要求全部授权通过；求值解析其当前修订，使撤权传播到派生内容。循环继承被拒绝。策略变化递增策略修订并使访问缓存失效。

## 事件与原生历史

Trajectory 是 `events` 与 `native_entries` 的投影，不是第三处存储。原生消息与工具结果留在 Pi 会话文件中；`native_entries` 索引其标识与父子关系；`events` 记录控制变化、调用关系、投递结果与任务迁移。Trajectory 读取按会话与条目标识连接两者，因此没有消息体被复制进数据库。

应用事件保存控制变化、调用关系、投递结果与原生条目引用，不复制完整消息历史。所有者事件以操作标识、事件种类与领域修订共同作为 `source_key`；原生条目事件使用会话／条目标识。唯一键使对账幂等。

流式 token 增量为临时数据；完整消息与工具结果通过原生历史解析。发布检查点原生前缀描述前，所有者 flush 引用会话文件并验证完整条目前缀哈希；不完整 JSONL 尾部不能成为检查点位置。重启扫描未索引原生条目，对账请求／结果位置，在接受接续前发布缺失元数据。外部效果与原生结果之间崩溃时保留未解决动作，不推断成功。

数据库事件序列是回放位置，不是获准事件数量。客户端游标是 AES-256-GCM 加密／认证令牌，绑定 principal、根执行、授权修订与序列。所有者在私有运行目录持久保存游标密钥，每个令牌使用新的密码学 nonce，认证失败时不解析内容。不使用仅 base64 编码并签名的序列，因为它会暴露隐藏事件位置。不暴露原始序列值或不可访问事件总数。授权修订改变时要求新的获准快照。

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

## History Archive

仅非活跃载荷可转入 gzip 压缩 tar 包。活跃会话文件与用于写入的 Memory 仓库不原地归档。清单记录每个引用、内容哈希、原定位与策略引用。所有者先写入并校验完整归档包，以事务发布定位变化，再删除冗余活跃载荷副本。

恢复在实体化前检查授权，校验清单与成员哈希，只将声明的普通文件成员解压到私有暂存目录。绝对路径、路径穿越与链接被拒绝。成功解压后发布定位。中断移动按清单恢复；发布完成前至少保留一个已验证副本。未授权调用方无法区分访问拒绝与记录不可用。

## Storage Extension 与备份

备份是只读导出包，不是第二活跃写入者。所有者短暂停止新修改，等待 Pi 在原生条目边界稳定结束；不能取得一致切面时明确导出失败，不发布部分备份。通过 backup API 快照 SQLite，并复制不可变对象、原生会话与可达 Memory commits，再恢复本地工作。清单绑定数据库切面、文件、哈希与策略元数据。

本地目录导出采用原子发布。远端导出通过 rclone 调用用户配置的 crypt remote；凭据配置仅所有者可读。远端失败只标记该导出失败，不阻塞执行或删除本地包。恢复先校验全部哈希并写入新私有根目录，拒绝活跃目标，要求用户显式激活；不合并历史，也不自动激活恢复工作。运行锁、浏览器会话与 provider 凭据不作为活跃授权恢复；重新配置凭据，并在新所有者下重置客户端游标。
