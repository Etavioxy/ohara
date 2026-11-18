/**
 * Builds the Probe services over one database.
 *
 * The store, the lexical index and the retrieval service are one unit: a record
 * published through the store is findable through the retrieval service, and the
 * index is derived from the store rather than maintained beside it. Building them
 * together is what keeps that true — a caller that constructed them separately
 * could point the index at a different database.
 */

import type { ExecutionStore } from "../storage/execution-store.js";
import type { RecordService } from "../storage/records.js";
import type { AuditLog } from "../storage/audit-log.js";
import { LexicalIndex } from "../storage/lexical-index.js";
import { ProbeStore } from "./store.js";
import { RetrievalService } from "./retrieval.js";

export interface ProbeServicesOptions {
  store: ExecutionStore;
  /** Reports whether a principal may read a record under its policy. */
  authorize(probeId: string, policyRef: string): boolean;
  /** Reports whether a source reference resolves; an unresolvable one is rejected. */
  resolveSource?(sourceRef: string): boolean;
  /**
   * Authorizes the producer to publish under the record's policy.
   *
   * `docs/probe-retrieval.md` §Probe publication: the producer holds authority to
   * publish. This is not the read authorization the surface uses, and a reader
   * that can read a Probe is not thereby able to publish one.
   */
  authorizeProducer?(producerExecutionId: string, policyRef: string): boolean;
  /** The longest brief a publication may carry. */
  briefMaxCharacters?: number;
  /** The clock a publication records; the host supplies one so a test can pin it. */
  now?(): string;
  /**
   * The durable store adoption records are written through. The database the
   * Probe publication rows already live in is the one the adoption records
   * belong in, so the host passes it rather than constructing a second one.
   */
  durableStore?: ExecutionStore;
  /**
   * The record service published revisions are written through.
   *
   * A Probe revision is authoritative metadata whose report is a content
   * object, so the store that keeps the revisions and the objects that keep
   * their reports arrive together. Absent only where nothing survives the
   * process.
   */
  records?: RecordService;
  /**
   * The audit log a tag correction is recorded in.
   *
   * `docs/storage.md` §Audit log makes `probe_tag` a subject kind and requires the
   * entry to commit with the change, so the log travels with the store that
   * performs the change.
   */
  audit?: AuditLog;
}

export interface ProbeServices {
  probes: ProbeStore;
  index: LexicalIndex;
  retrieval: RetrievalService;
}

export function buildProbeServices(options: ProbeServicesOptions): ProbeServices {
  const index = new LexicalIndex(options.store);
  const probes = new ProbeStore({
    authorize: options.authorize,
    briefMaxCharacters: options.briefMaxCharacters ?? 200,
    // A host that cannot resolve a source still publishes: the reference is
    // recorded, and the retrieval service reports it as unavailable rather than
    // inventing a substitute.
    resolveSource: options.resolveSource ?? (() => true),
    ...(options.authorizeProducer === undefined ? {} : { authorizeProducer: options.authorizeProducer }),
    ...(options.now === undefined ? {} : { now: options.now }),
    // The adoption records are authoritative metadata: they are written
    // through the durable store, so a restart keeps the reuse matrix's
    // evidence.
    ...(options.durableStore === undefined ? {} : { store: options.durableStore }),
    // The revision rows and their tags go through the same durable store, so a
    // restart reads back the revisions this process published.
    ...(options.records === undefined ? {} : { records: options.records }),
    ...(options.audit === undefined ? {} : { audit: options.audit }),
  });
  const retrieval = new RetrievalService({
    probes,
    index,
    authorize: options.authorize,
  });
  return { probes, index, retrieval };
}
