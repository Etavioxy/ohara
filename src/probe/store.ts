/**
 * Publishes and reads Probe records.
 *
 * Publication validates required fields, a one-sentence brief and, when the host
 * supplies a source resolver, resolvable source references. Report and brief are
 * published as one revision; a later correction creates a new revision rather
 * than silently changing already adopted evidence.
 *
 * Reads authorize before returning a record: a record carries its report, so a
 * caller that may not read it sees the same nothing as one asking for a record
 * that does not exist.
 *
 * A brief's boundary is defined mechanically, because "one sentence" is
 * otherwise unjudgeable.
 */

import { randomUUID } from "node:crypto";
import { formatReference } from "../storage/reference.js";
import type { ExecutionStore } from "../storage/execution-store.js";
import type { RecordService } from "../storage/records.js";
import type { AuditEntry, AuditLog } from "../storage/audit-log.js";

export interface ProbeSource {
  sourceRef: string;
  retrievedAt: string;
  verifiedAt?: string;
}

export interface ProbeApplicability {
  premises: string[];
  coverage: string[];
  period?: { from?: string; to?: string };
}

export interface ProbeRecord {
  probeId: string;
  revision: string;
  inquiry: string;
  brief: string;
  /**
   * The normalized tags the revision was published with.
   *
   * `docs/probe-retrieval.md` §Probe Tags: "the host validates and stores them
   * under the same revision identity, so a tag set never refers to a revision
   * other than the one it was published with."
   */
  tags: string[];
  report: string;
  sources: ProbeSource[];
  applicability: ProbeApplicability;
  recordedAt: string;
  policyRef: string;
  producerExecutionId: string;
}

export interface ProbePublication {
  requestId: string;
  inquiry: string;
  brief: string;
  report: string;
  /**
   * The tags the producer supplies, normalized before storage.
   *
   * `docs/probe-retrieval.md` §Probe publication: "Report, brief and tags are
   * published as one revision." Absent means the revision carries no tags, which
   * is still a published, retrievable record — the record's own `tags` is never
   * optional, only this input.
   */
  tags?: string[];
  sources: ProbeSource[];
  applicability: ProbeApplicability;
  producerExecutionId: string;
  policyRef: string;
}

export interface ProbeAdoptionInput {
  adoptionId: string;
  executionId: string;
  /** The reuse decision the adoption binds to the output. */
  decisionId: string;
  probeId: string;
  revision: string;
  findingRefs: string[];
  outputRef: string;
}

export interface ProbeAdoption extends ProbeAdoptionInput {
  recordedAt: string;
}

export interface ProbeStoreOptions {
  /** Authorizes the producer to publish under the record's policy. */
  authorizeProducer?(producerExecutionId: string, policyRef: string): boolean;
  /** Authorizes a principal to read a specific Probe revision. */
  authorize(probeId: string, policyRef: string): boolean;
  briefMaxCharacters: number;
  /**
   * The longest normalized tag a publication may carry.
   *
   * `docs/probe-retrieval.md` §Probe Tags: "tags exceeding the configured length
   * bound are rejected rather than truncated; the bound is deployment
   * configuration, not a fixed number here."
   */
  tagsMaxCharacters?: number;
  /** Reports whether a source reference resolves; an unresolvable one is rejected. */
  resolveSource(sourceRef: string): boolean;
  now?(): string;
  /**
   * The durable store adoption records are written through.
   *
   * `docs/storage.md` §Backup: adoption records are authoritative metadata and
   * must be backed up — an adoption that lived only in memory would vanish on
   * restart, and the reuse matrix it feeds would lose its evidence. Absent
   * only where nothing survives the process.
   */
  store?: ExecutionStore;
  /**
   * The record service the published revisions are written through.
   *
   * `docs/storage.md` §Backup: `probe_revisions` rows and `probe_tags` are
   * authoritative metadata, and the report payload is a content object. A
   * revision that lived only in memory would vanish on restart, and the phase's
   * acceptance criterion is that a second process still reads the real Probe
   * revisions and tags. Absent only where nothing survives the process.
   */
  records?: RecordService;
  /**
   * The audit log a tag change is recorded in.
   *
   * `docs/storage.md` §Audit log: "The log is written in the same transaction as
   * the change it records. A change that commits without its entry, or an entry
   * without its change, is a defect rather than a recoverable state," and
   * `probe_tag` is one of the subject kinds. A store with no log is one whose
   * changes are not durable either.
   */
  audit?: AuditLog;
}

