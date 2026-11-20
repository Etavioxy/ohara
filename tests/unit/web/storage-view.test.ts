import { describe, expect, it } from "vitest";
import {
  STORAGE_SECTIONS, emptyStorageManagement, readStorageSection, storageTotal,
} from "../../../app/link/storage-view.js";

/**
 * `docs/views/storage-management.md` §Usage: "A category whose size cannot be determined
 * shows unknown rather than zero. Totals exclude unknown categories and state that they
 * are partial, so a partial total is never presented as complete." §Empty, failure and
 * waiting states then requires an empty archive list to be distinguishable from one that
 * could not be read at all.
 *
 * Those two are what a reader can see go wrong — a zero that means "not measured" and an
 * unavailable list that reads as "nothing archived" — so they are checked here.
 */
describe("storage management", () => {
  it("calls a total over some categories partial and never complete", () => {
    const partial = storageTotal({
      database: { bytes: 1_000, measuredAt: "2026-01-02T00:00:00Z" },
      sessions: { bytes: 500, measuredAt: "2026-01-02T00:00:00Z" },
    });

    expect(partial).toEqual({ bytes: 1_500, measured: 2, partial: true });

    const complete = storageTotal(Object.fromEntries(
      ["database", "sessions", "objects", "memory", "archives", "backups"]
        .map((id) => [id, { bytes: 10, measuredAt: "2026-01-02T00:00:00Z" }]),
    ));
    expect(complete.partial).toBe(false);
    expect(complete.measured).toBe(6);
  });

  it("reports no measurement as none rather than as a zero total", () => {
    const none = storageTotal({});

    expect(none.measured).toBe(0);
    expect(none.bytes).toBe(0);
    // The count of measured categories is what the component reads to choose between the
    // unknown message and a total; a bare zero could not tell them apart.
    expect(none.partial).toBe(true);
  });

  it("reports every section unavailable with the capability it lacks", () => {
    const model = emptyStorageManagement();

    // A build with no storage route must not present an empty list: "nothing archived" and
    // "nothing readable" ask different things of the reader.
    expect(model.archives.kind).toBe("unavailable");
    expect(model.backups.kind).toBe("unavailable");
    expect(model.indexes.kind).toBe("unavailable");
    expect(model.restore.kind).toBe("unavailable");
    for (const section of [model.archives, model.backups, model.indexes]) {
      if (section.kind !== "unavailable") throw new Error("expected unavailable");
      expect(section.reason.length).toBeGreaterThan(0);
    }
    expect(model.usageUnavailableReason).toBeDefined();
  });

  it("reads only the sections the contract declares", () => {
    expect(readStorageSection({ section: "archive" })).toBe("archive");
    expect(readStorageSection({ section: "unknown" })).toBeUndefined();
    expect(readStorageSection({})).toBeUndefined();
    expect(readStorageSection(undefined)).toBeUndefined();
    expect(STORAGE_SECTIONS.map((section) => section.id))
      .toEqual(["usage", "archive", "backup", "restore", "index"]);
  });
});
