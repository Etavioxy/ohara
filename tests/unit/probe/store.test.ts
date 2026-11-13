import { describe, expect, it } from "vitest";
import { ProbeStore, ProbeError } from "../../../src/probe/store.js";

function store(): ProbeStore {
  return new ProbeStore({ authorize: () => true, briefMaxCharacters: 200, resolveSource: () => true });
}

const publication = {
  requestId: "publish-1",
  inquiry: "which visa route admits a family",
  brief: "The family route admits dependants when the sponsor holds a long-stay permit.",
  report: "## Findings\n\nThe family route admits dependants.",
  sources: [{ sourceRef: "ohara://material/gov-page?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
  applicability: { premises: ["the sponsor holds a long-stay permit"], coverage: ["dependants"] },
  producerExecutionId: "execution-1",
  policyRef: "ohara://policy/probe?revision=1",
};

describe("ProbeStore publication", () => {
  it("publishes a report and its brief as one revision", () => {
    const probes = store();

    const record = probes.publish(publication);

    expect(record.probeId).toBeDefined();
    expect(record.revision).toBe("1");
    expect(record.brief).toBe(publication.brief);
  });

  it("rejects a brief that is not one sentence", () => {
    const probes = store();

    expect(() => probes.publish({ ...publication, brief: "First sentence. Second sentence." })).toThrow(ProbeError);
  });

  it("rejects a brief with a line break or a leading list marker", () => {
    const probes = store();

    expect(() => probes.publish({ ...publication, brief: "line one\nline two." })).toThrow(ProbeError);
    expect(() => probes.publish({ ...publication, brief: "- a list item." })).toThrow(ProbeError);
  });

  it("rejects a brief containing a colon, semicolon or Markdown link", () => {
    const probes = store();

    expect(() => probes.publish({ ...publication, brief: "It says: this." })).toThrow(ProbeError);
    expect(() => probes.publish({ ...publication, brief: "One; two." })).toThrow(ProbeError);
    expect(() => probes.publish({ ...publication, brief: "See [the page](https://example.com)." })).toThrow(ProbeError);
  });

  it("rejects a brief longer than the configured maximum rather than truncating it", () => {
    const probes = new ProbeStore({ authorize: () => true, briefMaxCharacters: 10, resolveSource: () => true });

    expect(() => probes.publish(publication)).toThrow(/length/);
  });

  it("rejects an unresolvable source reference", () => {
    const probes = new ProbeStore({
      authorize: () => true,
      briefMaxCharacters: 200,
      resolveSource: () => false,
    });

    expect(() => probes.publish(publication)).toThrow(/source/);
  });

  it("creates a new revision for a correction rather than changing adopted evidence", () => {
    const probes = store();
    const first = probes.publish(publication);

    const second = probes.publish({ ...publication, requestId: "publish-2", report: "## Corrected\n\nNew finding." });

    expect(second.probeId).toBe(first.probeId);
    expect(second.revision).toBe("2");
    expect(probes.revision(first.probeId, "1")?.report).toContain("family route admits dependants");
  });

  it("keeps missing verification time absent rather than inferring it", () => {
    const probes = store();

    const record = probes.publish(publication);

    expect(record.sources[0]?.verifiedAt).toBeUndefined();
    expect(record.recordedAt).toBeDefined();
  });

  it("does not treat an incomplete draft as a retrieval candidate", () => {
    const probes = store();

    expect(() => probes.publish({ ...publication, report: "" })).toThrow(ProbeError);
  });
});
