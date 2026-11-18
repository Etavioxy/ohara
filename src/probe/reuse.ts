/**
 * Assesses whether retrieved Probe content can be reused.
 *
 * An assessment records request identity, candidate revisions, outcome,
 * reasons, supported finding references and unresolved gaps. Outcomes are
 * `reuse`, `supplement` or `investigate_new`. The assessment addresses intent,
 * premises, coverage, source changes, evidence, required assurance and access;
 * unknown evidence is a gap, not assumed agreement.
 *
 * A request-specific decision does not globally invalidate a record and does
 * not authorize repeating an external operation.
 */

import { randomUUID } from "node:crypto";
import { ProbeStore } from "./store.js";

export type ReuseOutcome = "reuse" | "supplement" | "investigate_new";

/**
 * What the assessment concluded about one dimension of reuse.
 *
 * `unknown` is a gap, not agreement: a dimension the assessor could not check
 * does not count as satisfied.
 */
export type DimensionVerdict = "satisfied" | "unsatisfied" | "unknown";

/** The seven dimensions an assessment addresses. */
export interface ReuseDimensions {
  intent: DimensionVerdict;
  premises: DimensionVerdict;
  coverage: DimensionVerdict;
  sourceChanges: DimensionVerdict;
  evidence: DimensionVerdict;
  requiredAssurance: DimensionVerdict;
  access: DimensionVerdict;
}

const DIMENSIONS: readonly (keyof ReuseDimensions)[] = [
  "intent",
  "premises",
  "coverage",
  "sourceChanges",
  "evidence",
  "requiredAssurance",
  "access",
];

export interface ReuseAssessmentInput {
  queryId: string;
  candidates: { probeId: string; revision: string }[];
  outcome: ReuseOutcome;
  reasons: string;
  supportedFindings: string[];
  unresolvedGaps: string[];
  /** The seven dimensions; a missing dimension is treated as `unknown`. */
  dimensions?: Partial<ReuseDimensions>;
}

export interface ReuseAssessment extends ReuseAssessmentInput {
  decisionId: string;
}

export interface AdoptionInput {
  adoptionId: string;
  executionId: string;
  decisionId: string;
  probeId: string;
  revision: string;
  findingRefs: string[];
  outputRef: string;
}

export interface Adoption extends AdoptionInput {}

export interface ReuseHarnessOptions {
  authorize(probeId: string, revision: string): boolean;
  /** The Probe store the adoption is recorded in, with its candidate check and own time. */
  probes: ProbeStore;
}

export class ReuseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReuseError";
  }
}

export class ReuseHarness {
  readonly #options: ReuseHarnessOptions;
  readonly #assessments = new Map<string, ReuseAssessment>();

  constructor(options: ReuseHarnessOptions) {
    this.#options = options;
  }

  /**
   * Whether a finding reference names one of the assessed candidates.
   *
   * A finding is published as part of a Probe revision, so its reference carries
   * that revision's identity: `ohara://probe/<id>?revision=<n>`. A reference with
   * any other shape belongs to some other subject and cannot be a finding of these
   * candidates.
   */
  #referencesACandidate(reference: string, candidates: { probeId: string; revision: string }[]): boolean {
    const match = /^ohara:\/\/probe\/([^?#]+)\?revision=([^#&]+)/.exec(reference);
    if (match === null) return false;
    const probeId = decodeURIComponent(match[1]!);
    const revision = decodeURIComponent(match[2]!);
    return candidates.some((candidate) => candidate.probeId === probeId && candidate.revision === revision);
  }

  /** Records a structured assessment; the harness requires its shape, not its truth. */
  assess(input: ReuseAssessmentInput): ReuseAssessment {
    for (const candidate of input.candidates) {
      if (!this.#options.authorize(candidate.probeId, candidate.revision)) {
        throw new ReuseError("a candidate is no longer readable");
      }
    }

    if (input.outcome === "reuse" && input.supportedFindings.length === 0) {
      throw new ReuseError("reuse names the supported findings it adopts");
    }
    if (input.outcome === "supplement") {
      if (input.unresolvedGaps.length === 0) {
        throw new ReuseError("supplement identifies the missing questions to investigate");
      }
      if (input.supportedFindings.length === 0) {
        throw new ReuseError("supplement does not discard the supported findings");
      }
    }
    if (input.outcome === "investigate_new" && input.reasons.trim().length === 0) {
      throw new ReuseError("investigate_new explains why the candidates do not support the request");
    }

    // `docs/probe-retrieval.md` §Reuse Decision Harness: the assessment records
    // "supported finding references". The document does not fix a reference
    // grammar — a finding belongs to whatever publication its domain names — so the
    // harness checks that a reference is present rather than inventing a shape. An
    // empty or blank entry is a missing reference, which is what it can refuse.
    for (const reference of input.supportedFindings) {
      if (reference.trim().length === 0) {
        throw new ReuseError("a supported finding reference cannot be empty");
      }
    }

    // `docs/probe-retrieval.md` §Reuse Decision Harness: "The assessment addresses
    // intent, premises, coverage, source changes, evidence, required assurance and
    // access. Unknown evidence is a gap, not assumed agreement." So an omitted
    // dimension is unknown, not absent: a missing one cannot count as satisfied,
    // and it appears among the unresolved gaps exactly as an explicit `unknown`
    // does.
    const gaps = [...input.unresolvedGaps];
    for (const dimension of DIMENSIONS) {
      if (input.dimensions?.[dimension] !== "satisfied" && !gaps.includes(dimension)) {
        gaps.push(dimension);
      }
    }

    const assessment: ReuseAssessment = {
      ...input,
      unresolvedGaps: gaps,
      decisionId: randomUUID(),
    };
    this.#assessments.set(assessment.decisionId, assessment);
    return assessment;
  }

  /**
   * Binds an assessment to a produced output.
   *
   * The adoption is recorded in the Probe store, which checks that the
   * candidate resolves and is readable and gives the adoption its own time;
   * recording the same adoption ID twice does not inflate reuse counts.
   */
  adopt(input: AdoptionInput): Adoption {
    if (!this.#assessments.has(input.decisionId)) {
      throw new ReuseError(`unknown decision: ${input.decisionId}`);
    }
    return this.#options.probes.adopt({
      adoptionId: input.adoptionId,
      executionId: input.executionId,
      decisionId: input.decisionId,
      probeId: input.probeId,
      revision: input.revision,
      findingRefs: input.findingRefs,
      outputRef: input.outputRef,
    });
  }

  assessments(): ReuseAssessment[] {
    return [...this.#assessments.values()];
  }

  adoptions(): Adoption[] {
    return this.#options.probes.adoptions().map((adoption) => ({
      ...adoption,
    }));
  }
}
