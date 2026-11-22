import { describe, expect, it } from "vitest";
import { ArchiveError, ArchiveService } from "../../../src/storage/archive.js";

/**
 * `docs/storage.md` §Archival: "Recoverable inactive payloads" live under `archives/`, and an
 * archived record stays resolvable.
 *
 * The service had no test of its own refusals, which are the part that matters: archiving is a
 * move, and two of its preconditions are what keep a running execution's records from being
 * relocated underneath it.
 */
describe("ArchiveService.archive", () => {
  /** Enough of the service's dependencies for the refusal paths, which is what is under test. */
  function service() {
    const authorizes = { authorizes: async () => true };
    return new ArchiveService({
      root: "/tmp/ohara-archive-unused",
      policies: authorizes as never,
      resourceOfPolicy: () => "resource-1",
    } as never);
  }

  it("refuses a kind that is never archived in place", async () => {
    // `session_entry` and `memory_revision` are absent from the archivable set on purpose: their
    // identity is what a reader resolves, and moving one would take it out from under the reader.
    const archive = service();

    await expect(
      archive.archive({
        reference: "ohara://session_entry/entry-1?revision=abc",
        sha256: "0".repeat(64),
        active: false,
        originalLocator: "/tmp/x",
      }),
    ).rejects.toThrow(/never archived/);
  });

  it("refuses an active payload", async () => {
    // "only inactive payloads can be archived": a running execution's record is not a candidate,
    // and reporting the refusal here is what stops the move from starting.
    const archive = service();

    await expect(
      archive.archive({
        reference: "ohara://report/report-1?revision=v1",
        sha256: "0".repeat(64),
        active: true,
        originalLocator: "/tmp/x",
      }),
    ).rejects.toThrow(/inactive/);
  });

  it("names the reference it refused", async () => {
    // §Failure is a result: "it threw" is not an assertion, and a caller repairing a batch needs
    // to know which member was refused.
    const archive = service();

    await expect(
      archive.archive({
        reference: "ohara://report/report-7?revision=v1",
        sha256: "0".repeat(64),
        active: true,
        originalLocator: "/tmp/x",
      }),
    ).rejects.toThrow(/report-7/);
  });
});
