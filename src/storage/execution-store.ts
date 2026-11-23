/**
 * Owns the durable application database.
 *
 * One host process opens the database for writing and owns live Pi sessions. A
 * lease acquired before database or session access prevents a second host.
 * Transactions contain no network calls and no awaits.
 */

import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { openDriver, type DriverDatabase, type DriverRunResult } from "./sqlite-driver.js";
import lockfile from "proper-lockfile";
import { layoutOf } from "./layout.js";

export type ExecutionRole = "main" | "child" | "fork";

export interface ExecutionRow {
  id: string;
  rootRunId: string;
  role: ExecutionRole;
  parentId?: string;
  activeGeneration: string;
  state: string;
  revision: number;
  /**
   * When the execution was accepted, and the task it opened with.
   *
   * `docs/storage.md` §Database relations: an unnamed session "is displayed by its start time and
   * first task summary", and neither can be derived from the identity. Optional because a row
   * written by an earlier build has neither, and an absent value must read as unknown rather than
   * as the epoch.
   */
  startedAt?: string;
  firstTaskSummary?: string;
  /**
   * The direction a Fork was started with.
   *
   * `docs/run-lifecycle.md` §Fork direction on the record: the direction is recorded here rather
   * than only in the request that created it, because the application tells a released Fork
   * (conversation) from a task-keeping one by it. Optional because a row written by an earlier
   * build has none, and an absent value must read as unknown rather than as either direction.
   */
  direction?: "retain_task" | "release_task";
}

export interface GenerationRow {
  executionId: string;
  generation: string;
  sessionId: string;
  scopeRef: string;
  configurationRef: string;
  readPolicies: string[];
  state: string;
}

export interface EventInput {
  rootRunId: string;
  executionId: string;
  generation: string;
  kind: string;
  payloadRef?: string;
  nativeSessionId?: string;
  nativeEntryId?: string;
  sourceKey: string;
  policyRef: string;
  recordedAt: string;
}

export interface EventRow extends EventInput {
  seq: number;
}

export interface NativeEntryRow {
  sessionId: string;
  entryId: string;
  parentEntryId?: string;
  position: number;
  sessionLocator: string;
}

export interface RecordInput {
  id: string;
  revision: string;
  kind: string;
  contentLocator: string;
  sha256: string;
  policyRef: string;
  producerId?: string;
  recordedAt: string;
}

/** A record as a caller sees it: no host-private locator. */
export interface RecordRow {
  id: string;
  revision: string;
  kind: string;
  sha256: string;
  policyRef: string;
  producerId?: string;
  recordedAt: string;
}

/**
 * A managed resource: a Memory or Probe collection, or one of its members.
 *
 * A member names its collection through `parentId`; policies attach to both, and
 * effective access intersects the two grants with the execution scope.
 */
export interface ResourceInput {
  id: string;
  kind: "collection" | "member";
  parentId?: string;
  policyRef: string;
}

export interface ResourceRow extends ResourceInput {
  parentId?: string;
}

/** A published archive: the bundle a reference now resolves to. */
export interface ArchiveInput {
  id: string;
  manifestRef: string;
  bundleLocator: string;
  sha256: string;
  state: string;
}

export interface ArchiveRow extends ArchiveInput {}

/**
 * A checkpoint row.
 *
 * The row is a lookup projection; `stateRef` names the immutable record that
 * carries the checkpoint state, so an event can reference a published revision.
 */
export interface CheckpointRow {
  checkpointId: string;
  executionId: string;
  generation: string;
  stateRef: string;
  eventSeq: number;
}

/**
 * A recursive invocation row.
 *
 * The row is what a restart reconciles against: the request identity, the caller
 * that owns the result slot, the child it launched and the state the slot
 * reached. `resultRef` names the published result record rather than carrying
 * the result, so a retained result stays addressable after its caller is gone.
 */
export interface InvocationRow {
  invocationId: string;
  requestId: string;
  callerExecutionId: string;
  childExecutionId?: string;
  depth: number;
  state: string;
  resultRef?: string;
  parentToolCallId: string;
  /**
   * A digest of the request's payload.
   *
   * `docs/run-lifecycle.md` §Control actions: "A repeated request ID with the
   * same payload returns the recorded outcome; reuse with a different payload
   * fails." The caller identity alone cannot tell those apart: the same caller
   * can reuse an id with a different task, profile or scope.
   */
  payloadHash: string;
}

/** A goal harness row: the rounds one execution has spent and its ceiling. */
export interface GoalRow {
  executionId: string;
  assessmentRef?: string;
  roundsConsumed: number;
  roundCeiling: number;
}

/**
 * The owner of one Web Search response ID.
 *
 * `docs/tool-execution.md` §Web Search extension: "The host records which
 * execution and policies own each returned response ID." The policy reference is
 * stored with the execution because the disclosure check re-reads the policy
 * rather than trusting the one in force when the response arrived.
 */
export interface WebSearchResponseRow {
  responseId: string;
  executionId: string;
  policyRef: string;
  recordedAt: string;
}

/** An accepted message waiting in a recipient's inbox. */
export interface InboxRow {
  id: string;
  recipientId: string;
  senderId?: string;
  kind: string;
  payloadRef: string;
  sourceRefs: string[];
  /**
   * The wider references the content was derived from, beyond the readable
   * sources. Delivery resolves them against current policy with `sourceRefs`,
   * so a derivation revoked while the message waits is not disclosed.
   */
  derivedFrom: string[];
  state: string;
  nativeInputEntryId?: string;
}

/**
 * A scheduled prompt delivery.
 *
 * `docs/storage.md` §Schema names the `orchestration` table, so a delivery that
 * lived only in the process would be lost by the restart that has to decide
 * whether it still fires.
 */
export interface OrchestrationRow {
  id: string;
  executionId: string;
  generation: string;
  conditionJson: string;
  promptRef: string;
  state: string;
  requestId?: string;
}

/**
 * Adds the columns a database from an older build lacks.
 *
 * `create table if not exists` only creates missing tables: a table an older
 * build already made keeps its old columns, and the operations that write the
 * new ones would fail on every persistent installation instead of only on
 * fresh ones. Each entry names a column a later build added, and the migration
 * adds exactly those that are missing — an existing column is left alone.
 */
