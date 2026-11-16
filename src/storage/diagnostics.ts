/**
 * The diagnostic record store.
 *
 * `docs/storage.md` §Diagnostic records: entries carry `at`, `source`, `level`, a
 * stable `code`, a human `message`, a `context` of identifiers and counts, and an
 * optional `traceId`; a trace carries the operation's start, end and `outcome`.
 *
 * Three rules decide the shape of this module:
 *
 * - **`abandoned` is the default, not the fallback.** "A trace that never ends is
 *   `abandoned` rather than `completed`." The tempting implementation — a trace
 *   that reads back `completed` unless something wrote a failure — reports exactly
 *   the wrong thing for the process that died, which is the case the records exist
 *   for. So an ended trace reads its recorded outcome and an unended one reads
 *   `abandoned`, with no third state.
 * - **The store does not redact.** "`context` holds identifiers and counts, not
 *   payloads; a field that would carry content is a defect in the call site." The
 *   only enforcement here is the type, which is why `context` accepts no free-form
 *   object.
 * - **Nothing is re-executed.** Reading an entry never replays the action it
 *   describes; these are observations, not a queue.
 *
 * The tables are created here rather than in `execution-store.ts` for the reason
 * `lexical-index.ts` creates its own: a module that owns a table owns its shape, and
 * the shared schema would otherwise be a list of every module's columns.
 */

import { randomUUID } from "node:crypto";
import type { ExecutionStore } from "./execution-store.js";

export interface DiagnosticEntry {
  entryId: string;
  at: string;
  source: "app" | "host";
  level: "debug" | "info" | "warn" | "error";
  code: string;
  message: string;
  context: Record<string, string | number | boolean>;
  traceId?: string;
}

export interface DiagnosticTrace {
  traceId: string;
  startedAt: string;
  endedAt?: string;
  operation: string;
  outcome: "completed" | "failed" | "abandoned";
  entryIds: string[];
}

/** The recorded end of a trace. `abandoned` is not writable: it is what absence means. */
export type RecordedOutcome = "completed" | "failed";

export class DiagnosticStore {
  readonly #store: ExecutionStore;
  /**
   * How many entries the store keeps, when the deployment bounds it.
   *
   * `docs/storage.md`: "The store is bounded… the bound is deployment configuration
   * rather than a fixed number here." So there is no default: a store told nothing
   * keeps everything, which is the honest reading of a document that refuses to name a
   * number.
   */
  readonly #maxEntries: number | undefined;

