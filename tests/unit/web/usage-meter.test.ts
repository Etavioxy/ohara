import { describe, expect, it } from "vitest";
import { deriveUsageMeter, readUsageReading, type UsageReading } from "../../../app/link/usage-meter.js";

/**
 * `docs/views/run-workspace.md` §Usage Meter: "Missing usage is unknown, not zero…
 * Estimated cost records its price configuration and groups by currency without
 * implicit conversion… Actual billing requires independent provider evidence; absent
 * evidence means unavailable billing, not an estimate copied into that field."
 *
 * These are the rules a reader can see go wrong — a zero where nothing was reported,
 * two currencies added together, or an estimate printed as a charge — so they are
 * checked here rather than per component.
 */
const prices = { profileId: "default", currency: "USD",
  inputPerToken: 0.000003, outputPerToken: 0.000015, cacheReadPerToken: 0.0000003, cacheWritePerToken: 0.00000375 };

describe("usage meter", () => {
  it("reports an unpublished usage record as unknown rather than as zero", () => {
    const meter = deriveUsageMeter([]);

    expect(meter.observed.inputTokens.kind).toBe("unknown");
    expect(meter.observed.outputTokens.kind).toBe("unknown");
    expect(meter.unavailableReason).toContain("Unknown is not zero");
    expect(meter.estimated).toEqual([]);
    expect(meter.billed).toEqual([]);
  });

  it("prints a reported zero as zero, because that category was reported and empty", () => {
    const reading: UsageReading = { executionId: "execution-1", revision: "1",
      observed: { inputTokens: 0, outputTokens: 120 } };
    const meter = deriveUsageMeter([reading]);

    expect(meter.observed.inputTokens).toEqual({ kind: "known", value: 0 });
    expect(meter.observed.outputTokens).toEqual({ kind: "known", value: 120 });
    // The provider never reported cache tokens at all, so that quantity stays unknown.
    expect(meter.observed.cacheReadTokens.kind).toBe("unknown");
    expect(meter.unavailableReason).toBeUndefined();
  });

  it("groups estimates by currency instead of converting between them", () => {
    const usd: UsageReading = { executionId: "execution-1", revision: "1",
      observed: { inputTokens: 1000, outputTokens: 0 }, prices };
    const eur: UsageReading = { executionId: "execution-1", revision: "2",
      observed: { inputTokens: 1000, outputTokens: 0 }, prices: { ...prices, currency: "EUR" } };

    const meter = deriveUsageMeter([usd, eur]);

    expect(meter.estimated.map((entry) => entry.currency).sort()).toEqual(["EUR", "USD"]);
    // Each group holds only its own currency's arithmetic.
    for (const entry of meter.estimated) expect(entry.amount).toBeCloseTo(0.003, 10);
  });

  it("leaves billing unavailable when the provider stated no amount", () => {
    const reading: UsageReading = { executionId: "execution-1", revision: "1",
      observed: { inputTokens: 10, outputTokens: 10 }, prices };

    const meter = deriveUsageMeter([reading]);

    expect(meter.estimated).toHaveLength(1);
    // The estimate is not copied into the billed column: only the provider can bill.
    expect(meter.billed).toEqual([]);
  });

  it("keeps a provider-stated billed amount separate from the estimate", () => {
    const reading: UsageReading = { executionId: "execution-1", revision: "1",
      observed: { inputTokens: 10, outputTokens: 10 }, prices,
      billed: { currency: "USD", amount: 0.42 } };

    const meter = deriveUsageMeter([reading]);

    expect(meter.billed).toEqual([{ currency: "USD", amount: 0.42 }]);
    expect(meter.estimated[0]?.amount).not.toBeCloseTo(0.42, 10);
  });

  it("withholds an estimate when a reported category has no price", () => {
    // A category the provider reported with no price would otherwise be charged at
    // nothing, which makes the estimate cheaper than the provider will bill.
    const unpriced = { ...prices, outputPerToken: Number.NaN };
    const reading: UsageReading = { executionId: "execution-1", revision: "1",
      observed: { inputTokens: 100, outputTokens: 100 }, prices: unpriced };

    expect(deriveUsageMeter([reading]).estimated).toEqual([]);
  });

  it("reads a published record and refuses a body that carries no usage", () => {
    expect(readUsageReading("execution-1", "1", {
      observed: { inputTokens: 5, cacheReadTokens: 2 },
      prices: { ...prices },
      billed: { currency: "USD", amount: 1 },
    })).toMatchObject({ executionId: "execution-1", revision: "1" });

    // A record that names none of the three is not a usage reading, so the caller can
    // report it as unread instead of rendering a table of zeroes.
    expect(readUsageReading("execution-1", "1", { note: "something else" })).toBeUndefined();
    expect(readUsageReading("execution-1", "1", "not an object")).toBeUndefined();
  });
});
