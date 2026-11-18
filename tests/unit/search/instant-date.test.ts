import { describe, expect, it } from "vitest";
import { instantOfDate } from "../../../src/search/unified.js";

/**
 * `docs/views/global-search.md` §Ngram storage: date filters use "half-open
 * `[from, until)` instants derived from the selected timezone". A calendar day
 * begins at local midnight, and a zone's offset at midnight is not necessarily
 * its offset at noon — a transition that moves the clock near midnight would
 * shift the boundary by an hour.
 */

describe("instantOfDate", () => {
  it("places a calendar day at local midnight", () => {
    expect(instantOfDate("2026-01-01", "Asia/Tokyo")).toBe("2025-12-31T15:00:00.000Z");
    expect(instantOfDate("2026-01-01", "UTC")).toBe("2026-01-01T00:00:00.000Z");
    expect(instantOfDate("2026-01-01", "America/Los_Angeles")).toBe("2026-01-01T08:00:00.000Z");
  });

  it("uses the offset in force at midnight, not at noon", () => {
    // Asia/Shanghai has no DST, so this is the control. The real case is a zone
    // whose offset differs between midnight and noon on the same date.
    // America/Santiago springs forward at 00:00 local on 2024-09-08: local
    // midnight does not exist, and the day begins at 01:00 local = 04:00Z.
    const santiago = instantOfDate("2024-09-08", "America/Santiago");
    expect(santiago).toBe("2024-09-08T04:00:00.000Z");
  });
});
