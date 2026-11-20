import { describe, expect, it } from "vitest";
import { filterProbeRows, readProbeRow } from "../../../app/link/probe-card.js";

/**
 * `docs/views/probe-workspace.md` §Probe list: "A card whose brief is missing or invalid is
 * shown as unavailable rather than filled with an excerpt, because a keyword hit is not a
 * brief."
 *
 * That is the rule a list can break by being helpful — substituting a title or a search
 * excerpt for the brief — so it is checked here rather than per component.
 */
const record = {
  probeId: "probe-1",
  revision: "r1",
  brief: "Short summary of the finding",
  tags: ["parser", "Rewrite"],
  producerExecutionId: "execution-9",
  recordedAt: "2026-01-02T09:00:00Z",
  lastAdoptedAt: "2026-01-03T09:00:00Z",
  applicability: { premises: ["the parser is deterministic"], coverage: ["ESM input"] },
};

describe("probe cards", () => {
  it("reads a published revision into a card with its brief, tags and applicability", () => {
    const row = readProbeRow(record);

    expect(row?.kind).toBe("card");
    expect(row?.kind === "card" ? row.card : undefined).toMatchObject({
      probeId: "probe-1", revision: "r1", brief: "Short summary of the finding",
      producerExecutionId: "execution-9", lastAdoptedAt: "2026-01-03T09:00:00Z",
    });
    expect(row?.kind === "card" ? row.card.tags : []).toEqual(["parser", "Rewrite"]);
  });

  it("reports a missing or empty brief as unavailable instead of substituting another field", () => {
    const missing = readProbeRow({ ...record, brief: undefined });
    expect(missing).toEqual({
      kind: "unavailable", row: { probeId: "probe-1", revision: "r1", unavailable: "brief_missing" },
    });

    const blank = readProbeRow({ ...record, brief: "   " });
    expect(blank).toEqual({
      kind: "unavailable", row: { probeId: "probe-1", revision: "r1", unavailable: "brief_invalid" },
    });

    // The title and tags are still present; they are not a substitute for the brief.
    expect(readProbeRow({ ...record, brief: undefined, title: "A title" })).toMatchObject({ kind: "unavailable" });
  });

  it("refuses a payload without the identity a row is addressed by", () => {
    expect(readProbeRow({ revision: "r1", brief: "x" })).toBeUndefined();
    expect(readProbeRow({ probeId: "probe-1", brief: "x" })).toBeUndefined();
    expect(readProbeRow("not an object")).toBeUndefined();
  });

  it("drops card-less rows when a selection is active and keeps every row when it is not", () => {
    const available = readProbeRow(record)!;
    const unavailable = readProbeRow({ ...record, probeId: "probe-2", brief: undefined })!;
    const rows = [available, unavailable];

    expect(filterProbeRows(rows, { keys: [], mode: "all" })).toHaveLength(2);
    // A row with no tags cannot satisfy a tag filter, so it is dropped rather than shown.
    expect(filterProbeRows(rows, { keys: ["parser"], mode: "all" })).toHaveLength(1);
    expect(filterProbeRows(rows, { keys: ["absent"], mode: "any" })).toHaveLength(0);
  });
});