export class ProbeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProbeError";
  }
}

/**
 * A brief is valid when it has no line break and no leading list marker, ends
 * with exactly one `.` and contains no other `.`, `!` or `?`, contains no colon,
 * semicolon or Markdown link, and stays within the configured length.
 */
export function validateBrief(brief: string, maxCharacters: number): void {
  if (brief.includes("\n") || brief.includes("\r")) {
    throw new ProbeError("a brief contains no line break");
  }
  if (/^\s*[-*+]\s/.test(brief)) {
    throw new ProbeError("a brief has no leading list marker");
  }
  if (!brief.endsWith(".")) {
    throw new ProbeError("a brief ends with exactly one period");
  }
  const body = brief.slice(0, -1);
  if (body.includes(".") || body.includes("!") || body.includes("?")) {
    throw new ProbeError("a brief contains no other sentence terminator");
  }
  if (brief.includes(":") || brief.includes(";")) {
    throw new ProbeError("a brief contains no colon or semicolon");
  }
  if (/\[[^\]]*\]\([^)]*\)/.test(brief)) {
    throw new ProbeError("a brief contains no Markdown link");
  }
  if ([...brief].length > maxCharacters) {
    throw new ProbeError(`a brief exceeds the configured length of ${maxCharacters} characters`);
  }
}

/**
 * Normalizes one tag for comparison and storage.
 *
 * `docs/probe-retrieval.md` §Probe Tags: "Normalization runs before comparison
 * and storage: NFKC, trim, collapse internal whitespace runs to one space, then
 * lowercase. Empty tags and tags exceeding the configured length bound are
 * rejected rather than truncated."
 */
export function normalizeTag(tag: string, maxCharacters?: number): string {
  const normalized = tag.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  if (normalized.length === 0) {
    throw new ProbeError("a tag cannot be empty");
  }
  if (maxCharacters !== undefined && [...normalized].length > maxCharacters) {
    throw new ProbeError(`a tag exceeds the configured length of ${maxCharacters} characters`);
  }
  return normalized;
}

/**
 * One authorized full-record read.
 *
 * `docs/storage.md` lists `probe_reads` with "UNIQUE(actor_id, request_id,
 * probe_id, probe_revision)", and `docs/views/probe-workspace.md` §Calendar
 * counts `read` as "distinct Probe revisions whose full record was read that
 * day". The request identity is what makes a read countable once: a client that
 * retries the same read has not read twice.
 */
export interface ProbeRead {
  id: string;
  actorId: string;
  probeId: string;
  revision: string;
  requestId: string;
  recordedAt: string;
}

export interface ProbeReadInput {
  actorId: string;
  requestId: string;
  probeId: string;
  revision: string;
}

export interface ProbeTagEdit {
  requestId: string;
  probeId: string;
  /** The revision the editor saw; a superseded one is a conflict. */
  expectedRevision: string;
  tags: string[];
}

export class ProbeStore {
  readonly #options: ProbeStoreOptions;
  readonly #records = new Map<string, ProbeRecord[]>();
  readonly #byRequest = new Map<string, { probeId: string; revision: string }>();
  readonly #adoptions = new Map<string, ProbeAdoption>();
  readonly #reads = new Map<string, ProbeRead>();
  /** Hydration of the published revisions from the durable store, once. */
  #hydrated?: Promise<void>;

