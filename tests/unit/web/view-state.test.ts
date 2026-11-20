import { describe, expect, it } from "vitest";
import { STATEFUL_VIEW_KINDS, declaresViewState, initialViewState, readViewState } from "../../../app/link/view-state.js";

/**
 * `docs/app-workspace.md` §View identity and navigation: "A domain view declares its own
 * serializable `viewState`". Each of the six view documents declares the payload it owns, and this
 * module is where those declarations become a check.
 *
 * What a validation can get wrong is to accept a payload it only half understood — restoring a
 * view that shows something nobody chose — so the required fields and the "present but malformed"
 * cases are what is checked here rather than the six shapes in full.
 */
describe("declared view state", () => {
  it("knows which kinds declare a state and which do not", () => {
    for (const kind of STATEFUL_VIEW_KINDS) expect(declaresViewState(kind)).toBe(true);
    // A search is a session and a configuration panel a document; neither keeps reading state in
    // the snapshot, so carrying one there would be a second source for it.
    expect(declaresViewState("search")).toBe(false);
    expect(declaresViewState("home")).toBe(false);
    expect(declaresViewState("nonsense")).toBe(false);
  });

  it("accepts a payload the document describes", () => {
    const storage = readViewState("storage", { section: "archive", scrollPx: 0 });
    expect(storage).toEqual({ kind: "valid", state: { section: "archive", scrollPx: 0 } });

    const memory = readViewState("memory", {
      mode: "read", linkDirection: "outgoing", searchTerms: [], outlineCollapsed: false,
    });
    expect(memory.kind).toBe("valid");
  });

  it("names the fields that failed rather than only reporting a refusal", () => {
    // A restored view that says only "invalid" gives the reader nothing to act on.
    const result = readViewState("storage", { scrollPx: 0 });

    expect(result).toEqual({ kind: "invalid", fields: ["section"] });
  });

  it("refuses a required field that is present but of the wrong kind", () => {
    expect(readViewState("storage", { section: "archive", scrollPx: "0" }))
      .toEqual({ kind: "invalid", fields: ["scrollPx"] });
    // An optional field that is present and malformed is still a failure: a selection that cannot
    // be read would restore the view looking at nothing.
    expect(readViewState("probe", {
      calendar: { month: "2026-01", timeZone: "UTC", metric: "read" },
      filters: { tags: [], tagMode: "all" }, listScrollPx: 0,
      matrix: { axis: "probe", collapsed: false },
      selectedProbe: { probeId: "p" },
    })).toEqual({ kind: "invalid", fields: ["selectedProbe"] });
  });

  it("checks each editor target for the identity it needs to address", () => {
    const base = { mode: "edit", scrollTopPx: 0 };

    // A target that validates as a shape but cannot address an object restores an editor with
    // nothing to edit.
    expect(readViewState("editor", { ...base, target: { kind: "memory" } }))
      .toEqual({ kind: "invalid", fields: ["target.documentId"] });
    expect(readViewState("editor", { ...base, target: { kind: "file", hostId: "h" } }))
      .toEqual({ kind: "invalid", fields: ["target.path"] });
    expect(readViewState("editor", { ...base, target: { kind: "about_me" } }).kind).toBe("valid");
  });

  it("refuses a payload that is not an object at all", () => {
    for (const kind of STATEFUL_VIEW_KINDS) {
      expect(readViewState(kind, undefined)).toEqual({ kind: "invalid", fields: ["viewState"] });
      expect(readViewState(kind, [])).toEqual({ kind: "invalid", fields: ["viewState"] });
    }
  });

  it("opens every kind with a state that passes its own check", () => {
    /**
     * The two halves have to agree, or opening a tab produces a tab that fails to restore: the
     * defaults are what a new view carries, and the validators are what a saved one must satisfy.
     */
    for (const kind of STATEFUL_VIEW_KINDS) {
      expect(readViewState(kind, initialViewState(kind, new Date("2026-03-04T05:06:07Z"))), kind).toMatchObject({ kind: "valid" });
    }
  });

  it("refuses a comparison mode whose pair is only half present", () => {
    /**
     * `docs/views/memory-workspace.md` §Revisions and diff compares two revisions; a state that
     * claims the diff mode with one half missing would restore a page that says it is comparing and
     * has nothing to show. The pair is checked together rather than field by field.
     */
    const line = { linkDirection: "outgoing", searchTerms: [], outlineCollapsed: false };

    expect(readViewState("memory", { ...line, mode: "diff", diffBase: "r1" }))
      .toEqual({ kind: "invalid", fields: ["diffBase"] });
    expect(readViewState("memory", { ...line, mode: "diff", diffBase: "r1", revision: "r2" }).kind)
      .toBe("valid");
    // Reading a single revision is not a comparison, so one revision is enough there.
    expect(readViewState("memory", { ...line, mode: "read", revision: "r1" }).kind).toBe("valid");
  });
});
