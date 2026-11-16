import { describe, expect, it } from "vitest";
import { connectionLimitsFrom, exceedsBacklogLimit } from "../../../src/host/connection-limits.js";

/**
 * `docs/views/app-configuration.md` §Configuration file: "Configuration is one TOML
 * document. The panel edits it; the host reads it. There is no second representation that
 * could disagree with the file."
 *
 * So the limits arrive as configuration already read from that document. This module read
 * `OHARA_OBSERVATION_*` from the environment itself — three names no document records — in
 * a host that wrote `[connection] heartbeat_ms` on first run and honoured nothing.
 */
describe("connection limits", () => {
  it("reports a viewer as too far behind only past the configured ceiling", () => {
    const limits = connectionLimitsFrom({ maxBacklogBytes: 100 });

    // The ceiling is inclusive: a viewer exactly at it still fits.
    expect(exceedsBacklogLimit(100, limits)).toBe(false);
    expect(exceedsBacklogLimit(101, limits)).toBe(true);
  });

  it("bounds a connection whether or not the deployment configured anything", () => {
    // A host with no configuration still has to bound every resource, so the
    // values it serves are stated here rather than left to each call site.
    const limits = connectionLimitsFrom();

    expect(limits).toStrictEqual({ heartbeatMs: 15_000, maxFrameBytes: 1_048_576, maxBacklogBytes: 8_388_608 });
  });

  it("serves the configured value for a limit the deployment set", () => {
    const limits = connectionLimitsFrom({ heartbeatMs: 5_000 });

    expect(limits.heartbeatMs).toBe(5_000);
    // A configured limit replaces only itself; the others keep their defaults
    // rather than becoming unset.
    expect(limits.maxFrameBytes).toBe(1_048_576);
    expect(limits.maxBacklogBytes).toBe(8_388_608);
  });

  it("rejects a configured value that is not a positive integer", () => {
    // Serving the default instead would turn a typo into a limit the deployment
    // believes it chose.
    expect(() => connectionLimitsFrom({ maxFrameBytes: 0 })).toThrow("maxFrameBytes");
    expect(() => connectionLimitsFrom({ maxBacklogBytes: 1.5 })).toThrow("maxBacklogBytes");
  });
});
