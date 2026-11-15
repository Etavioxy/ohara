import { describe, expect, it } from "vitest";
import { connectionLimitsFrom, defaultConnectionLimits, exceedsBacklogLimit } from "../../../src/host/connection-limits.js";

describe("connection limits", () => {
  it("reports a viewer as too far behind only past the configured ceiling", () => {
    const limits = { ...defaultConnectionLimits, maxBacklogBytes: 100 };

    expect(exceedsBacklogLimit(100, limits)).toBe(false);
    expect(exceedsBacklogLimit(101, limits)).toBe(true);
  });

  it("serves the default for a limit the deployment did not configure", () => {
    expect(connectionLimitsFrom({})).toEqual(defaultConnectionLimits);
  });

  it("serves the configured value for a limit the deployment set", () => {
    const limits = connectionLimitsFrom({ OHARA_OBSERVATION_HEARTBEAT_MS: "5000" });

    expect(limits.heartbeatMs).toBe(5_000);
    expect(limits.maxFrameBytes).toBe(defaultConnectionLimits.maxFrameBytes);
  });

  it("rejects a configured value that is not a positive integer", () => {
    // Serving the default instead would turn a typo into a limit the deployment
    // believes it chose.
    expect(() => connectionLimitsFrom({ OHARA_OBSERVATION_MAX_FRAME_BYTES: "0" })).toThrow(
      "OHARA_OBSERVATION_MAX_FRAME_BYTES",
    );
    expect(() => connectionLimitsFrom({ OHARA_OBSERVATION_MAX_BACKLOG_BYTES: "lots" })).toThrow(
      "OHARA_OBSERVATION_MAX_BACKLOG_BYTES",
    );
  });

  it("states a default for every limit a deployment may override", () => {
    // A limit with no default would have to be invented at each call site, and
    // an invented value is a decision the host never recorded.
    expect(Object.values(defaultConnectionLimits).every((value) => Number.isSafeInteger(value) && value > 0)).toBe(true);
  });
});
