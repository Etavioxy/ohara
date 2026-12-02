# Storage

> - **Document scope** — Defines local layout, durable identities, database ownership, archival and backup; Memory publication belongs to [memory](memory.md).
> - **Native payloads** — Pi owns its session format; application metadata points into it.
> - **Recoverable references** — Moving content changes its locator, not its identity or access policy.

Terminology follows [concepts.md §Storage](../concepts.md). Runtime data is private user data, not source-repository content.

## Layout and ownership

The root is `$XDG_DATA_HOME/ohara`, falling back to `~/.local/share/ohara`. A configured absolute root overrides this default. Directories are host-only and files host-readable/writable; the root is not exposed as a raw filesystem resource to Agent tools or untrusted computation.

```text
data/
├─ state.sqlite       Durable application state
├─ sessions/          Native Pi session files
├─ objects/           Immutable application payloads
├─ memory/            Private Git repository
├─ archives/          Recoverable inactive payloads
├─ backups/           Consistent export bundles
├─ secrets/           Provider credentials, one file per reference
├─ toolset/           Managed CLI catalog, filed by classification path
└─ runtime/           Endpoint publication, host-only credential and lease records
```

`toolset/` holds the [Toolset](tool-execution.md#existing-tools-and-cli-discovery) catalog of managed CLIs, filed by slash-separated classification path as nested directories. Users or administrative actions populate it, and the host does not create it or set its mode: the directory's permissions are the user's, and the host only reads them. What a missing or empty root reads as belongs to [tool-execution §Existing tools and CLI discovery](tool-execution.md#existing-tools-and-cli-discovery). Its contents are excluded from the backup bundle for the same reason as `secrets/` — a bundle migrates between machines, and an executable filing describes only the machine it was written on.

One host process opens the database for writing and owns live Pi sessions. A proper-lockfile lease acquired before database/session access prevents a second host; CLI invocations connect to that host. The host serializes application mutations. SQLite uses WAL, foreign keys and `synchronous=FULL`; transactions contain no network calls or awaits. The chosen durability setting protects accepted local commits, not external service effects.

`secrets/` holds provider credentials written by [onboarding](onboarding.md), one file per credential reference with mode `0600`. A credential is never stored in the database, in a session file, in an object payload or in the configuration file; those hold the reference. The directory is excluded from backup bundles by default, because a bundle is meant to be movable and a credential is not. An environment variable of the derived name is read as an override for automation, and the stored file wins when both exist.

## Runtime directory

`runtime/` is the only place a host publishes its own state to other processes on the machine, with mode `0700`. It is not durable state: its contents follow the host process and are republished after a restart. Another account on the machine cannot read the directory.

```text
runtime/
├─ endpoint.json      Endpoint record, mode 0600; may outlive a killed host
├─ credential         Host-only local credential, mode 0600; regenerated with the host process
├─ host-id            Stable host identity for this data root, written once
├─ cursor.key         Signing key for observation cursors, 32 bytes
├─ search-cursor.key  Signing key for search cursors, kept separate from the above
└─ host.lock/         Lease target
```

`endpoint.json` is written once the host has bound:

```typescript
interface PublishedEndpoint {
  pid: number;          // The host process that wrote this record
  instanceId: string;   // Fresh per listen; changes whenever the host restarts
  origin: string;       // The actually bound `http://127.0.0.1:<port>`
  port: number;         // The actual port, matching origin
}
```

The record disappears when the host exits cleanly, but **a killed host leaves it behind**: nothing in the file beyond `pid` says whether it still holds. A reader must therefore check that the recorded `pid` is still running. When the process named by `pid` is gone the record counts as absent rather than as a reusable host — treating a leftover record as a live host makes that data root unable to start a second one. This is a check every discoverer performs, not a one-time cleanup at startup.

The record carries no stable `hostId`. That identity lives in a separate `host-id` file: a UUID is generated and written on first run, and afterwards the file is read and never rewritten. Keeping the two identities in one file would tempt a reader into treating an expired publication as a changed identity — `endpoint.json` going stale means the host is gone, while `host-id` remaining means it is still the same host. The `hostId` of `/api/host` comes from that file, per [host-connection-protocol §Negotiation](host-connection-protocol.md#negotiation). The publication therefore answers only whether a host exists on this machine and where it is, not which host it is; identity comes from an authenticated handshake, and an unauthenticated publication is not enough to establish it.

`credential` holds the host-only local credential, the base64url encoding of 32 random bytes, mode `0600`. It authenticates a local client that is not a browser, which is a separate path from the browser session described in [host-connection-protocol §Pairing and session lifetime](host-connection-protocol.md#pairing-and-session-lifetime). The file is regenerated with the host process: a value read from an older copy is no longer valid, so a client reads it before each connection and caches no value across a host lifetime. A discoverer reads the endpoint record and this file together and treats a missing either one as no host.

`cursor.key` and `search-cursor.key` sign observation cursors and search cursors respectively, each generated on first use and kept, read back by a restarted host; they are separate because they sign different things. Cursors therefore remain redeemable across a restart, independently of the changing `instanceId` — the instance identifies a process, the key identifies that a cursor was issued for this data root. A key of the wrong length is an error, not a reason to silently mint a new one.

`host.lock/` is the lease target. The host acquires the exclusive lease before opening the database and holding sessions, and while it lives the lease keeps a second host off the same data root; the stale threshold is 30 seconds, the holder renews every 10 seconds, and failing to acquire fails rather than waits.

## Identities and content

Application IDs are UUIDs. Timestamps are UTC RFC 3339 instants. Content objects are UTF-8 JSON, Markdown or opaque bytes addressed by SHA-256. Write uses a new private temporary file, flush, atomic rename and directory flush before publishing its reference in SQLite. Unreferenced objects can be collected after checking in-flight writes and backup manifests.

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

Opaque `*Ref` strings in the owning contracts encode this object as a validated `ohara://kind/id?revision=...` URI. A native entry's revision is its session identity plus entry identity; a Memory revision is its Git commit. Database locators map references to host-private paths or archive members. Public clients never supply arbitrary filesystem paths. Mutable selection of latest content resolves to a concrete reference before use.

