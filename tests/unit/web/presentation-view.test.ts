import { describe, expect, it } from "vitest";
import { readPresentation } from "../../../app/link/presentation-view.js";

/**
 * `docs/presentation-harness.md` §Capability declarations: "Column/item IDs must be unique,
 * cells must name declared columns, and intervals cannot end before they start." And: a
 * missing interval endpoint "is rendered open-ended, not invented."
 *
 * Those are the rules a client can break by being lenient — a cell silently dropped, an
 * end time invented, a payload rendered as an approximation — so they are checked here
 * rather than per component.
 */
const report = { title: "Findings", markdown: "# Findings\n\nText.", evidence: [{ ref: "ohara://record/1", label: "Record" }] };

describe("presentation payloads", () => {
  it("reads a report payload and keeps its evidence", () => {
    const model = readPresentation({ capabilityId: "report", revision: "r1", payload: report, actionIds: ["open_source"] });

    expect(model).toMatchObject({ kind: "report", title: "Findings", revision: "r1" });
    expect(model?.kind === "report" ? model.evidence : []).toHaveLength(1);
    // A declared action becomes an entry with the effect the built-in id names.
    expect(model?.actions).toEqual([{ id: "open_source", label: "Open source", effect: "inspect" }]);
  });

  it("refuses a comparison whose cell names a column the payload did not declare", () => {
    const payload = {
      title: "Compare",
      columns: [{ id: "a", label: "A" }],
      rows: [{ id: "row-1", label: "One", cells: { a: "x", undeclared: "y" } }],
    };

    // The cell has nowhere to render, so the payload is rejected rather than losing it.
    expect(readPresentation({ capabilityId: "comparison", revision: "r1", payload })).toBeUndefined();
  });

  it("refuses duplicate column and item identities", () => {
    const duplicateColumns = {
      title: "Compare",
      columns: [{ id: "a", label: "A" }, { id: "a", label: "Again" }],
      rows: [],
    };
    expect(readPresentation({ capabilityId: "comparison", revision: "r1", payload: duplicateColumns })).toBeUndefined();

    const duplicateItems = {
      title: "Timeline",
      items: [
        { id: "i", label: "One", start: "2026-01-02T00:00:00Z", evidence: [] },
        { id: "i", label: "Two", start: "2026-01-03T00:00:00Z", evidence: [] },
      ],
    };
    expect(readPresentation({ capabilityId: "timeline", revision: "r1", payload: duplicateItems })).toBeUndefined();
  });

  it("keeps a missing end open-ended and refuses an interval that ends before it starts", () => {
    const open = {
      title: "Timeline",
      items: [{ id: "i", label: "One", start: "2026-01-02T00:00:00Z", evidence: [] }],
    };
    const model = readPresentation({ capabilityId: "timeline", revision: "r1", payload: open });
    expect(model?.kind === "timeline" ? model.items[0] : undefined).not.toHaveProperty("end");

    const backwards = {
      title: "Timeline",
      items: [{ id: "i", label: "One", start: "2026-01-03T00:00:00Z", end: "2026-01-02T00:00:00Z", evidence: [] }],
    };
    expect(readPresentation({ capabilityId: "timeline", revision: "r1", payload: backwards })).toBeUndefined();
  });

  it("reports a capability this client has no renderer for instead of approximating it", () => {
    // `reuse_heatmap` is declared, but no trusted renderer exists for it here; showing a
    // table of its raw data would be presenting a shape the contract did not define.
    expect(readPresentation({ capabilityId: "reuse_heatmap", revision: "r1", payload: { title: "Reuse" } })).toBeUndefined();
    expect(readPresentation({ capabilityId: "report", revision: "r1", payload: { title: "No body" } })).toBeUndefined();
    expect(readPresentation({ capabilityId: "report", revision: "r1", payload: "not an object" })).toBeUndefined();
  });

  it("drops an action id the client does not implement rather than inventing a label", () => {
    const model = readPresentation({ capabilityId: "report", revision: "r1", payload: report, actionIds: ["open_source", "unknown"] });

    expect(model?.actions.map((action) => action.id)).toEqual(["open_source"]);
  });
});
