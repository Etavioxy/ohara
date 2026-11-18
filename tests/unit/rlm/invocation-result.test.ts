import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseRecordReference, readInvocationResult } from "../../../src/rlm/invocation-result.js";
import type { InvocationResult } from "../../../src/rlm/runtime.js";

/**
 * `docs/rlm-runtime.md` §Invocation Interface: reconciliation "delivers a
 * persisted result to the reconstructed caller as ordinary follow-up input."
 * The payload is published as a record when the invocation settles, so reading
 * it back is what makes an adopted row carry the result rather than an empty
 * completion.
 */

function settledResult(overrides: Partial<InvocationResult> = {}): InvocationResult {
  return {
    invocationId: "invocation-1",
    outcome: "completed",
    probeRecordRefs: [],
    unresolved: [],
    ...overrides,
  };
}

function locatorSource(locators: Map<string, string>) {
  return {
    readRecordLocator(id: string, revision: string): string | undefined {
      return locators.get(`${id}@${revision}`);
    },
  };
}

describe("parseRecordReference", () => {
  it("splits an ohara reference into id and revision", () => {
    expect(parseRecordReference("ohara://invocation/invocation-1?revision=1")).toEqual({
      id: "invocation-1",
      revision: "1",
    });
  });

  it("reports that a reference names nothing", () => {
    expect(parseRecordReference("not-a-reference")).toBeUndefined();
    expect(parseRecordReference("ohara://invocation/invocation-1")).toBeUndefined();
  });
});

describe("readInvocationResult", () => {
  it("reads the persisted result back out of its record", () => {
    const dataRoot = mkdtempSync(join(tmpdir(), "ohara-result-"));
    try {
      const result = settledResult({ outcome: "completed", probeRecordRefs: ["ohara://probe/p?revision=1"] });
      writeFileSync(join(dataRoot, "result-1"), JSON.stringify(result), "utf8");
      const store = locatorSource(new Map([["invocation-1@1", "result-1"]]));

      expect(readInvocationResult("ohara://invocation/invocation-1?revision=1", store, dataRoot)).toEqual(result);
    } finally {
      rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  it("reports nothing for a reference that names no record", () => {
    const store = locatorSource(new Map());

    // A reference that does not resolve is the same answer as a row whose
    // publish failed: the slot is decided but carries no payload.
    expect(readInvocationResult("ohara://invocation/invocation-1?revision=1", store, tmpdir())).toBeUndefined();
  });

  it("reports nothing for a reference that does not parse", () => {
    const store = locatorSource(new Map());

    expect(readInvocationResult("not-a-reference", store, tmpdir())).toBeUndefined();
  });

  it("reports nothing for a locator whose file is unreadable", () => {
    const dataRoot = mkdtempSync(join(tmpdir(), "ohara-result-"));
    try {
      const store = locatorSource(new Map([["invocation-1@1", "missing-1"]]));

      expect(readInvocationResult("ohara://invocation/invocation-1?revision=1", store, dataRoot)).toBeUndefined();
    } finally {
      rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  it("reports nothing for a payload that is not an invocation result", () => {
    // `docs/rlm-runtime.md` §Invocation Interface: reconciliation "delivers a
    // persisted result ... as ordinary follow-up input." A corrupt or stale
    // payload adopted as a result would hand the caller a shape the runtime
    // never produced.
    const dataRoot = mkdtempSync(join(tmpdir(), "ohara-result-"));
    try {
      writeFileSync(join(dataRoot, "result-1"), JSON.stringify({ outcome: "something-else" }), "utf8");
      const store = locatorSource(new Map([["invocation-1@1", "result-1"]]));

      expect(readInvocationResult("ohara://invocation/invocation-1?revision=1", store, dataRoot)).toBeUndefined();
    } finally {
      rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  it("reports nothing for a payload whose outcome the runtime no longer defines", () => {
    // A row written by an older build carries an outcome the current union does
    // not: adopting it would assert a value into a union it is not a member of.
    const dataRoot = mkdtempSync(join(tmpdir(), "ohara-result-"));
    try {
      writeFileSync(join(dataRoot, "result-1"), JSON.stringify(settledResult({ outcome: "reconciliation_pending" as never })), "utf8");
      const store = locatorSource(new Map([["invocation-1@1", "result-1"]]));

      expect(readInvocationResult("ohara://invocation/invocation-1?revision=1", store, dataRoot)).toBeUndefined();
    } finally {
      rmSync(dataRoot, { recursive: true, force: true });
    }
  });
});
