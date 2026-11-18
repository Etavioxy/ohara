import { describe, expect, it } from "vitest";
import { ProbeStore } from "../../../src/probe/store.js";
import { ReuseHarness, ReuseError } from "../../../src/probe/reuse.js";

function harness(): ReuseHarness {
  return new ReuseHarness({
    authorize: () => true,
    probes: new ProbeStore({ authorize: () => true, briefMaxCharacters: 200, resolveSource: () => true }),
  });
}

const assessment = {
  queryId: "query-1",
  candidates: [{ probeId: "probe-1", revision: "1" }],
  outcome: "supplement" as const,
  reasons: "the earlier analysis covers the applicant but not accompanying family members",
  supportedFindings: ["ohara://report/finding-1?revision=1"],
  unresolvedGaps: ["family member eligibility"],
};

describe("ReuseHarness", () => {
  it("records request identity, candidate revisions, outcome, reasons and gaps", () => {
    const reuse = harness();

    const recorded = reuse.assess(assessment);

    expect(recorded).toMatchObject({
      queryId: "query-1",
      outcome: "supplement",
      supportedFindings: ["ohara://report/finding-1?revision=1"],
    });
    // The assessor named no dimension, so every one of the seven is unknown and
    // appears as a gap beside the one it named: "Unknown evidence is a gap, not
    // assumed agreement."
    expect(recorded.unresolvedGaps).toEqual(
      expect.arrayContaining([
        "family member eligibility",
        "intent",
        "premises",
        "coverage",
        "sourceChanges",
        "evidence",
        "requiredAssurance",
        "access",
      ]),
    );
  });

  it("requires reuse to name the supported findings it adopts", () => {
    const reuse = harness();

    expect(() =>
      reuse.assess({ ...assessment, outcome: "reuse", supportedFindings: [] }),
    ).toThrow(ReuseError);
  });

  it("requires supplement to name the missing questions without discarding supported findings", () => {
    const reuse = harness();

    expect(() => reuse.assess({ ...assessment, outcome: "supplement", unresolvedGaps: [] })).toThrow(ReuseError);
    expect(() => reuse.assess({ ...assessment, outcome: "supplement", supportedFindings: [] })).toThrow(ReuseError);
  });

  it("requires investigate_new to explain why the candidates do not support the request", () => {
    const reuse = harness();

    expect(() =>
      reuse.assess({ ...assessment, outcome: "investigate_new", reasons: "" }),
    ).toThrow(ReuseError);
  });

  it("treats unknown evidence as a gap rather than assumed agreement", () => {
    const reuse = harness();

    const recorded = reuse.assess({ ...assessment, dimensions: { evidence: "unknown" } });

    expect(recorded.unresolvedGaps).toContain("evidence");
  });

  it("treats every unknown dimension as a gap, not just evidence", () => {
    const reuse = harness();

    const recorded = reuse.assess({
      ...assessment,
      dimensions: { intent: "unknown", access: "unknown", evidence: "satisfied" },
    });

    expect(recorded.unresolvedGaps).toEqual(expect.arrayContaining(["intent", "access"]));
    // `satisfied` is the only verdict that is not a gap; every other verdict —
    // `unknown`, `unsatisfied`, or the dimension omitted entirely — is one.
    expect(recorded.unresolvedGaps).not.toContain("evidence");
  });

  it("does not globally invalidate a record for one request", () => {
    const reuse = harness();
    reuse.assess({ ...assessment, outcome: "investigate_new", reasons: "the premises do not hold" });

    const other = reuse.assess({ ...assessment, queryId: "query-2", outcome: "reuse", supportedFindings: ["f"] });

    expect(other.outcome).toBe("reuse");
  });

  it("does not authorize repeating an external operation", () => {
    const reuse = harness();

    const recorded = reuse.assess(assessment);

    // The assessment carries no field that could be read as permission to repeat
    // the external operation the record came from.
    const fields = Object.keys(recorded);
    expect(fields).not.toContain("authorizesExternalOperation");
    expect(fields).not.toContain("permitsExternalOperation");
    expect(fields).not.toContain("reusePermitted");
  });

  it("records an adoption with execution identity, decision ID, revision pair and output reference", async () => {
    // The adoption binds a readable candidate, so the store publishes one first.
    const probes = new ProbeStore({ authorize: () => true, briefMaxCharacters: 200, resolveSource: () => true });
    const record = await probes.publish({
      requestId: "publish-1",
      inquiry: "which visa route admits a family",
      brief: "The family route admits dependants when the sponsor holds a long-stay permit.",
      report: "## Findings\n\nThe family route admits dependants.",
      sources: [{ sourceRef: "ohara://material/gov-page?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
      applicability: { premises: ["the sponsor holds a long-stay permit"], coverage: ["dependants"] },
      producerExecutionId: "execution-1",
      policyRef: "ohara://policy/probe?revision=1",
    });
    const reuse = new ReuseHarness({ authorize: () => true, probes });
    const recorded = reuse.assess({
      ...assessment,
      candidates: [{ probeId: record.probeId, revision: record.revision }],
    });

    const adoption = reuse.adopt({
      adoptionId: "adoption-1",
      executionId: "execution-1",
      decisionId: recorded.decisionId,
      probeId: record.probeId,
      revision: record.revision,
      findingRefs: ["ohara://report/finding-1?revision=1"],
      outputRef: "ohara://report/output-1?revision=1",
    });

    expect(adoption).toMatchObject({
      executionId: "execution-1",
      decisionId: recorded.decisionId,
      probeId: record.probeId,
      revision: record.revision,
      outputRef: "ohara://report/output-1?revision=1",
      recordedAt: expect.any(String),
    });
  });

  it("does not inflate reuse counts when the same adoption ID is recorded twice", async () => {
    const probes = new ProbeStore({ authorize: () => true, briefMaxCharacters: 200, resolveSource: () => true });
    const record = await probes.publish({
      requestId: "publish-1",
      inquiry: "which visa route admits a family",
      brief: "The family route admits dependants when the sponsor holds a long-stay permit.",
      report: "## Findings\n\nThe family route admits dependants.",
      sources: [{ sourceRef: "ohara://material/gov-page?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
      applicability: { premises: ["the sponsor holds a long-stay permit"], coverage: ["dependants"] },
      producerExecutionId: "execution-1",
      policyRef: "ohara://policy/probe?revision=1",
    });
    const reuse = new ReuseHarness({ authorize: () => true, probes });
    const recorded = reuse.assess({
      ...assessment,
      candidates: [{ probeId: record.probeId, revision: record.revision }],
    });
    const adoption = {
      adoptionId: "adoption-1",
      executionId: "execution-1",
      decisionId: recorded.decisionId,
      probeId: record.probeId,
      revision: record.revision,
      findingRefs: ["f"],
      outputRef: "ohara://report/output-1?revision=1",
    };

    reuse.adopt(adoption);
    reuse.adopt(adoption);

    expect(reuse.adoptions()).toHaveLength(1);
  });

  it("keeps a search appearance and a full read distinct from adoption", () => {
    const reuse = harness();
    reuse.assess(assessment);

    expect(reuse.adoptions()).toHaveLength(0);
  });

  it("rejects an adoption whose decision was never recorded", () => {
    const reuse = harness();

    expect(() =>
      reuse.adopt({
        adoptionId: "adoption-1",
        executionId: "execution-1",
        decisionId: "absent",
        probeId: "probe-1",
        revision: "1",
        findingRefs: [],
        outputRef: "r",
      }),
    ).toThrow(ReuseError);
  });
});

describe("ReuseHarness finding references", () => {
  it("refuses a supported finding that is present but empty", () => {
    // `docs/probe-retrieval.md` §Reuse Decision Harness: the assessment records
    // "supported finding references". The document fixes no reference grammar, so
    // the harness can only refuse a missing one: an empty or blank entry is a claim
    // that a finding was adopted with nothing naming it.
    const reuse = harness();

    expect(() =>
      reuse.assess({ ...assessment, supportedFindings: ["   "] }),
    ).toThrow(/cannot be empty/);
  });

  it("accepts a finding reference the candidate reports", async () => {
    const probes = new ProbeStore({ authorize: () => true, briefMaxCharacters: 200, resolveSource: () => true });
    const reuse = new ReuseHarness({ authorize: () => true, probes });
    const first = await probes.publish({
      requestId: "publish-1",
      inquiry: "which visa route admits a family",
      brief: "The family route admits dependants.",
      report: "## Findings\n\nThe family route admits dependants.",
      sources: [{ sourceRef: "ohara://material/gov?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
      applicability: { premises: [], coverage: [] },
      producerExecutionId: "execution-1",
      policyRef: "ohara://policy/probe?revision=1",
    });

    // Any non-empty reference passes: the harness does not dictate where a
    // finding lives, only that one is named.
    const recorded = reuse.assess({
      ...assessment,
      candidates: [{ probeId: first.probeId, revision: first.revision }],
      supportedFindings: ["ohara://report/finding-1?revision=1"],
    });

    expect(recorded.supportedFindings).toHaveLength(1);
  });
});
