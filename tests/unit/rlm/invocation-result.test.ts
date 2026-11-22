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

/**
 * A store double that answers both questions the reader asks.
 *
 * `readRecord` is part of the double rather than absent because authorization is part of
 * what the reader does: a double that only knew locators would let the reader reach a
 * payload without ever being asked whether it may.
 */
function locatorSource(locators: Map<string, string>, readable = true, policies = new Map<string, string>()) {
  return {
    readRecordLocator(id: string, revision: string): string | undefined {
      return locators.get(`${id}@${revision}`);
    },
    readRecord(id: string, revision: string, authorize: (policyRef: string) => boolean) {
      if (!locators.has(`${id}@${revision}`)) return undefined;
      const policyRef = policies.get(`${id}@${revision}`) ?? "ohara://policy/test?revision=1";
      return authorize(policyRef) && readable ? { policyRef } : undefined;
    },
  };
}

/** The authority the reader is given in the tests that do not exercise denial. */
const allowAll = (): boolean => true;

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

      expect(readInvocationResult("ohara://invocation/invocation-1?revision=1", store, dataRoot, allowAll)).toEqual(result);
    } finally {
      rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  it("reports nothing for a reference that names no record", () => {
    const store = locatorSource(new Map());

    // A reference that does not resolve is the same answer as a row whose
    // publish failed: the slot is decided but carries no payload.
    expect(readInvocationResult("ohara://invocation/invocation-1?revision=1", store, tmpdir(), allowAll)).toBeUndefined();
  });

  it("reports nothing for a reference that does not parse", () => {
    const store = locatorSource(new Map());

    expect(readInvocationResult("not-a-reference", store, tmpdir(), allowAll)).toBeUndefined();
  });

  it("reports nothing for a locator whose file is unreadable", () => {
    const dataRoot = mkdtempSync(join(tmpdir(), "ohara-result-"));
    try {
      const store = locatorSource(new Map([["invocation-1@1", "missing-1"]]));

      expect(readInvocationResult("ohara://invocation/invocation-1?revision=1", store, dataRoot, allowAll)).toBeUndefined();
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

      expect(readInvocationResult("ohara://invocation/invocation-1?revision=1", store, dataRoot, allowAll)).toBeUndefined();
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

      expect(readInvocationResult("ohara://invocation/invocation-1?revision=1", store, dataRoot, allowAll)).toBeUndefined();
    } finally {
      rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  it("reports nothing to a caller the record's policy does not admit", () => {
    // `docs/tool-execution.md` §Data-flow labels: a child's read-set restrictions stay with
    // what it produced, so authority over the parent is not authority over the child's
    // result. `docs/storage.md` §Policies makes denial and absence indistinguishable, which
    // is why the answer is `undefined` rather than a thrown refusal: a caller that could
    // tell them apart would learn that a record exists.
    const dataRoot = mkdtempSync(join(tmpdir(), "ohara-result-"));
    try {
      const result = settledResult({ outcome: "completed" });
      writeFileSync(join(dataRoot, "result-1"), JSON.stringify(result), "utf8");
      const store = locatorSource(new Map([["invocation-1@1", "result-1"]]));

      const denied = readInvocationResult(
        "ohara://invocation/invocation-1?revision=1",
        store,
        dataRoot,
        (policyRef) => policyRef !== "ohara://policy/test?revision=1",
      );

      expect(denied).toBeUndefined();
      // And the same call with the policy admitted does read it, so the check above is about
      // authority rather than about a store that never answered.
      expect(readInvocationResult("ohara://invocation/invocation-1?revision=1", store, dataRoot, allowAll)).toEqual(result);
    } finally {
      rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  it("asks the policy before it resolves the locator", () => {
    // Order is the contract: `docs/storage.md` §Identities and content puts authorization
    // before the payload is reached. A locator in hand for a payload the caller may not see
    // is already the host-private path, so the denied call must not ask for it at all.
    const asked: string[] = [];
    const store = {
      readRecordLocator(id: string, revision: string): string | undefined {
        asked.push(`${id}@${revision}`);
        return undefined;
      },
      readRecord(): { policyRef: string } | undefined {
        return undefined;
      },
    };

    expect(readInvocationResult("ohara://invocation/invocation-1?revision=1", store, tmpdir(), () => false))
      .toBeUndefined();
    expect(asked).toEqual([]);
  });
});
