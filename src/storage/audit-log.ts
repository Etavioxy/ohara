/**
 * The append-only record of who changed what.
 *
 * `docs/storage.md` §Audit log: "An audit log is an append-only record of who changed what
 * and when. It is a storage module, not a property of the thing it describes… Entries are
 * append-only. A correction is a new entry, never an edit of an earlier one, so the log
 * cannot be rewritten to hide a change."
 *
 * Three decisions the interface encodes:
 *
 * - **No update and no delete.** The only write is `append`; a module that also offered
 *   `correct` would be one edit away from erasing what it exists to keep.
 * - **Read is authorized per subject, at read time.** "An entry whose subject the reader may
 *   not read is absent from the result rather than redacted, because a redacted entry still
 *   discloses that a change happened." The filter is a parameter, not a stored flag, so
 *   authorization cannot be decided once and drift.
 * - **`change` is opaque.** It is the subject's own diff shape, validated by the kind that
 *   owns it; a log that interpreted it would be a second implementation of each subject's
 *   semantics.
 */

import { randomUUID } from "node:crypto";
import type { ExecutionStore } from "./execution-store.js";

/** The kinds of thing the log describes. */
export type AuditSubjectKind = "probe_tag" | "memory_document" | "policy" | "configuration";

export interface AuditEntry {
  entryId: string;
  subjectKind: AuditSubjectKind;
  subjectId: string;
  revision: string;
  actorId: string;
  at: string;
  change: Record<string, unknown>;
}

export interface AuditAppendInput {
  subjectKind: AuditSubjectKind;
  subjectId: string;
  revision: string;
  actorId: string;
  at: string;
  change: Record<string, unknown>;
}

/**
 * Runs one change and its audit entry in one transaction.
 *
 * `docs/storage.md` §Audit log: "The log is written in the same transaction as the change it
 * records. A change that commits without its entry, or an entry without its change, is a
 * defect rather than a recoverable state." Stating it here means a call site cannot get the
 * ordering wrong by writing the entry after the change returned.
 */
export interface AuditSubject {
  subjectKind: AuditSubjectKind;
  subjectId: string;
}

export class AuditLog {
  readonly #store: ExecutionStore;

  constructor(store: ExecutionStore) {
    this.#store = store;
    // The table is created here rather than in the store's schema for the same reason the
    // diagnostic tables are: the module that owns the record owns its shape, so a reader of
    // this file does not have to find a second one to know what a row is.
    store.run(
      `create table if not exists audit_entries (
         entry_id text primary key,
         subject_kind text not null
           check (subject_kind in ('probe_tag', 'memory_document', 'policy', 'configuration')),
         subject_id text not null,
         revision text not null,
         actor_id text not null,
         recorded_at text not null,
         change_json text not null
       )`,
    );
    store.run(
      `create index if not exists audit_entries_subject
         on audit_entries (subject_kind, subject_id, revision)`,
    );
  }

  /**
   * Records one change.
   *
   * There is no `update` and no `delete` on this class, and that is the design: an API that
   * could rewrite an entry would make "append-only" a convention rather than a property.
   */
  append(input: AuditAppendInput): AuditEntry {
    const entry: AuditEntry = { entryId: randomUUID(), ...input };
    this.#store.run(
      `insert into audit_entries
         (entry_id, subject_kind, subject_id, revision, actor_id, recorded_at, change_json)
       values (?, ?, ?, ?, ?, ?, ?)`,
      entry.entryId,
      entry.subjectKind,
      entry.subjectId,
      entry.revision,
      entry.actorId,
      entry.at,
      JSON.stringify(entry.change),
    );
    return entry;
  }

  /**
   * Records a change together with the entry that describes it.
   *
   * The change runs inside the transaction, so a change that throws writes no entry and an
   * entry that throws rolls the change back. Both halves are one fact.
   */
  record<T>(entry: Omit<AuditAppendInput, "at"> & { at: string }, change: () => T): T {
    return this.#store.transaction(() => {
      const result = change();
      this.append(entry);
      return result;
    });
  }

  /**
   * Reads a subject's entries, newest revision last.
   *
   * `mayRead` is called with the subject before any row is returned: an entry the reader may
   * not see is absent, so the answer cannot disclose that a change happened at all.
   */
  read(subject: AuditSubject, mayRead: (subject: AuditSubject) => boolean): AuditEntry[] {
    if (!mayRead(subject)) return [];
    return this.#store
      .query<Record<string, unknown>>(
        `select * from audit_entries
          where subject_kind = ? and subject_id = ?
          order by cast(revision as integer), recorded_at`,
        subject.subjectKind,
        subject.subjectId,
      )
      .map((row) => ({
        entryId: String(row["entry_id"]),
        subjectKind: String(row["subject_kind"]) as AuditSubjectKind,
        subjectId: String(row["subject_id"]),
        revision: String(row["revision"]),
        actorId: String(row["actor_id"]),
        at: String(row["recorded_at"]),
        change: JSON.parse(String(row["change_json"])) as Record<string, unknown>,
      }));
  }
}
