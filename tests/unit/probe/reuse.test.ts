import { describe, expect, it } from "vitest";
import { ReuseHarness, ReuseError } from "../../../src/probe/reuse.js";

function harness(): ReuseHarness {
  return new ReuseHarness({ authorize: () => true });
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
      unresolvedGaps: ["family member eligibility"],
    });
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

  it("records an adoption with execution identity, decision ID, revision pair and output reference", () => {
    const reuse = harness();
    const recorded = reuse.assess(assessment);

    const adoption = reuse.adopt({
      adoptionId: "adoption-1",
      executionId: "execution-1",
      decisionId: recorded.decisionId,
      probeId: "probe-1",
      revision: "1",
      findings: ["ohara://report/finding-1?revision=1"],
      outputRef: "ohara://report/output-1?revision=1",
    });

    expect(adoption).toMatchObject({
      executionId: "execution-1",
      probeId: "probe-1",
      revision: "1",
      outputRef: "ohara://report/output-1?revision=1",
    });
  });

  it("does not inflate reuse counts when the same adoption ID is recorded twice", () => {
    const reuse = harness();
    const recorded = reuse.assess(assessment);
    const adoption = {
      adoptionId: "adoption-1",
      executionId: "execution-1",
      decisionId: recorded.decisionId,
      probeId: "probe-1",
      revision: "1",
      findings: ["f"],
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
        findings: [],
        outputRef: "r",
      }),
    ).toThrow(ReuseError);
  });
});
