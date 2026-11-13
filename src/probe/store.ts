/**
 * Publishes and reads Probe records.
 *
 * Publication validates required fields, a one-sentence brief, resolvable
 * source references and producer authority. Report and brief are published as
 * one revision; a later correction creates a new revision rather than silently
 * changing already adopted evidence.
 *
 * A brief's boundary is defined mechanically, because "one sentence" is
 * otherwise unjudgeable.
 */

import { randomUUID } from "node:crypto";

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
  sources: ProbeSource[];
  applicability: ProbeApplicability;
  producerExecutionId: string;
  policyRef: string;
}

export interface ProbeStoreOptions {
  /** Authorizes the producer to publish under the record's policy. */
  authorize(producerExecutionId: string, policyRef: string): boolean;
  briefMaxCharacters: number;
  /** Reports whether a source reference resolves; an unresolvable one is rejected. */
  resolveSource(sourceRef: string): boolean;
  now?(): string;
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

export class ProbeStore {
  readonly #options: ProbeStoreOptions;
  readonly #records = new Map<string, ProbeRecord[]>();
  readonly #byRequest = new Map<string, { probeId: string; revision: string }>();

  constructor(options: ProbeStoreOptions) {
    this.#options = options;
  }

  /** Publishes a report and its brief as one revision. */
  publish(publication: ProbePublication): ProbeRecord {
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

    // The producer must be authorized under the record's own policy, and every
    // source must resolve; neither check is optional.
    if (!this.#options.authorize(publication.producerExecutionId, publication.policyRef)) {
      throw new ProbeError("the producer is not authorized to publish under this policy");
    }
    for (const source of publication.sources) {
      if (!this.#options.resolveSource(source.sourceRef)) {
        throw new ProbeError(`the source reference does not resolve: `);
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

    const revisions = this.#records.get(probeId) ?? [];
    revisions.push(record);
    this.#records.set(probeId, revisions);
    this.#byRequest.set(publication.requestId, { probeId, revision });
    return record;
  }

  revision(probeId: string, revision: string): ProbeRecord | undefined {
    return this.#records.get(probeId)?.find((record) => record.revision === revision);
  }

  latest(probeId: string): ProbeRecord | undefined {
    const revisions = this.#records.get(probeId);
    return revisions?.[revisions.length - 1];
  }

  all(): ProbeRecord[] {
    return [...this.#records.values()].flat();
  }

  /** Every published revision, used to rebuild the lexical index. */
  publishedRevisions(): ProbeRecord[] {
    return this.all();
  }

  #findByInquiry(inquiry: string): ProbeRecord | undefined {
    for (const revisions of this.#records.values()) {
      if (revisions[0]?.inquiry === inquiry) return revisions[0];
    }
    return undefined;
  }
}
