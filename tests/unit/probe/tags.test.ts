import { describe, expect, it } from "vitest";
import { normalizeTag, ProbeError, ProbeStore } from "../../../src/probe/store.js";

/**
 * `docs/probe-retrieval.md` §Probe Tags: normalization "runs before comparison
 * and storage: NFKC, trim, collapse internal whitespace runs to one space, then
 * lowercase. Empty tags and tags exceeding the configured length bound are
 * rejected rather than truncated"; tags "are published as one revision" with the
 * report and brief; a user edit "carries the expected Probe revision and
 * produces a new Probe revision ... A stale expected revision returns a conflict
 * and leaves the published revision intact."
 */

const publication = {
  requestId: "publish-1",
  inquiry: "which visa route admits a family",
  brief: "The family route admits dependants when the sponsor holds a long-stay permit.",
  report: "## Findings\n\nThe family route admits dependants.",
  tags: ["Family Route", " visa\troute "],
  sources: [{ sourceRef: "ohara://material/gov-page?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
  applicability: { premises: ["the sponsor holds a long-stay permit"], coverage: ["dependants"] },
  producerExecutionId: "execution-1",
  policyRef: "ohara://policy/probe?revision=1",
};

function store(tagsMaxCharacters = 40): ProbeStore {
  return new ProbeStore({ authorize: () => true, briefMaxCharacters: 200, tagsMaxCharacters, resolveSource: () => true });
}

describe("Probe tag normalization", () => {
  it("applies NFKC, trims, collapses whitespace and lowercases", () => {
    // Full-width letters are the NFKC case; the tab is the whitespace run.
    expect(normalizeTag("  ＶＩＳＡ　 Route  ")).toBe("visa route");
  });

  it("rejects an empty tag and one exceeding the configured bound", () => {
    expect(() => normalizeTag("   ", 40)).toThrow(ProbeError);
    expect(() => normalizeTag("a".repeat(41), 40)).toThrow(ProbeError);
  });
});

describe("Probe tags at publication", () => {
  it("stores the published tags under the same revision as report and brief", async () => {
    const probes = store();

    const record = await probes.publish(publication);

    // Two tags normalizing to the same string are the same tag.
    expect(record.tags).toEqual(["family route", "visa route"]);
    expect(record.revision).toBe("1");
    expect(probes.tagsOf(record.probeId, record.revision)).toEqual(["family route", "visa route"]);
  });
});

describe("Probe tag editing", () => {
  it("creates a new revision when a user corrects the tags", async () => {
    const probes = store();
    const first = await probes.publish(publication);

    const corrected = await probes.setTags({
      requestId: "edit-1",
      probeId: first.probeId,
      expectedRevision: first.revision,
      tags: ["Family Route"],
    });

    // The edit produces a new revision; the published one keeps its tags.
    expect(corrected.revision).toBe("2");
    expect(corrected.tags).toEqual(["family route"]);
    expect(probes.revision(first.probeId, "1")?.tags).toEqual(["family route", "visa route"]);
  });

  it("returns a conflict and leaves the published revision intact when the expected revision is stale", async () => {
    const probes = store();
    const first = await probes.publish(publication);
    await probes.setTags({ requestId: "edit-1", probeId: first.probeId, expectedRevision: first.revision, tags: ["visa route"] });

    // The second edit still expects revision 1, which the first edit superseded.
    await expect(
      probes.setTags({ requestId: "edit-2", probeId: first.probeId, expectedRevision: "1", tags: ["other"] }),
    ).rejects.toThrow(/conflict/);
    expect(probes.latest(first.probeId)?.tags).toEqual(["visa route"]);
  });
});