## Database relations

These are logical table contracts; JSON columns are validated against the owning document before insertion. SQLite columns use TEXT for IDs/JSON/instants, INTEGER for counters and BLOB for hashes. Foreign keys cover durable object relationships, including deleted-but-referenced records.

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

Execution `role` is `main`, `child` or `fork`; only `main` denotes Agent Run. Non-main rows retain their root run and source relation. `started_at` is when the execution was accepted, `first_task_summary` the opening task's text when one was supplied, and `direction` the Fork direction the execution was created with — `retain_task` or `release_task`, absent elsewhere and on rows that predate the column. The first two are what an unnamed session is displayed by, so they are storage facts rather than view state — [run-lifecycle §Session naming and archive](run-lifecycle.md#session-naming-and-archive) relies on them for display, for sort order and for date matching, and none of the three can be derived from the identity. JSON state references include the continuation-specific fields in [run-lifecycle](run-lifecycle.md). Toolset catalog, Alias bindings and prompting templates are revisioned configuration payloads under this store, not independent authoritative registries. Their payload contracts follow [tool-execution](tool-execution.md). Domain status values come from their owning documents, not a second storage state machine. Mutable domain rows are lookup projections; each published revision also has an immutable `records` payload used by event references. Historical policy revisions remain addressable there even when the current `policies` row advances.