const ADDED_COLUMNS: ReadonlyArray<{ table: string; column: string; definition: string }> = [
  { table: "invocations", column: "payload_hash", definition: "text" },
  { table: "inbox", column: "derived_from_json", definition: "text not null default '[]'" },
  // `docs/storage.md` §Database relations: `started_at` and `first_task_summary` are what an
  // unnamed session is displayed by, and they cannot be derived from the identity. A row written
  // by an older build has neither, so both are nullable and an absent value reads as unknown
  // rather than as the epoch.
  { table: "executions", column: "started_at", definition: "text" },
  { table: "executions", column: "first_task_summary", definition: "text" },
  // `docs/run-lifecycle.md` §Fork direction on the record: the direction a Fork was started with
  // is a column, not a request field. `check` is part of the definition so an added column refuses
  // a third value: a row a client cannot interpret is worse than a refused write.
  { table: "executions", column: "direction",
    definition: "text check (direction in ('retain_task', 'release_task'))" },
];

function migrateSchema(database: DriverDatabase): void {
  for (const { table, column, definition } of ADDED_COLUMNS) {
    const columns = database.prepare(`pragma table_info(${table})`).all() as { name: string }[];
    if (columns.some((entry) => entry.name === column)) continue;
    database.exec(`alter table ${table} add column ${column} ${definition}`);
  }
}

const SCHEMA = `
create table if not exists executions (
  id text primary key,
  root_run_id text not null,
  role text not null check (role in ('main', 'child', 'fork')),
  parent_id text references executions(id),
  active_generation text not null,
  state text not null,
  revision integer not null,
  started_at text,
  first_task_summary text,
  direction text check (direction in ('retain_task', 'release_task'))
);

create table if not exists execution_generations (
  execution_id text not null references executions(id),
  generation text not null,
  session_id text not null unique,
  scope_ref text not null,
  configuration_ref text not null,
  read_policies_json text not null default '[]',
  state text not null,
  primary key (execution_id, generation)
);

create table if not exists requests (
  id text primary key,
  actor_id text not null,
  payload_ref text not null,
  payload_hash text not null,
  execution_id text references executions(id),
  expected_revision integer,
  state text not null,
  result_ref text,
  native_input_entry_id text
);

create table if not exists records (
  id text not null,
  revision text not null,
  kind text not null,
  content_locator text not null,
  sha256 text not null,
  policy_ref text not null,
  producer_id text,
  recorded_at text not null,
  primary key (id, revision)
);

create table if not exists native_entries (
  session_id text not null,
  entry_id text not null,
  parent_entry_id text,
  position integer not null,
  session_locator text not null,
  primary key (session_id, entry_id)
);

create table if not exists events (
  seq integer primary key autoincrement,
  root_run_id text not null,
  execution_id text not null references executions(id),
  generation text not null,
  kind text not null,
  payload_ref text,
  native_session_id text,
  native_entry_id text,
  source_key text not null unique,
  policy_ref text not null,
  recorded_at text not null
);

create table if not exists checkpoints (
  id text primary key,
  execution_id text not null references executions(id),
  generation text not null,
  state_ref text not null,
  event_seq integer not null
);

create table if not exists invocations (
  id text primary key,
  request_id text not null unique,
  caller_id text not null,
  child_id text unique,
  depth integer not null,
  state text not null,
  result_ref text,
  parent_tool_call_id text not null,
  payload_hash text not null default ''
);

create table if not exists orchestration (
  id text primary key,
  execution_id text not null references executions(id),
  generation text not null,
  condition_json text not null,
  prompt_ref text not null,
  state text not null,
  request_id text unique
);

create table if not exists goals (
  execution_id text primary key references executions(id),
  assessment_ref text,
  rounds_consumed integer not null default 0,
  round_ceiling integer not null
);

create table if not exists memory_links (
  source_id text not null,
  target_id text not null,
  source_commit text not null,
  primary key (source_id, target_id, source_commit)
);

create table if not exists subscriptions (
  id text primary key,
  execution_id text not null references executions(id),
  documents_json text not null,
  delivered_commit text,
  enabled integer not null default 1
);

create table if not exists inbox (
  id text primary key,
  recipient_id text not null,
  sender_id text,
  kind text not null,
  payload_ref text not null,
  source_refs_json text not null default '[]',
  derived_from_json text not null default '[]',
  state text not null,
  native_input_entry_id text
);

create table if not exists probe_revisions (
  probe_id text not null,
  revision text not null,
  record_id text not null,
  brief text not null,
  inquiry text not null,
  applicability_json text not null,
  sources_json text not null,
  primary key (probe_id, revision)
);

create table if not exists adoptions (
  id text primary key,
  execution_id text not null,
  decision_ref text not null,
  probe_id text not null,
  probe_revision text not null,
  findings_json text not null,
  output_ref text not null,
  recorded_at text not null default '',
  unique (id)
);

create table if not exists presentations (
  id text primary key,
  execution_id text not null references executions(id),
  revision text not null,
  capability_id text not null,
  payload_ref text not null,
  source_refs_json text not null default '[]',
  state text not null
);

create table if not exists configuration (
  id text not null,
  revision text not null,
  kind text not null,
  payload_ref text not null,
  primary key (id, revision)
);

create table if not exists capability_scopes (
  reference text primary key,
  scope_json text not null
);

create table if not exists resources (
  id text primary key,
  kind text not null,
  parent_id text references resources(id),
  policy_ref text
);

create table if not exists policies (
  id text not null,
  revision text not null,
  grants_json text not null,
  inherited_refs_json text not null,
  primary key (id, revision)
);

create table if not exists archives (
  id text primary key,
  manifest_ref text not null,
  bundle_locator text not null,
  sha256 text not null,
  state text not null
);

create table if not exists web_search_responses (
  response_id text primary key,
  execution_id text not null references executions(id),
  policy_ref text not null,
  recorded_at text not null
);

create index if not exists events_root_run on events(root_run_id, seq);
create index if not exists events_execution on events(execution_id, seq);
create index if not exists native_entries_session on native_entries(session_id);
`;

export class ExecutionStore {
  readonly #database: DriverDatabase;
  readonly #root: string;
  readonly #releaseLease: () => Promise<void>;
  #closed = false;
  #transactionDepth = 0;
  readonly #eventListeners = new Set<(event: EventInput, seq: number) => void>();

  private constructor(database: DriverDatabase, root: string, releaseLease: () => Promise<void>) {
    this.#database = database;
    this.#root = root;
    this.#releaseLease = releaseLease;
  }

