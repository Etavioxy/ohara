import { describe, expect, it } from "vitest";
import { defaultConnectionLimits, exceedsBacklogLimit } from "../../../src/host/connection-limits.js";

describe("connection limits", () => {
  it("reports a viewer as too far behind only past the configured ceiling", () => {
    const limits = { ...defaultConnectionLimits, maxBacklogBytes: 100 };

    expect(exceedsBacklogLimit(100, limits)).toBe(false);
    expect(exceedsBacklogLimit(101, limits)).toBe(true);
  });

  it("states a default for every limit a deployment may override", () => {
    // A limit with no default would have to be invented at each call site, and
    // an invented value is a decision the host never recorded.
    expect(Object.values(defaultConnectionLimits).every((value) => Number.isSafeInteger(value) && value > 0)).toBe(true);
  });
});