The `policies` table is a storage record, not a domain concept: it holds the grants that [tool-execution §Capability enforcement](tool-execution.md#capability-enforcement) evaluates for execution scope and that [concepts.md §Identity Gate](../concepts.md) applies to restricted Memory. Policies contain principal IDs and allowed resource actions (`read`, `write`, `invoke`, `control`, `present`). Each managed document belongs to its Memory or Probe collection resource, and policies attach to both collection and member. Effective access intersects the resource grant with execution scope. User access authenticated by the host and Agent identities are distinct. Denial and unavailability are indistinguishable to unauthorized callers. Derived policies retain inherited policy references and require all of them to authorize access; evaluation resolves their current revisions, so revocation propagates to derived content. Cyclic inheritance is rejected. Policy changes increment the policy revision and invalidate cached access decisions.

Probe tags publish atomically with their record revision; normalized keys follow [probe-retrieval](probe-retrieval.md). Tag relations are structured projections, not fields inserted into `probe_fts` MATCH expressions. Authorized reads record deduplicated read identities; publication time comes from the source record and adoption time from its adoption record. [probe-workspace](views/probe-workspace.md) owns date bucketing and metric selection. Local view/layout journals belong to [app-workspace](app-workspace.md) and are not written into the remote host's Trajectory.

## Audit log

An audit log is an append-only record of who changed what and when. It is a storage module, not a property of the thing it describes: a tag set answers which labels apply, while the log answers who edited that revision. A reader inspecting history reads the log; a reader filtering reads the tag set and never consults the log.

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

Entries are append-only. A correction is a new entry, never an edit of an earlier one, so the log cannot be rewritten to hide a change. `change` is the domain's own diff shape, stored opaquely and validated by the subject kind that owns it.

The log is written in the same transaction as the change it records. A change that commits without its entry, or an entry without its change, is a defect rather than a recoverable state.

Reading the log requires authorization for the subject it describes, evaluated at read time. An entry whose subject the reader may not read is absent from the result rather than redacted, because a redacted entry still discloses that a change happened.

The log is not Trajectory. Trajectory records what an execution did; the audit log records what a user or host changed. Neither substitutes for the other, and neither is written into the other's store.

## Diagnostic records

Diagnostic records capture what the application and the host did, so a defect can be observed after the fact. They have two sources, two forms and one correlation identity.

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

`source: "app"` covers user-facing behavior: navigation, view operations, control submissions and their outcomes. `source: "host"` covers O'Hara's own runtime: errors, failed reads, rejected writes and unexpected states. `code` is a stable identifier a reader can search for; `message` is for a human and may change.

An entry is one occurrence. A trace is the correlation of the entries one operation produced across both sources, so a failed control submission and the host error it caused are read together rather than as two unrelated lines. A trace is not a second store: it is the identity its entries share, plus the operation's start, end and outcome.

A trace that never ends is `abandoned` rather than `completed`. A process that dies mid-operation leaves entries without an end, and reporting that as success would hide the failure the records exist to expose.

Records are written for observation, not replay. Reading an entry never re-executes the action it describes, and no code path treats the store as a queue.

Entries carry no message bodies, no record content and no credentials. `context` holds identifiers and counts, not payloads; a field that would carry content is a defect in the call site, not something the store redacts.

The store is bounded. Records older than the configured retention are discarded, and the bound is deployment configuration rather than a fixed number here. A full store drops its oldest records instead of refusing new ones, because a diagnostic facility that stops recording under load fails exactly when it is needed.

Diagnostic records are not Trajectory and not the audit log. Trajectory records what an execution did; the audit log records who changed a durable record; diagnostic records capture what the software did while serving a request. A reader debugging a failure reads diagnostic records; a reader asking who edited a tag reads the audit log.

Reading diagnostic records requires host-user authorization. They are not exposed to an execution, an Agent tool or a remote viewer, because they describe the host's internal behavior rather than the reader's own content.

## Events and native history

Trajectory is stored as `events` and `native_entries`. Native messages and tool results remain in Pi session files; `native_entries` indexes their identities and parent relations; `events` records control changes, call relations, delivery outcomes and task transitions. A Trajectory read joins both by session and entry identity, so no message body is copied into the database.

Application events store control changes, call relations, delivery outcomes and references to native entries. They do not duplicate complete message histories. Host-generated events use operation ID, event kind and domain revision together as `source_key`; native-entry events use session/entry IDs. Unique keys make reconciliation idempotent.

Streaming token deltas are transient; completed messages and tool results resolve through native history. Before publishing a checkpoint's native prefix descriptor, the host flushes the referenced session file and verifies the complete-entry prefix hash; an incomplete JSONL tail cannot become a checkpoint position. Restart scans native entries not yet indexed, reconciles request/result positions and publishes missing metadata before accepting resume. A crash between an external effect and its native result is preserved as an unresolved action, not inferred success.

Database event sequence is a replay position, not a count of authorized events. Client cursors are AES-256-GCM encrypted/authenticated tokens bound to principal, root run, authorization revision and sequence. The host persists its cursor key in its private runtime directory, uses a fresh cryptographic nonce for every token and rejects failed authentication before parsing. A merely base64-encoded signed sequence is not used because it would expose hidden-event positions. Raw sequence values and inaccessible-event totals are not exposed. A changed authorization revision requires a fresh authorized snapshot.

## Lexical index

Probe reports are indexed with SQLite FTS5 using the trigram tokenizer, paired with normalized text stored for exact substring fallback. Terms shorter than three Unicode code points use `instr` against authorized normalized reports; byte length is not used for this decision. This follows [FTS5 trigram semantics](https://sqlite.org/fts5.html#the_trigram_tokenizer) and covers short Chinese queries. The retrieval Adapter quotes each normalized term as an FTS literal, doubles embedded quote characters, combines literals using the requested AND/OR policy and binds the resulting expression as a parameter. Raw user text is never accepted as FTS grammar. Candidate rows are verified by the literal matching contract before ranking. [probe-retrieval](probe-retrieval.md) owns matching and ranking behavior.

```sql
CREATE VIRTUAL TABLE probe_fts USING fts5(
  probe_id UNINDEXED, revision UNINDEXED, normalized_report,
  tokenize='trigram case_sensitive 1'
);
```

`probe_fts` stores derived normalized text; original-offset maps are derived objects keyed by Probe revision. Case-sensitive indexing avoids a second tokenizer case transformation after application normalization. Authorization joins use Probe identity/revision before candidate projection, and short-term fallback queries the same normalized column without MATCH.

FTS rows, incoming-link acceleration and UI caches are rebuildable. Executions, checkpoints, publications, inbox delivery positions and adoption records are authoritative metadata and must be backed up. An index rebuild reads published source revisions and preserves record identities.

Unified Search uses separate cross-object trigram and bigram projections under [global-search](views/global-search.md). Their source references, normalized text and original-offset maps are rebuildable, not a second publication store. Short-query acceleration does not change the existing RAG matching/ranking contract.

## History Archive

Only inactive payloads can move into a gzip-compressed tar bundle. Live session files and a Memory repository used for writes are not archived in place. A manifest records every reference, content hash, original locator and policy reference. The host writes and verifies the complete bundle, publishes locator changes transactionally, then removes redundant active payload copies.

Restore checks authorization before materialization, verifies the manifest and member hash, and extracts only declared regular-file members into a private staging directory. Absolute paths, traversal and links are rejected. Locator publication follows successful extraction. Interrupted moves recover from the manifest; at least one verified copy remains until publication completes.

## Storage Extension and backup

A backup is a read-only export bundle, never another active writer. The host stops accepting new mutations and waits for Pi to settle at native entry boundaries; if a consistent cut cannot be reached, export fails explicitly rather than publishing a partial backup. It snapshots SQLite using the backup API and copies immutable objects, native sessions and reachable Memory commits, then resumes local work. A manifest binds the database cut, files, hashes and policy metadata.

Local-directory export uses atomic publication. Remote export invokes rclone against a user-configured crypt remote; credential configuration remains host-only. Remote failure marks that export failed without blocking execution or deleting the local bundle. Restore verifies all hashes into a new private root, refuses an active destination and requires explicit user activation. It does not merge histories or activate restored work automatically. Runtime locks, browser sessions and provider credentials are not restored as live authority; credentials are reprovisioned and client cursors reset under the new host. The toolset catalog is not restored either. The bundle's manifest publishes them as `excluded`, so what a restore will not bring back is stated with the bundle rather than discovered afterwards. The four names are two directories and two kinds: `runtime` and `toolset` are entries under `data/`, while `browser_sessions` and `provider_credentials` are what a restore must not treat as live authority and are the names this list uses for a browser session and for a stored credential — the second is what `secrets/` holds.