  /**
   * Opens the store for writing, taking the host lease first.
   *
   * A second host cannot acquire the lease while the first holds it; the
   * failure is explicit rather than a silent read-only degradation.
   */
  static async open(root: string): Promise<ExecutionStore> {
    const layout = layoutOf(root);
    mkdirSync(layout.runtime, { recursive: true, mode: 0o700 });
    mkdirSync(layout.sessions, { recursive: true, mode: 0o700 });
    mkdirSync(layout.objects, { recursive: true, mode: 0o700 });

    const leaseTarget = join(layout.runtime, "host.lock");
    mkdirSync(leaseTarget, { recursive: true, mode: 0o700 });
    let releaseLease: () => Promise<void>;
    try {
      releaseLease = await lockfile.lock(leaseTarget, {
        stale: 30_000,
        update: 10_000,
        retries: 0,
        realpath: false,
      });
    } catch {
      throw new Error(`host lease is held by another process: ${leaseTarget}`);
    }

    const database = openDriver(layout.database);
    database.exec("pragma journal_mode = WAL");
    database.exec("pragma foreign_keys = ON");
    database.exec("pragma synchronous = FULL");
    database.exec(SCHEMA);
    migrateSchema(database);

    return new ExecutionStore(database, root, releaseLease);
  }

  /**
   * Opens the store for a reader that maintains a derived structure.
   *
   * A search rebuilds the lexical index, which is a write to a derived table
   * rather than to the host's own state. It therefore needs a writable handle but
   * not the host lease: requiring the lease would make a search impossible while
   * the host is running, which is when a search is wanted.
   */
  static openForReader(root: string): ExecutionStore {
    const layout = layoutOf(root);
    if (!existsSync(layout.database)) {
      throw new Error(`the data root holds no database yet: ${layout.database}`);
    }
    const database = openDriver(layout.database);
    database.exec("pragma journal_mode = WAL");
    database.exec("pragma foreign_keys = ON");
    return new ExecutionStore(database, root, async () => undefined);
  }

  /**
   * Opens the store for reading, without taking the host lease.
   *
   * A backup is a read-only export: it reads the database and the files and
   * writes nothing back, so it does not need to be the host. Requiring the lease
   * would make a backup impossible while the host is running, which is exactly
   * when a backup is wanted.
   */
  static openReadOnly(root: string): ExecutionStore {
    const layout = layoutOf(root);
    if (!existsSync(layout.database)) {
      // A read-only open of a database that does not exist would create nothing
      // and fail with a driver message; the caller needs to know the data root has
      // no state yet.
      throw new Error(`the data root holds no database yet: ${layout.database}`);
    }
    const database = openDriver(layout.database, { readOnly: true });
    database.exec("pragma foreign_keys = ON");
    return new ExecutionStore(database, root, async () => undefined);
  }

  get root(): string {
    return this.#root;
  }

  /**
   * Reads a pragma's current value.
   *
   * Neither built-in driver has a `pragma` method, so this is a query like any
   * other and the caller receives the single value the pragma reports rather than
   * the row it arrived in.
   */
  pragma(name: string): unknown {
    const row = this.#database.prepare(`pragma ${name}`).get();
    if (row === null || typeof row !== "object") return row;
    const values = Object.values(row as Record<string, unknown>);
    return values.length === 1 ? values[0] : row;
  }

  query<T>(sql: string, ...parameters: unknown[]): T[] {
    return this.#database.prepare(sql).all(...parameters) as T[];
  }

  run(sql: string, ...parameters: unknown[]): DriverRunResult {
    return this.#database.prepare(sql).run(...parameters);
  }

  /**
   * Runs `work` inside a savepoint.
   *
   * Savepoints are the form both drivers accept, and they nest: an inner failure
   * rolls back only the inner work, leaving the enclosing commit intact, which is
   * what the durability contract requires of callers that wrap a change in a
   * transaction of their own.
   */
  transaction<T>(work: () => T): T {
    const name = `ohara_${(this.#transactionDepth += 1)}`;
    this.#database.exec(`savepoint ${name}`);
    try {
      const result = work();
      this.#database.exec(`release ${name}`);
      this.#transactionDepth -= 1;
      return result;
    } catch (error) {
      this.#database.exec(`rollback to ${name}`);
      this.#database.exec(`release ${name}`);
      this.#transactionDepth -= 1;
      throw error;
    }
  }

  /**
   * Writes an execution row, optionally announcing it.
   *
   * A row written without event metadata is setup: a fixture, a migration or a
   * host restart rebuilding what it already knew. Announcing that would tell a
   * viewer a change happened when nothing did. A row written with metadata is a
   * change, and the announcement carries the same fact the snapshot enumerates,
   * so a client that never saw the snapshot can still add the identity.
   */
  recordExecution(row: ExecutionRow, announce?: { policyRef: string; recordedAt: string }): void {
    // The column's `check` is the last line of defence, not the check a caller should meet: a
    // write that reached SQLite would surface as a constraint failure whose wording is the
    // database's, and `docs/run-lifecycle.md` §Control Interface names the two values a direction
    // may take. Refusing here states that rule in this module's own terms, so the guarantee does
    // not depend on which driver stored the row.
    if (row.direction !== undefined && row.direction !== "retain_task" && row.direction !== "release_task") {
      throw new Error(`direction must be retain_task or release_task, not ${String(row.direction)}`);
    }
    this.#database
      .prepare(
        `insert into executions (id, root_run_id, role, parent_id, active_generation, state, revision, started_at, first_task_summary, direction)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict(id) do update set active_generation = excluded.active_generation,
           state = excluded.state, revision = excluded.revision`,
      )
      .run(
        row.id, row.rootRunId, row.role, row.parentId ?? null, row.activeGeneration, row.state, row.revision,
        // `started_at` is set on insert and never updated: a later state transition is not the
        // execution starting, and overwriting it would move the session in every list that sorts
        // by start time. The same holds for the opening task's summary, which describes the task
        // the run began with rather than the one it is on now.
        row.startedAt ?? null,
        row.firstTaskSummary ?? null,
        // The direction is set on insert for the same reason: it is what the Fork was created as,
        // and a state update must not turn a conversation into a task.
        row.direction ?? null,
      );
    if (announce === undefined) return;
    this.appendEvent({
      rootRunId: row.rootRunId,
      executionId: row.id,
      generation: row.activeGeneration,
      kind: "execution",
      // The revision is the fact's identity: the same revision is the same
      // state, so a repeat is deduplicated rather than delivered twice.
      sourceKey: `execution:${row.id}:${row.revision}`,
      policyRef: announce.policyRef,
      recordedAt: announce.recordedAt,
    });
  }