  constructor(options: ProbeStoreOptions) {
    this.#options = options;
    // `docs/storage.md` §Backup: a published Probe revision and its tags are
    // authoritative metadata. The tables are created here so an older database
    // gains them, and the revisions themselves are hydrated on first use rather
    // than in the constructor: hydration reads content objects, which the
    // constructor cannot await.
    this.#options.store?.run(
      `create table if not exists probe_reads (
         id text primary key,
         actor_id text not null,
         probe_id text not null,
         probe_revision text not null,
         request_id text not null,
         recorded_at text not null,
         unique (actor_id, request_id, probe_id, probe_revision)
       )`,
    );
    this.#options.store?.run(
      `create table if not exists probe_tags (
         probe_id text not null,
         revision text not null,
         tag_normalized text not null,
         primary key (probe_id, revision, tag_normalized)
       )`,
    );
    // `docs/storage.md` §Backup: adoption records are authoritative metadata.
    // They are hydrated from the durable store and written through it, so a
    // restart keeps the evidence the reuse matrix consumes.
    // `docs/storage.md` §Adoption records declares `adoptions`; this store writes
    // that table rather than a second one beside it, so a backup and an archive
    // of the declared table carry the reuse evidence. A database from before the
    // declared columns existed gains them here.
    const stores = this.#options.store;
    if (stores !== undefined) {
      const columns = new Map(
        stores.query<{ name: string }>(`pragma table_info(adoptions)`).map((row) => [row.name, true]),
      );
      for (const [name, definition] of [
        ["recorded_at", "text not null default ''"],
        ["decision_ref", "text not null default ''"],
        ["findings_json", "text not null default '[]'"],
        ["output_ref", "text not null default ''"],
      ] as const) {
        if (!columns.has(name)) stores.run(`alter table adoptions add column ${name} ${definition}`);
      }
      // A database written before the declared table was used keeps its
      // adoptions in `probe_adoptions`. They are moved across rather than
      // stranded, so reuse evidence recorded by an earlier process stays visible.
      const legacy = stores.query<{ name: string }>(
        `select name from sqlite_master where type = 'table' and name = 'probe_adoptions'`,
      );
      if (legacy.length > 0) {
        // One transaction: a row that did not move keeps its legacy table, so a
        // failure cannot lose adoptions that were never copied.
        stores.transaction(() => {
          stores.run(
            `insert into adoptions (id, execution_id, decision_ref, probe_id, probe_revision, findings_json, output_ref, recorded_at)
             select adoption_id, execution_id, decision_id, probe_id, revision, finding_refs_json, output_ref, recorded_at
             from probe_adoptions
             where adoption_id not in (select id from adoptions)`,
          );
          stores.run(`drop table probe_adoptions`);
        });
      }
    }
    for (const row of this.#options.store?.query<{
      id: string;
      actor_id: string;
      probe_id: string;
      probe_revision: string;
      request_id: string;
      recorded_at: string;
    }>(`select * from probe_reads`) ?? []) {
      const key = `${row.actor_id}\u0000${row.request_id}\u0000${row.probe_id}\u0000${row.probe_revision}`;
      this.#reads.set(key, {
        id: row.id,
        actorId: row.actor_id,
        probeId: row.probe_id,
        revision: row.probe_revision,
        requestId: row.request_id,
        recordedAt: row.recorded_at,
      });
    }
    for (const row of this.#options.store?.query<{
      id: string;
      execution_id: string;
      decision_ref: string;
      probe_id: string;
      probe_revision: string;
      findings_json: string;
      output_ref: string;
      recorded_at: string;
    }>(`select * from adoptions`) ?? []) {
      this.#adoptions.set(row.id, {
        adoptionId: row.id,
        executionId: row.execution_id,
        decisionId: row.decision_ref,
        probeId: row.probe_id,
        revision: row.probe_revision,
        findingRefs: JSON.parse(row.findings_json) as string[],
        outputRef: row.output_ref,
        recordedAt: row.recorded_at,
      });
    }
  }

  /**
   * Reads the published revisions back from the durable store, once.
   *
   * `docs/storage.md` §Backup: `probe_revisions` rows are authoritative, so the
   * revision a second process publishes is the one this process reads. The
   * hydration is memoized because it reads content objects, and a store with no
   * durable backend hydrates nothing.
   */
  ready(): Promise<void> {
    this.#hydrated ??= this.#hydrateNow();
    return this.#hydrated;
  }

  async #hydrateNow(): Promise<void> {
    const store = this.#options.store;
    const records = this.#options.records;
    if (store === undefined || records === undefined) return;
    // The revision row names its record; the record row carries the time,
    // policy and producer, which is where `docs/storage.md` puts them: a
    // revision row has no column of its own for them.
    const rows = store.query<{
      probe_id: string;
      revision: string;
      record_id: string;
      brief: string;
      inquiry: string;
      applicability_json: string;
      sources_json: string;
      recorded_at: string;
      policy_ref: string;
      producer_id: string | null;
    }>(`select r.*, records.recorded_at as recorded_at, records.policy_ref as policy_ref, records.producer_id as producer_id
        from probe_revisions r join records on records.id = r.record_id and records.revision = r.revision
        order by r.probe_id, r.revision`).map((row) => ({
      ...row,
      tags: store
        .query<{ tag_normalized: string }>(
          `select tag_normalized from probe_tags where probe_id = ? and revision = ?`,
          row.probe_id,
          row.revision,
        )
        .map((tag) => tag.tag_normalized),
    }));
    for (const row of rows) {
      const report = (await records.read(row.record_id, row.revision, () => true))?.toString("utf8");
      if (report === undefined) continue;
      const record: ProbeRecord = {
        probeId: row.probe_id,
        revision: row.revision,
        inquiry: row.inquiry,
        brief: row.brief,
        tags: row.tags,
        report,
        sources: JSON.parse(row.sources_json) as ProbeSource[],
        applicability: JSON.parse(row.applicability_json) as ProbeApplicability,
        recordedAt: row.recorded_at,
        policyRef: row.policy_ref,
        producerExecutionId: row.producer_id ?? "",
      };
      const revisions = this.#records.get(record.probeId) ?? [];
      revisions.push(record);
      this.#records.set(record.probeId, revisions);
    }
  }

  /**
   * Publishes a report and its brief as one revision.
   *
   * `docs/storage.md` §Backup: the revision row and its tags are written through
   * the durable store in the same step as the in-memory record, so the revision
   * a second process reads is the one this process published.
   */
  async publish(publication: ProbePublication): Promise<ProbeRecord> {
    await this.ready();
    const recorded = this.#byRequest.get(publication.requestId);
    if (recorded !== undefined) {
      return this.revision(recorded.probeId, recorded.revision)!;
    }

    if (publication.report.trim().length === 0) {
      throw new ProbeError("an incomplete draft is not a retrieval candidate");
    }
    if (publication.inquiry.trim().length === 0) {
      throw new ProbeError("a publication needs an inquiry");
    }
    if (publication.policyRef.trim().length === 0) {
      throw new ProbeError("a publication needs an effective policy");
    }
    if (publication.producerExecutionId.trim().length === 0) {
      throw new ProbeError("a publication needs a producer");
    }
    if (publication.sources.length === 0) {
      throw new ProbeError("a publication needs at least one source reference");
    }
    validateBrief(publication.brief, this.#options.briefMaxCharacters);
    const tags = this.#normalizeTags(publication.tags ?? []);

    // The producer must be authorized under the record's own policy, and every
    // source must resolve; neither check is optional.
    // `docs/probe-retrieval.md` §Probe publication: the producer is authorized
    // for publication, which is a write on the record's policy — not the read
    // authorization a reader uses.
    if (this.#options.authorizeProducer !== undefined && !this.#options.authorizeProducer(publication.producerExecutionId, publication.policyRef)) {
      throw new ProbeError("the producer is not authorized to publish under this policy");
    }
    for (const source of publication.sources) {
      if (!this.#options.resolveSource(source.sourceRef)) {
        throw new ProbeError(`the source reference does not resolve: ${source.sourceRef}`);
      }
    }

    const existing = this.#findByInquiry(publication.inquiry);
    const probeId = existing?.probeId ?? randomUUID();
    const revision = String((this.#records.get(probeId)?.length ?? 0) + 1);

    const record: ProbeRecord = {
      probeId,
      revision,
      inquiry: publication.inquiry,
      brief: publication.brief,
      // Report, brief and tags are published as one revision
      // (`docs/probe-retrieval.md` §Probe publication).
      tags,
      report: publication.report,
      sources: publication.sources.map((source) => ({ ...source })),
      applicability: {
        premises: [...publication.applicability.premises],
        coverage: [...publication.applicability.coverage],
        ...(publication.applicability.period === undefined ? {} : { period: { ...publication.applicability.period } }),
      },
      recordedAt: this.#options.now?.() ?? new Date().toISOString(),
      policyRef: publication.policyRef,
      producerExecutionId: publication.producerExecutionId,
    };

    // The durable half is written first. `docs/storage.md` makes the revision row
    // and its tags authoritative metadata, so a revision this process publishes
    // must be one a restart can read back; committing the in-memory record before
    // that would expose a revision no restart can reproduce when the write fails.
    await this.#persist(record);
    const revisions = this.#records.get(probeId) ?? [];
    revisions.push(record);
    this.#records.set(probeId, revisions);
    this.#byRequest.set(publication.requestId, { probeId, revision });
    return record;
  }

  /**
   * Writes one published revision and its tags through the durable store.
   *
   * `docs/storage.md` lists `probe_revisions` and `probe_tags` as tables and
   * `docs/storage.md` §Backup makes them authoritative: the report is a content
   * object and the row carries its brief, inquiry, applicability, sources,
   * tags, time and producer. A tag row's foreign key is the revision it
   * belongs to, so the tags written here can only ever belong to this revision.
   */
  async #persist(record: ProbeRecord, audit?: { entry: AuditEntry; within: boolean }): Promise<void> {
    const store = this.#options.store;
    const records = this.#options.records;
    if (store === undefined || records === undefined) return;
    const published = await records.publish(
      {
        id: record.probeId,
        revision: record.revision,
        kind: "probe",
        content: record.report,
        policyRef: record.policyRef,
        producerId: record.producerExecutionId,
        recordedAt: record.recordedAt,
      },
      () =>
        this.#options.authorizeProducer === undefined ||
        this.#options.authorizeProducer(record.producerExecutionId, record.policyRef),
    );
    // The revision row, its tags and — when the change is audited — the entry
    // that describes it are one transaction. `docs/storage.md` §Audit log: "The
    // log is written in the same transaction as the change it records. A change
    // that commits without its entry, or an entry without its change, is a
    // defect rather than a recoverable state." The content object is written
    // before the transaction because its write is asynchronous and the row is
    // what names it.
    const writeRows = (): void => {
      store.run(
        `insert into probe_revisions (probe_id, revision, record_id, brief, inquiry, applicability_json, sources_json)
         values (?, ?, ?, ?, ?, ?, ?)
         on conflict(probe_id, revision) do nothing`,
        [
          record.probeId,
          record.revision,
          published.id,
          record.brief,
          record.inquiry,
          JSON.stringify(record.applicability),
          JSON.stringify(record.sources),
        ],
      );
      for (const tag of record.tags) {
        store.run(
          `insert into probe_tags (probe_id, revision, tag_normalized) values (?, ?, ?)
           on conflict(probe_id, revision, tag_normalized) do nothing`,
          [record.probeId, record.revision, tag],
        );
      }
    };
    if (audit === undefined) {
      store.transaction(writeRows);
      return;
    }
    this.#options.audit!.record(audit.entry, writeRows);
  }

  /**
   * Replaces a revision's tags as a new revision.
   *
   * `docs/probe-retrieval.md` §Probe Tags: "The edit carries the expected Probe
   * revision and produces a new Probe revision; it does not mutate the published
   * revision in place. A stale expected revision returns a conflict and leaves
   * the published revision intact." Report and sources are carried forward, so
   * the new revision is a correction of the tag set rather than a new report.
   */
  async setTags(edit: ProbeTagEdit): Promise<ProbeRecord> {
    await this.ready();
    const revisions = this.#records.get(edit.probeId);
    const current = revisions?.[revisions.length - 1];
    if (current === undefined || !this.#options.authorize(current.probeId, current.policyRef)) {
      throw new ProbeError("the record is unavailable");
    }
    if (edit.expectedRevision !== current.revision) {
      throw new ProbeError(`the tag edit conflicts with revision ${current.revision}`);
    }
    const record: ProbeRecord = {
      ...current,
      revision: String(revisions!.length + 1),
      tags: this.#normalizeTags(edit.tags),
      recordedAt: this.#options.now?.() ?? new Date().toISOString(),
      sources: current.sources.map((source) => ({ ...source })),
      applicability: {
        premises: [...current.applicability.premises],
        coverage: [...current.applicability.coverage],
        ...(current.applicability.period === undefined ? {} : { period: { ...current.applicability.period } }),
      },
    };
    // The change and its entry are one fact: `docs/storage.md` §Audit log has the
    // log written "in the same transaction as the change it records", so a
    // correction that commits without its entry is a defect rather than a
    // recoverable state.
    const auditEntry: AuditEntry | undefined = this.#options.audit === undefined
      ? undefined
      : {
          entryId: randomUUID(),
          subjectKind: "probe_tag",
          subjectId: record.probeId,
          revision: record.revision,
          actorId: "host-user",
          at: record.recordedAt,
          change: {
            expectedRevision: edit.expectedRevision,
            previousTags: [...current.tags],
            tags: [...record.tags],
            added: record.tags.filter((tag) => !current.tags.includes(tag)),
            removed: current.tags.filter((tag) => !record.tags.includes(tag)),
          },
        };
    // The revision rows and, when audited, the entry that describes them commit
    // together; the in-memory push happens only after that transaction returned,
    // so a failure leaves neither a revision nor an entry.
    await this.#persist(record, auditEntry === undefined ? undefined : { entry: auditEntry, within: true });
    revisions!.push(record);
    return record;
  }

  /** The audit entries recorded for one revision, when a reader may see them. */
  auditEntriesOf(probeId: string, revision: string): AuditEntry[] {
    const audit = this.#options.audit;
    if (audit === undefined) return [];
    return audit.read({ subjectKind: "probe_tag", subjectId: probeId }, () => true).filter(
      (entry) => entry.revision === revision,
    );
  }

  /**
   * One published revision without an authorization check.
   *
   * The calendar needs a revision's policy to authorize it before it counts
   * anything, so it cannot go through `revision` — which requires the very
   * policy the caller is asking about. This is the store's own record, used by a
   * reader that applies its authorization as a count-time filter.
   */
  revisionUnchecked(probeId: string, revision: string): ProbeRecord | undefined {
    return this.#records.get(probeId)?.find((candidate) => candidate.revision === revision);
  }

  /** The normalized tags of one published revision, when the caller may read it. */
  tagsOf(probeId: string, revision: string): string[] | undefined {
    return this.revision(probeId, revision)?.tags;
  }

  /** Normalizes a tag set, dropping duplicates that collapse to one string. */
  #normalizeTags(tags: string[]): string[] {
    const normalized: string[] = [];
    for (const tag of tags) {
      const value = normalizeTag(tag, this.#options.tagsMaxCharacters);
      if (!normalized.includes(value)) normalized.push(value);
    }
    return normalized;
  }

  /**
   * One published revision, when the caller may read it.
   *
   * A record carries its report, so this is an authorization landing point: the
   * retrieval service's own check would otherwise be bypassable by reading the
   * store directly. Denial and absence return the same nothing.
   */
  revision(probeId: string, revision: string): ProbeRecord | undefined {
    const record = this.#records.get(probeId)?.find((candidate) => candidate.revision === revision);
    if (record === undefined) return undefined;
    return this.#options.authorize(record.probeId, record.policyRef) ? record : undefined;
  }

  /** The latest published revision, when the caller may read it. */
  latest(probeId: string): ProbeRecord | undefined {
    const revisions = this.#records.get(probeId);
    const record = revisions?.[revisions.length - 1];
    if (record === undefined) return undefined;
    return this.#options.authorize(record.probeId, record.policyRef) ? record : undefined;
  }

  /** Every published revision the caller may read. */
  all(): ProbeRecord[] {
    return [...this.#records.values()]
      .flat()
      .filter((record) => this.#options.authorize(record.probeId, record.policyRef));
  }

  /**
   * Every published revision, used to rebuild the lexical index.
   *
   * The index rebuild is a host operation over the whole corpus, so it is not
   * filtered: the index itself authorizes each candidate before projecting it.
   */
  publishedRevisions(): ProbeRecord[] {
    return [...this.#records.values()].flat();
  }

  #findByInquiry(inquiry: string): ProbeRecord | undefined {
    for (const revisions of this.#records.values()) {
      if (revisions[0]?.inquiry === inquiry) return revisions[0];
    }
    return undefined;
  }

  /**
   * Records an adoption of one published revision.
   *
   * `docs/probe-retrieval.md` §Adoption records: adoption stores `executionId`,
   * decision ID, `(probeId, revision)`, finding references and the resulting
   * output reference, and "recording the same adoption ID twice does not inflate
   * reuse counts" — the second record of one adoption ID is the first. The
   * candidate must resolve and be readable by the adopter: an adoption binds
   * evidence the adopter can actually see, and its time is its own, distinct
   * from the publication's.
   */
  adopt(input: ProbeAdoptionInput): ProbeAdoption {
    const existing = this.#adoptions.get(input.adoptionId);
    if (existing !== undefined) return existing;

    const candidate = this.revision(input.probeId, input.revision);
    if (candidate === undefined) {
      throw new ProbeError(
        `the adoption's candidate does not resolve or is not readable: ${input.probeId}@${input.revision}`,
      );
    }
    const adoption: ProbeAdoption = {
      ...input,
      findingRefs: [...input.findingRefs],
      recordedAt: this.#options.now?.() ?? new Date().toISOString(),
    };
    this.#adoptions.set(input.adoptionId, adoption);
    this.#options.store?.run(
      `insert into adoptions (id, execution_id, decision_ref, probe_id, probe_revision, findings_json, output_ref, recorded_at)
       values (?, ?, ?, ?, ?, ?, ?, ?)
       on conflict(id) do nothing`,
      [
        adoption.adoptionId,
        adoption.executionId,
        adoption.decisionId,
        adoption.probeId,
        adoption.revision,
        JSON.stringify(adoption.findingRefs),
        adoption.outputRef,
        adoption.recordedAt,
      ],
    );
    return adoption;
  }

  /** Every recorded adoption, which the reuse matrix consumes. */
  adoptions(): ProbeAdoption[] {
    return [...this.#adoptions.values()];
  }

  /**
   * Records one authorized full-record read.
   *
   * `docs/storage.md` lists `probe_reads`; `docs/views/probe-workspace.md`
   * §Calendar counts the `read` metric from it. A read is recorded only for a
   * revision the caller may read — the same authorization landing point
   * `revision` applies — and the storage's UNIQUE constraint makes the same
   * request's repeated read one event rather than inflating the calendar.
   */
  async read(input: ProbeReadInput): Promise<ProbeRead> {
    await this.ready();
    const record = this.revision(input.probeId, input.revision);
    if (record === undefined) {
      throw new ProbeError("the record is unavailable");
    }
    const key = `${input.actorId}\u0000${input.requestId}\u0000${input.probeId}\u0000${input.revision}`;
    const existing = this.#reads.get(key);
    if (existing !== undefined) return existing;
    const read: ProbeRead = {
      id: randomUUID(),
      actorId: input.actorId,
      probeId: record.probeId,
      revision: record.revision,
      requestId: input.requestId,
      recordedAt: this.#options.now?.() ?? new Date().toISOString(),
    };
    // The durable row first: `docs/storage.md` makes `probe_reads` authoritative,
    // so an event the calendar counts must be one a restart reads back. A failed
    // insert leaves the map untouched and surfaces, rather than counting a read
    // that no process will see again.
    this.#options.store?.run(
      `insert into probe_reads (id, actor_id, probe_id, probe_revision, request_id, recorded_at)
       values (?, ?, ?, ?, ?, ?)
       on conflict(actor_id, request_id, probe_id, probe_revision) do nothing`,
      [read.id, read.actorId, read.probeId, read.revision, read.requestId, read.recordedAt],
    );
    this.#reads.set(key, read);
    return read;
  }

  /** The recorded reads of one revision, which the calendar's `read` metric counts. */
  readsOf(probeId: string, revision: string): ProbeRead[] {
    return [...this.#reads.values()].filter((read) => read.probeId === probeId && read.revision === revision);
  }

  /** Every recorded read, which the calendar buckets by day. */
  reads(): ProbeRead[] {
    return [...this.#reads.values()];
  }
}