  constructor(store: ExecutionStore, options: { maxEntries?: number } = {}) {
    this.#store = store;
    this.#maxEntries = options.maxEntries;
    this.#store.run(
      `create table if not exists diagnostic_entries (
         entry_id text primary key,
         recorded_at text not null,
         source text not null check (source in ('app', 'host')),
         level text not null check (level in ('debug', 'info', 'warn', 'error')),
         code text not null,
         message text not null,
         context_json text not null,
         trace_id text
       )`,
    );
    this.#store.run(
      `create table if not exists diagnostic_traces (
         trace_id text primary key,
         started_at text not null,
         ended_at text,
         operation text not null,
         outcome text,
         entry_ids_json text not null default '[]'
       )`,
    );
    this.#store.run(`create index if not exists diagnostic_entries_recorded on diagnostic_entries(recorded_at)`);
    this.#store.run(`create index if not exists diagnostic_entries_trace on diagnostic_entries(trace_id)`);
  }

  /** Opens a trace for one operation. */
  begin(traceId: string, operation: string, startedAt: string): void {
    this.#store.run(
      `insert into diagnostic_traces (trace_id, started_at, operation, outcome, entry_ids_json)
       values (?, ?, ?, null, '[]')`,
      traceId,
      startedAt,
      operation,
    );
  }

  /**
   * Records that an operation ended, and how.
   *
   * `abandoned` is unrepresentable here on purpose: a writer that has the chance to
   * say how the operation ended is not the case `abandoned` describes.
   */
  end(traceId: string, outcome: RecordedOutcome, endedAt: string): void {
    this.#store.run(
      `update diagnostic_traces set outcome = ?, ended_at = ? where trace_id = ?`,
      outcome,
      endedAt,
      traceId,
    );
  }

  /** Appends one entry. An entry with a `traceId` joins that trace's correlation. */
  record(entry: DiagnosticEntry): void {
    this.#store.run(
      `insert into diagnostic_entries (entry_id, recorded_at, source, level, code, message, context_json, trace_id)
       values (?, ?, ?, ?, ?, ?, ?, ?)`,
      entry.entryId,
      entry.at,
      entry.source,
      entry.level,
      entry.code,
      entry.message,
      JSON.stringify(entry.context),
      entry.traceId ?? null,
    );
    if (entry.traceId !== undefined) {
      const [row] = this.#store.query<{ entry_ids_json: string }>(
        `select entry_ids_json from diagnostic_traces where trace_id = ?`,
        entry.traceId,
      );
      // An entry may name a trace this store has no row for — a submission recorded
      // on one host and a failure on another. Correlating it is still the right
      // thing: the entry keeps its identity and the trace reader finds no trace
      // rather than finding an entry in one it never joined.
      if (row !== undefined) {
        const ids = JSON.parse(row.entry_ids_json) as string[];
        ids.push(entry.entryId);
        this.#store.run(`update diagnostic_traces set entry_ids_json = ? where trace_id = ?`, JSON.stringify(ids), entry.traceId);
      }
    }
    this.#trim();
  }

  /**
   * Drops the oldest rows once the bound is passed.
   *
   * "A full store drops its oldest records instead of refusing new ones, because a
   * diagnostic facility that stops recording under load fails exactly when it is
   * needed." The trace rows go first only by association: an entry dropped from a trace
   * is removed from that trace's list, so a reader never sees an identity it cannot
   * resolve.
   */
  #trim(): void {
    const bound = this.#maxEntries;
    if (bound === undefined) return;
    const excess = this.#store.query<{ entry_id: string; trace_id: string | null }>(
      `select entry_id, trace_id from diagnostic_entries order by recorded_at, entry_id`,
    );
    if (excess.length <= bound) return;
    const dropped = excess.slice(0, excess.length - bound);
    for (const row of dropped) {
      this.#store.run(`delete from diagnostic_entries where entry_id = ?`, row.entry_id);
      if (row.trace_id === null) continue;
      const [trace] = this.#store.query<{ entry_ids_json: string }>(
        `select entry_ids_json from diagnostic_traces where trace_id = ?`,
        row.trace_id,
      );
      if (trace === undefined) continue;
      const kept = (JSON.parse(trace.entry_ids_json) as string[]).filter((id) => id !== row.entry_id);
      this.#store.run(`update diagnostic_traces set entry_ids_json = ? where trace_id = ?`, JSON.stringify(kept), row.trace_id);
    }
  }

  /** Mints an entry identity for a caller that has no other one to use. */
  nextEntryId(): string {
    return randomUUID();
  }

  /** The entries, oldest first, optionally narrowed to one trace. */
  entries(filter: { traceId?: string } = {}): DiagnosticEntry[] {
    const rows = filter.traceId === undefined
      ? this.#store.query<Record<string, unknown>>(`select * from diagnostic_entries order by recorded_at, entry_id`)
      : this.#store.query<Record<string, unknown>>(
        `select * from diagnostic_entries where trace_id = ? order by recorded_at, entry_id`,
        filter.traceId,
      );
    return rows.map((row) => {
      const entry: DiagnosticEntry = {
        entryId: row["entry_id"] as string,
        at: row["recorded_at"] as string,
        source: row["source"] as DiagnosticEntry["source"],
        level: row["level"] as DiagnosticEntry["level"],
        code: row["code"] as string,
        message: row["message"] as string,
        context: JSON.parse(row["context_json"] as string) as DiagnosticEntry["context"],
      };
      const traceId = row["trace_id"];
      return traceId === null ? entry : { ...entry, traceId: traceId as string };
    });
  }

  /**
   * The traces, oldest first.
   *
   * A row with no `ended_at` reads `abandoned`. This is the one place the rule is
   * decided, so no reader can report a died-mid-operation trace as a success.
   */
  traces(): DiagnosticTrace[] {
    const rows = this.#store.query<Record<string, unknown>>(
      `select * from diagnostic_traces order by started_at, trace_id`,
    );
    return rows.map((row) => {
      const endedAt = row["ended_at"];
      const trace: DiagnosticTrace = {
        traceId: row["trace_id"] as string,
        startedAt: row["started_at"] as string,
        operation: row["operation"] as string,
        outcome: endedAt === null
          ? "abandoned"
          : (row["outcome"] as RecordedOutcome),
        entryIds: JSON.parse(row["entry_ids_json"] as string) as string[],
      };
      return endedAt === null ? trace : { ...trace, endedAt: endedAt as string };
    });
  }
}