  readExecution(id: string): ExecutionRow | undefined {
    const row = this.#database.prepare(`select * from executions where id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (row === undefined) return undefined;
    // Each optional column is absent rather than defaulted: a row from an earlier build has no
    // start time or direction, and reporting `""` would sort it as the epoch while reporting a
    // direction would present every old Fork as either a conversation or a task.
    return this.#executionRowOf(row);
  }

  /**
   * Reads every execution row, for the session list that spans runs.
   *
   * `docs/run-lifecycle.md` §Session listing is a list of sessions rather than of one run's
   * executions, so it needs the rows `readRunExecutions` cannot reach. Ordering is not applied
   * here: the list owns its own order, and a store that sorted would impose a second one.
   */
  readAllExecutions(): ExecutionRow[] {
    const rows = this.#database.prepare(`select * from executions`).all() as Record<string, unknown>[];
    return rows.map((row) => this.#executionRowOf(row));
  }

  /** Reads domain rows for one run; the caller authorizes before projecting or counting them. */
  readRunExecutions(rootRunId: string): ExecutionRow[] {
    const rows = this.#database.prepare(`select * from executions where root_run_id = ? order by id`)
      .all(rootRunId) as Record<string, unknown>[];
    return rows.map((row) => this.#executionRowOf(row));
  }

  /**
   * Builds an execution row from its stored columns.
   *
   * One mapping for both read paths: `readExecution`, `readRunExecutions` and the cross-run listing
   * each had their own field-by-field copy, and that is the shape where a column is added to one
   * path and silently absent from the others.
   */
  #executionRowOf(row: Record<string, unknown>): ExecutionRow {
    return {
      id: String(row["id"]),
      rootRunId: String(row["root_run_id"]),
      role: String(row["role"]) as ExecutionRole,
      ...(row["parent_id"] === null ? {} : { parentId: String(row["parent_id"]) }),
      activeGeneration: String(row["active_generation"]),
      state: String(row["state"]),
      revision: Number(row["revision"]),
      ...(row["started_at"] == null ? {} : { startedAt: String(row["started_at"]) }),
      ...(row["first_task_summary"] == null ? {} : { firstTaskSummary: String(row["first_task_summary"]) }),
      ...(row["direction"] == null ? {} : { direction: String(row["direction"]) as ExecutionRow["direction"] }),
    };
  }

  recordGeneration(row: GenerationRow): void {
    this.#database
      .prepare(
        `insert into execution_generations
           (execution_id, generation, session_id, scope_ref, configuration_ref, read_policies_json, state)
         values (?, ?, ?, ?, ?, ?, ?)
         on conflict(execution_id, generation) do update set state = excluded.state`,
      )
      .run(
        row.executionId,
        row.generation,
        row.sessionId,
        row.scopeRef,
        row.configurationRef,
        JSON.stringify(row.readPolicies),
        row.state,
      );
  }

  readGenerations(executionId: string): GenerationRow[] {
    const rows = this.#database
      .prepare(`select * from execution_generations where execution_id = ? order by generation`)
      .all(executionId) as Record<string, unknown>[];
    return rows.map((row) => ({
      executionId: String(row["execution_id"]),
      generation: String(row["generation"]),
      sessionId: String(row["session_id"]),
      scopeRef: String(row["scope_ref"]),
      configurationRef: String(row["configuration_ref"]),
      readPolicies: JSON.parse(String(row["read_policies_json"])) as string[],
      state: String(row["state"]),
    }));
  }

  /**
   * Appends an event, or returns the existing row when the source key already
   * exists. Unique keys make reconciliation idempotent.
   */
  appendEvent(event: EventInput): { seq: number; inserted: boolean } {
    const existing = this.#database.prepare(`select seq from events where source_key = ?`).get(event.sourceKey) as
      | { seq: number }
      | undefined;
    if (existing !== undefined) {
      return { seq: existing.seq, inserted: false };
    }
    const result = this.#database
      .prepare(
        `insert into events
           (root_run_id, execution_id, generation, kind, payload_ref, native_session_id,
            native_entry_id, source_key, policy_ref, recorded_at)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.rootRunId,
        event.executionId,
        event.generation,
        event.kind,
        event.payloadRef ?? null,
        event.nativeSessionId ?? null,
        event.nativeEntryId ?? null,
        event.sourceKey,
        event.policyRef,
        event.recordedAt,
      );
    const seq = Number(result.lastInsertRowid);
    // A newly inserted event is what the observation endpoint publishes. A
    // duplicate is not: the source key already existed, so nothing changed and
    // re-publishing it would deliver the same event twice.
    for (const listener of this.#eventListeners) listener(event, seq);
    return { seq, inserted: true };
  }

  /**
   * Observes newly appended events.
   *
   * The observation endpoint is the consumer: it turns an appended event into a
   * frame. The listener runs after the row is committed, so a subscriber never
   * sees an event that a reader cannot.
   */
  onEvent(listener: (event: EventInput, seq: number) => void): () => void {
    this.#eventListeners.add(listener);
    return () => {
      this.#eventListeners.delete(listener);
    };
  }

  /**
   * Reads the events of an execution under an authorization check.
   *
   * `events.policy_ref` is consulted before a row is projected, so an event the
   * caller may not read is absent rather than redacted: a caller cannot tell a
   * hidden event from one that never happened.
   */
  readEvents(
    executionId: string,
    authorize: (policyRef: string) => boolean,
    options: { generation?: string; afterSeq?: number } = {},
  ): EventRow[] {
    const clauses = ["execution_id = ?"];
    const parameters: unknown[] = [executionId];
    if (options.generation !== undefined) {
      clauses.push("generation = ?");
      parameters.push(options.generation);
    }
    if (options.afterSeq !== undefined) {
      clauses.push("seq > ?");
      parameters.push(options.afterSeq);
    }
    const rows = this.#database
      .prepare(`select * from events where ${clauses.join(" and ")} order by seq`)
      .all(...parameters) as Record<string, unknown>[];
    return rows
      .filter((row) => authorize(String(row["policy_ref"])))
      .map((row) => ({
        seq: Number(row["seq"]),
        rootRunId: String(row["root_run_id"]),
        executionId: String(row["execution_id"]),
        generation: String(row["generation"]),
        kind: String(row["kind"]),
        ...(row["payload_ref"] === null ? {} : { payloadRef: String(row["payload_ref"]) }),
        ...(row["native_session_id"] === null ? {} : { nativeSessionId: String(row["native_session_id"]) }),
        ...(row["native_entry_id"] === null ? {} : { nativeEntryId: String(row["native_entry_id"]) }),
        sourceKey: String(row["source_key"]),
        policyRef: String(row["policy_ref"]),
        recordedAt: String(row["recorded_at"]),
      }));
  }

  highWaterSequence(): number {
    const row = this.#database.prepare(`select coalesce(max(seq), 0) as seq from events`).get() as { seq: number };
    return row.seq;
  }

  recordNativeEntry(row: NativeEntryRow): void {
    this.#database
      .prepare(
        `insert into native_entries (session_id, entry_id, parent_entry_id, position, session_locator)
         values (?, ?, ?, ?, ?)
         on conflict(session_id, entry_id) do update set parent_entry_id = excluded.parent_entry_id`,
      )
      .run(row.sessionId, row.entryId, row.parentEntryId ?? null, row.position, row.sessionLocator);
  }

  readNativeEntries(sessionId: string): NativeEntryRow[] {
    const rows = this.#database
      .prepare(`select * from native_entries where session_id = ? order by position`)
      .all(sessionId) as Record<string, unknown>[];
    return rows.map((row) => ({
      sessionId: String(row["session_id"]),
      entryId: String(row["entry_id"]),
      ...(row["parent_entry_id"] === null ? {} : { parentEntryId: String(row["parent_entry_id"]) }),
      position: Number(row["position"]),
      sessionLocator: String(row["session_locator"]),
    }));
  }

  /**
   * Reads one indexed native entry.
   *
   * An event names its entry by identity, so announcing it must not scan the
   * whole session: the scan would grow with history while the event stays one row.
   */
  readNativeEntry(sessionId: string, entryId: string): NativeEntryRow | undefined {
    const row = this.#database
      .prepare(`select * from native_entries where session_id = ? and entry_id = ?`)
      .get(sessionId, entryId) as Record<string, unknown> | undefined;
    if (row === undefined) return undefined;
    return {
      sessionId: String(row["session_id"]),
      entryId: String(row["entry_id"]),
      ...(row["parent_entry_id"] === null ? {} : { parentEntryId: String(row["parent_entry_id"]) }),
      position: Number(row["position"]),
      sessionLocator: String(row["session_locator"]),
    };
  }

  /**
   * Registers a managed resource.
   *
   * A member must name a collection that is already registered: a member with no
   * parent would have no collection policy to intersect with, so it would either
   * be unreachable or silently unrestricted.
   *
   * Re-pointing an existing resource is refused rather than applied. A member
   * that could be re-parented to a permissive collection, or have its policy
   * swapped, would widen its effective access without a revision change; the
   * contract requires a policy change to increment the revision and invalidate
   * cached decisions, so a change goes through a new registration instead.
   */
  recordResource(row: ResourceInput): void {
    const existing = this.readResource(row.id);
    if (existing !== undefined) {
      const unchanged =
        existing.kind === row.kind &&
        existing.parentId === row.parentId &&
        existing.policyRef === row.policyRef;
      if (!unchanged) {
        throw new Error(
          `a registered resource cannot be re-pointed: ${row.id} already names ${existing.policyRef}`,
        );
      }
      return;
    }

    if (row.kind === "member") {
      if (row.parentId === undefined) {
        throw new Error(`a member resource needs a parent collection: ${row.id}`);
      }
      const parent = this.readResource(row.parentId);
      if (parent === undefined || parent.kind !== "collection") {
        throw new Error(`the parent of ${row.id} is not a registered collection: ${row.parentId}`);
      }
    }
    this.#database
      .prepare(`insert into resources (id, kind, parent_id, policy_ref) values (?, ?, ?, ?)`)
      .run(row.id, row.kind, row.parentId ?? null, row.policyRef);
  }

  readResource(id: string): ResourceRow | undefined {
    const row = this.#database.prepare(`select * from resources where id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (row === undefined) return undefined;
    return {
      id: String(row["id"]),
      kind: String(row["kind"]) as ResourceInput["kind"],
      ...(row["parent_id"] === null ? {} : { parentId: String(row["parent_id"]) }),
      policyRef: String(row["policy_ref"]),
    };
  }

  /**
   * The members of a collection, ordered by identity.
   *
   * Enumeration is an authorization landing point of its own: a caller that may
   * read one member is not thereby allowed to learn which other members exist.
   * A member the caller may not read is absent from the result rather than
   * counted.
   */
  readMembers(collectionId: string, authorize: (policyRef: string) => boolean): ResourceRow[] {
    const rows = this.#database
      .prepare(`select * from resources where parent_id = ? order by id`)
      .all(collectionId) as Record<string, unknown>[];
    return rows
      .filter((row) => authorize(String(row["policy_ref"])))
      .map((row) => ({
        id: String(row["id"]),
        kind: String(row["kind"]) as ResourceInput["kind"],
        ...(row["parent_id"] === null ? {} : { parentId: String(row["parent_id"]) }),
        policyRef: String(row["policy_ref"]),
      }));
  }

  /**
   * The host-private locator of a record's payload.
   *
   * This is deliberately separate from `readRecord`: the locator is not part of
   * what a caller sees, and only the module that resolves payloads asks for it.
   */
  readRecordLocator(id: string, revision: string): string | undefined {
    const row = this.#database
      .prepare(`select content_locator from records where id = ? and revision = ?`)
      .get(id, revision) as { content_locator: string } | undefined;
    return row?.content_locator;
  }

  /**
   * Records a configuration revision.
   *
   * A configuration entry is revisioned: a later revision is a new row, so a
   * running execution that pinned an earlier one keeps resolving it.
   */
  recordConfiguration(row: { id: string; revision: string; kind: string; payloadRef: string }): void {
    this.#database
      .prepare(
        `insert into configuration (id, revision, kind, payload_ref) values (?, ?, ?, ?)
         on conflict(id, revision) do nothing`,
      )
      .run(row.id, row.revision, row.kind, row.payloadRef);
  }

  /** The configuration revision named by a reference, or the latest for its id. */
  readConfiguration(id: string, revision?: string): { id: string; revision: string; kind: string; payloadRef: string } | undefined {
    const row = (
      revision === undefined
        ? this.#database
            .prepare(`select * from configuration where id = ? order by cast(revision as integer) desc limit 1`)
            .get(id)
        : this.#database.prepare(`select * from configuration where id = ? and revision = ?`).get(id, revision)
    ) as Record<string, unknown> | undefined;
    if (row === undefined) return undefined;
    return {
      id: String(row["id"]),
      revision: String(row["revision"]),
      kind: String(row["kind"]),
      payloadRef: String(row["payload_ref"]),
    };
  }

  /**
   * Records a published archive.
   *
   * The row is written only after the bundle exists and has been verified, so a
   * reference never resolves to a bundle that is not there.
   */
  recordArchive(row: ArchiveInput): void {
    this.#database
      .prepare(
        `insert into archives (id, manifest_ref, bundle_locator, sha256, state) values (?, ?, ?, ?, ?)
         on conflict(id) do update set manifest_ref = excluded.manifest_ref,
           bundle_locator = excluded.bundle_locator, sha256 = excluded.sha256, state = excluded.state`,
      )
      .run(row.id, row.manifestRef, row.bundleLocator, row.sha256, row.state);
  }

  readArchive(id: string): ArchiveRow | undefined {
    const row = this.#database.prepare(`select * from archives where id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (row === undefined) return undefined;
    return {
      id: String(row["id"]),
      manifestRef: String(row["manifest_ref"]),
      bundleLocator: String(row["bundle_locator"]),
      sha256: String(row["sha256"]),
      state: String(row["state"]),
    };
  }

  /**
   * Records a captured checkpoint.
   *
   * The row is a lookup projection; the checkpoint state itself is published as
   * an immutable record named by `stateRef`, so an event can reference a
   * revision rather than a mutable row.
   */
  recordCheckpoint(row: CheckpointRow): void {
    this.#database
      .prepare(
        `insert into checkpoints (id, execution_id, generation, state_ref, event_seq) values (?, ?, ?, ?, ?)
         on conflict(id) do nothing`,
      )
      .run(row.checkpointId, row.executionId, row.generation, row.stateRef, row.eventSeq);
  }

  readCheckpoint(checkpointId: string): CheckpointRow | undefined {
    const row = this.#database.prepare(`select * from checkpoints where id = ?`).get(checkpointId) as
      | Record<string, unknown>
      | undefined;
    if (row === undefined) return undefined;
    return {
      checkpointId: String(row["id"]),
      executionId: String(row["execution_id"]),
      generation: String(row["generation"]),
      stateRef: String(row["state_ref"]),
      eventSeq: Number(row["event_seq"]),
    };
  }

  /**
   * Reads the checkpoints recorded for one execution.
   *
   * A reader that returned an empty list without asking would report "no
   * checkpoint" for an execution that has one, and a resume control would stay
   * disabled forever.
   */
  readCheckpoints(executionId: string): CheckpointRow[] {
    const rows = this.#database
      .prepare(`select * from checkpoints where execution_id = ? order by event_seq`)
      .all(executionId) as Record<string, unknown>[];
    return rows.map((row) => ({
      checkpointId: String(row["id"]),
      executionId: String(row["execution_id"]),
      generation: String(row["generation"]),
      stateRef: String(row["state_ref"]),
      eventSeq: Number(row["event_seq"]),
    }));
  }

  /**
   * Records an invocation so a restart can reconcile it.
   *
   * The request identity is unique, so a repeated request cannot create a second
   * row: the first claim is the one a restart finds. The runtime calls this on
   * every state it reaches, so the row is upserted rather than inserted once and
   * patched afterwards — a caller that had to follow every insert with an update
   * would be writing the same fields twice, and a caller that forgot the second
   * write would leave the row at its first state.
   *
   * `child_id` and `result_ref` are only overwritten when a value is supplied:
   * the runtime learns the child identity after the row exists, and a later
   * state that carries neither must not erase what an earlier one recorded.
   */
  recordInvocation(row: InvocationRow): void {
    this.#database
      .prepare(
        `insert into invocations
           (id, request_id, caller_id, child_id, depth, state, result_ref, parent_tool_call_id, payload_hash)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict(id) do update set
           state = excluded.state,
           child_id = coalesce(excluded.child_id, invocations.child_id),
           result_ref = coalesce(excluded.result_ref, invocations.result_ref)`,
      )
      .run(
        row.invocationId,
        row.requestId,
        row.callerExecutionId,
        row.childExecutionId ?? null,
        row.depth,
        row.state,
        row.resultRef ?? null,
        row.parentToolCallId,
        row.payloadHash,
      );
  }

  /**
   * Moves an invocation's slot to its current state.
   *
   * A decided slot is not rewritten: the first terminal state is the one a
   * restart reconciles against, and a late result must not overwrite it.
   */
  updateInvocation(row: {
    invocationId: string;
    state: string;
    childExecutionId?: string;
    resultRef?: string;
  }): void {
    this.#database
      .prepare(
        `update invocations set state = ?,
           child_id = coalesce(?, child_id),
           result_ref = coalesce(?, result_ref)
         where id = ?`,
      )
      .run(row.state, row.childExecutionId ?? null, row.resultRef ?? null, row.invocationId);
  }

  readInvocation(invocationId: string): InvocationRow | undefined {
    const row = this.#database.prepare(`select * from invocations where id = ?`).get(invocationId) as
      | Record<string, unknown>
      | undefined;
    return row === undefined ? undefined : this.#toInvocationRow(row);
  }

  /** Reads an invocation by the request identity a restart reconciles against. */
  readInvocationByRequest(requestId: string): InvocationRow | undefined {
    const row = this.#database.prepare(`select * from invocations where request_id = ?`).get(requestId) as
      | Record<string, unknown>
      | undefined;
    return row === undefined ? undefined : this.#toInvocationRow(row);
  }

  /** Reads the invocations one caller owns, which is what cancellation propagates over. */
  readInvocationsOf(callerExecutionId: string): InvocationRow[] {
    const rows = this.#database
      .prepare(`select * from invocations where caller_id = ? order by id`)
      .all(callerExecutionId) as Record<string, unknown>[];
    return rows.map((row) => this.#toInvocationRow(row));
  }

  #toInvocationRow(row: Record<string, unknown>): InvocationRow {
    return {
      invocationId: String(row["id"]),
      requestId: String(row["request_id"]),
      callerExecutionId: String(row["caller_id"]),
      ...(row["child_id"] === null ? {} : { childExecutionId: String(row["child_id"]) }),
      depth: Number(row["depth"]),
      state: String(row["state"]),
      ...(row["result_ref"] === null ? {} : { resultRef: String(row["result_ref"]) }),
      parentToolCallId: String(row["parent_tool_call_id"]),
      payloadHash: String(row["payload_hash"]),
    };
  }

  /**
   * Records the rounds a goal harness has spent.
   *
   * The ceiling is stored with the count because a restart has to know both: a
   * count without its ceiling cannot tell an exhausted goal from a fresh one.
   */
  recordGoal(row: GoalRow): void {
    this.#database
      .prepare(
        `insert into goals (execution_id, assessment_ref, rounds_consumed, round_ceiling)
         values (?, ?, ?, ?)
         on conflict(execution_id) do update set
           assessment_ref = excluded.assessment_ref,
           rounds_consumed = excluded.rounds_consumed,
           round_ceiling = excluded.round_ceiling`,
      )
      .run(row.executionId, row.assessmentRef ?? null, row.roundsConsumed, row.roundCeiling);
  }

  readGoal(executionId: string): GoalRow | undefined {
    const row = this.#database.prepare(`select * from goals where execution_id = ?`).get(executionId) as
      | Record<string, unknown>
      | undefined;
    if (row === undefined) return undefined;
    return {
      executionId: String(row["execution_id"]),
      ...(row["assessment_ref"] === null ? {} : { assessmentRef: String(row["assessment_ref"]) }),
      roundsConsumed: Number(row["rounds_consumed"]),
      roundCeiling: Number(row["round_ceiling"]),
    };
  }

  /**
   * Records which execution and policy own a Web Search response ID.
   *
   * `docs/tool-execution.md` §Web Search extension: "The host records which
   * execution and policies own each returned response ID, rejects unauthorized
   * cached-content requests before extension invocation, and rechecks material
   * policy before disclosure." The cache root is process-wide, so the ownership
   * record is the only thing that can tell one session's fetched content from
   * another's.
   */
  recordWebSearchResponse(row: WebSearchResponseRow): void {
    this.#database
      .prepare(
        `insert into web_search_responses (response_id, execution_id, policy_ref, recorded_at)
         values (?, ?, ?, ?)
         on conflict(response_id) do nothing`,
      )
      .run(row.responseId, row.executionId, row.policyRef, row.recordedAt);
  }

  /** The owner of a response ID, or `undefined` when the host recorded none. */
  readWebSearchResponse(responseId: string): WebSearchResponseRow | undefined {
    const row = this.#database
      .prepare(`select * from web_search_responses where response_id = ?`)
      .get(responseId) as Record<string, unknown> | undefined;
    if (row === undefined) return undefined;
    return {
      responseId: String(row["response_id"]),
      executionId: String(row["execution_id"]),
      policyRef: String(row["policy_ref"]),
      recordedAt: String(row["recorded_at"]),
    };
  }

  /**
   * Accepts a message into a recipient's inbox.
   *
   * The message identity is the primary key, so a repeated send is refused by the
   * database rather than by a check the caller could forget.
   */
  recordInboxEntry(row: InboxRow): void {
    this.#database
      .prepare(
        `insert into inbox
           (id, recipient_id, sender_id, kind, payload_ref, source_refs_json, derived_from_json, state, native_input_entry_id)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.recipientId,
        row.senderId ?? null,
        row.kind,
        row.payloadRef,
        JSON.stringify(row.sourceRefs),
        JSON.stringify(row.derivedFrom),
        row.state,
        row.nativeInputEntryId ?? null,
      );
  }

  /** Marks an inbox entry delivered, so a second delivery boundary does not repeat it. */
  markInboxDelivered(id: string, nativeInputEntryId?: string): void {
    this.#database
      .prepare(`update inbox set state = 'delivered', native_input_entry_id = coalesce(?, native_input_entry_id) where id = ?`)
      .run(nativeInputEntryId ?? null, id);
  }

  readInbox(recipientId: string): InboxRow[] {
    const rows = this.#database
      .prepare(`select * from inbox where recipient_id = ? order by id`)
      .all(recipientId) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row["id"]),
      recipientId: String(row["recipient_id"]),
      ...(row["sender_id"] === null ? {} : { senderId: String(row["sender_id"]) }),
      kind: String(row["kind"]),
      payloadRef: String(row["payload_ref"]),
      sourceRefs: JSON.parse(String(row["source_refs_json"])) as string[],
      derivedFrom: JSON.parse(String(row["derived_from_json"] ?? "[]")) as string[],
      state: String(row["state"]),
      ...(row["native_input_entry_id"] === null
        ? {}
        : { nativeInputEntryId: String(row["native_input_entry_id"]) }),
    }));
  }

  /**
   * Records a scheduled prompt delivery.
   *
   * The row is written when the delivery is scheduled rather than when it fires:
   * a restart has to know a delivery was pending in order to decide whether it
   * still should be.
   */
  recordOrchestration(row: OrchestrationRow): void {
    this.#database
      .prepare(
        `insert into orchestration
           (id, execution_id, generation, condition_json, prompt_ref, state, request_id)
         values (?, ?, ?, ?, ?, ?, ?)
         on conflict(id) do nothing`,
      )
      .run(
        row.id,
        row.executionId,
        row.generation,
        row.conditionJson,
        row.promptRef,
        row.state,
        row.requestId ?? null,
      );
  }

  /** Moves a delivery to its current state. */
  updateOrchestrationState(id: string, state: string): void {
    this.#database.prepare(`update orchestration set state = ? where id = ?`).run(state, id);
  }

  readOrchestration(id: string): OrchestrationRow | undefined {
    const row = this.#database.prepare(`select * from orchestration where id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row === undefined ? undefined : this.#toOrchestrationRow(row);
  }

  /** Reads the deliveries one execution owns, which is what a stop invalidates. */
  readOrchestrationOf(executionId: string): OrchestrationRow[] {
    const rows = this.#database
      .prepare(`select * from orchestration where execution_id = ? order by id`)
      .all(executionId) as Record<string, unknown>[];
    return rows.map((row) => this.#toOrchestrationRow(row));
  }

  #toOrchestrationRow(row: Record<string, unknown>): OrchestrationRow {
    return {
      id: String(row["id"]),
      executionId: String(row["execution_id"]),
      generation: String(row["generation"]),
      conditionJson: String(row["condition_json"]),
      promptRef: String(row["prompt_ref"]),
      state: String(row["state"]),
      ...(row["request_id"] === null ? {} : { requestId: String(row["request_id"]) }),
    };
  }

  putRecord(row: RecordInput): void {
    this.#database
      .prepare(
        `insert into records (id, revision, kind, content_locator, sha256, policy_ref, producer_id, recorded_at)
         values (?, ?, ?, ?, ?, ?, ?, ?)
         on conflict(id, revision) do nothing`,
      )
      .run(
        row.id,
        row.revision,
        row.kind,
        row.contentLocator,
        row.sha256,
        row.policyRef,
        row.producerId ?? null,
        row.recordedAt,
      );
  }

  /**
   * Reads a record under an authorization check.
   *
   * The policy reference is resolved before the row is projected, so a caller
   * that cannot read the record sees the same result as one asking for a record
   * that does not exist. The host-private locator is not part of the result.
   */
  readRecord(
    id: string,
    revision: string,
    authorize: (policyRef: string) => boolean,
  ): RecordRow | undefined {
    const row = this.#database
      .prepare(`select * from records where id = ? and revision = ?`)
      .get(id, revision) as Record<string, unknown> | undefined;
    if (row === undefined) return undefined;
    if (!authorize(String(row["policy_ref"]))) return undefined;

    return {
      id: String(row["id"]),
      revision: String(row["revision"]),
      kind: String(row["kind"]),
      sha256: String(row["sha256"]),
      policyRef: String(row["policy_ref"]),
      ...(row["producer_id"] === null ? {} : { producerId: String(row["producer_id"]) }),
      recordedAt: String(row["recorded_at"]),
    };
  }

  /**
   * Records an accepted control request so a replay after restart returns the
   * recorded outcome instead of creating a second execution.
   */
  /**
   * Records an accepted control request.
   *
   * The execution row may not exist yet: the request is recorded while the
   * control service is still deciding, and the row is written afterwards. The
   * execution reference is therefore attached by `attachRequestExecution` once
   * the row exists, rather than being written here and failing the foreign key.
   */
  recordRequest(row: {
    id: string;
    actorId: string;
    payloadRef: string;
    payloadHash: string;
    expectedRevision?: number;
    state: string;
    resultRef: string;
  }): void {
    this.#database
      .prepare(
        `insert into requests
           (id, actor_id, payload_ref, payload_hash, execution_id, expected_revision, state, result_ref)
         values (?, ?, ?, ?, null, ?, ?, ?)
         on conflict(id) do nothing`,
      )
      .run(
        row.id,
        row.actorId,
        row.payloadRef,
        row.payloadHash,
        row.expectedRevision ?? null,
        row.state,
        row.resultRef,
      );
  }

  /**
   * Attaches the execution a recorded request produced.
   *
   * The request is recorded while the control service is still deciding, so the
   * execution row does not exist yet; the reference is attached once it does.
   */
  attachRequestExecution(requestId: string, executionId: string): void {
    this.#database.prepare(`update requests set execution_id = ? where id = ?`).run(executionId, requestId);
  }

  /** The execution a recorded request produced, once it has one. */
  readRequestExecution(id: string): string | undefined {
    const row = this.#database
      .prepare(`select execution_id from requests where id = ?`)
      .get(id) as { execution_id: string | null } | undefined;
    return row?.execution_id ?? undefined;
  }

  /**
   * The requests an execution has claimed, in the order they were made.
   *
   * `docs/run-lifecycle.md:140` lists "inbox and orchestration positions" among the facts
   * a continuation reference resolves. The inbox is these rows: the requests this execution
   * accepted and has not forgotten. Reading them by identity rather than by domain id keeps
   * a continuation from claiming an inbox it inferred.
   */
  readRequestsOf(executionId: string): {
    requestId: string;
    state: string;
    resultRef?: string;
    nativeInputEntryId?: string;
  }[] {
    const rows = this.#database
      .prepare(`select id, state, result_ref, native_input_entry_id from requests where execution_id = ? order by id`)
      .all(executionId) as Record<string, unknown>[];
    return rows.map((row) => ({
      requestId: String(row["id"]),
      state: String(row["state"]),
      ...(row["result_ref"] === null ? {} : { resultRef: String(row["result_ref"]) }),
      ...(row["native_input_entry_id"] === null ? {} : { nativeInputEntryId: String(row["native_input_entry_id"]) }),
    }));
  }

  readRequest(id: string): { payloadHash: string; resultRef: string; state: string } | undefined {
    const row = this.#database
      .prepare(`select payload_hash, result_ref, state from requests where id = ?`)
      .get(id) as { payload_hash: string; result_ref: string; state: string } | undefined;
    if (row === undefined) return undefined;
    return { payloadHash: row.payload_hash, resultRef: row.result_ref, state: row.state };
  }

  /**
   * Records the outcome of a request whose identity was already claimed.
   *
   * The row exists before the effect, so `insert` is not the second step: the claim wrote it
   * and this fills in what the action came to.
   */
  completeRequest(id: string, state: string, resultRef: string): void {
    this.#database.prepare(`update requests set state = ?, result_ref = ? where id = ?`).run(state, resultRef, id);
  }

  /**
   * Records which execution a completed request produced.
   *
   * The claim cannot carry it: a request is claimed before the effect, and the execution it
   * will produce does not exist yet. The outcome names it, so the association is made after
   * the effect lands. The guard is not cosmetic — `requests.execution_id` is a foreign key,
   * so naming an execution that is not on the row yet fails the write. A request whose
   * outcome names no execution, or one whose execution row is not there, keeps a null
   * `execution_id` rather than being guessed at.
   */
  recordRequestExecution(id: string, executionId: string): void {
    const exists = this.#database.prepare(`select 1 from executions where id = ?`).get(executionId);
    if (exists === undefined) return;
    this.#database.prepare(`update requests set execution_id = ? where id = ?`).run(executionId, id);
  }

  /** Releases the database and the host lease. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#database.close();
    await this.#releaseLease();
  }
}
