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
import { LexicalIndex } from "../storage/lexical-index.js";
import { ProbeStore } from "./store.js";
import { RetrievalService } from "./retrieval.js";

export interface ProbeServicesOptions {
  store: ExecutionStore;
  /** Reports whether a principal may read a record under its policy. */
  authorize(probeId: string, policyRef: string): boolean;
  /** Reports whether a source reference resolves; an unresolvable one is rejected. */
  resolveSource?(sourceRef: string): boolean;
  /** The longest brief a publication may carry. */
  briefMaxCharacters?: number;
  /** The clock a publication records; the host supplies one so a test can pin it. */
  now?(): string;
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
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const retrieval = new RetrievalService({
    probes,
    index,
    authorize: options.authorize,
  });
  return { probes, index, retrieval };
}
