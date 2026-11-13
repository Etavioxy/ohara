import { describe, expect, it } from "vitest";
import { parseReference, formatReference, ReferenceError } from "../../../src/storage/reference.js";

describe("record references", () => {
  it("round-trips a reference", () => {
    const reference = { kind: "probe" as const, id: "probe-1", revision: "7" };

    expect(parseReference(formatReference(reference))).toEqual(reference);
  });

  it("rejects a non-ohara scheme", () => {
    expect(() => parseReference("https://example.com/probe/probe-1?revision=7")).toThrow(ReferenceError);
  });

  it("rejects an unknown record kind", () => {
    expect(() => parseReference("ohara://nonsense/probe-1?revision=7")).toThrow(ReferenceError);
  });

  it("rejects a missing revision", () => {
    expect(() => parseReference("ohara://probe/probe-1")).toThrow(ReferenceError);
  });

  it("rejects an empty id", () => {
    expect(() => parseReference("ohara://probe/?revision=7")).toThrow(ReferenceError);
  });

  it("keeps a native entry revision as session identity plus entry identity", () => {
    const reference = { kind: "session_entry" as const, id: "session-1/entry-9", revision: "session-1:entry-9" };

    expect(parseReference(formatReference(reference))).toEqual(reference);
  });
});
