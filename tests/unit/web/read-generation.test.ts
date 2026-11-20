import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const mainPath = fileURLToPath(new URL("../../../app/main.ts", import.meta.url));

/**
 * Every record read that caches its result must carry the authority generation.
 *
 * `docs/app-workspace.md` requires cached sensitive content to be cleared on an authorization
 * reset. Clearing the maps is only half of it: a read already in flight when the reset happens
 * would otherwise be written when it finishes, repopulating the cache with content read under
 * authority that no longer holds.
 *
 * This was found three times in the same shape - the record bodies, the memory comparison, and the
 * presentation body - because each fix was applied where the reviewer pointed rather than to every
 * read site. This check is the mechanical one that keeps a fourth site from reusing the mistake:
 * it cannot tell whether a guard is correct, only that one is present near each read.
 */
describe("record read generations", () => {
  it("guards every cached record read against an authority reset", async () => {
    const source = await readFile(mainPath, "utf8");
    const reads = [...source.matchAll(/records\.read\(\{/g)].map((match) => match.index ?? 0);

    // If this drops to zero the check itself has stopped meaning anything.
    expect(reads.length).toBeGreaterThan(0);

    for (const at of reads) {
      /**
       * The guard may be captured before the call or checked after it; both forms appear, so the
       * window is the read plus the block that handles its result. 900 characters each way is
       * comfortably past the widest measured gap (about 640) while staying far below the shortest
       * distance between two reads (over 13,000), so one read's guard cannot satisfy another.
       */
      const window = source.slice(Math.max(0, at - 900), at + 900);
      expect(window, `records.read near offset ${at} has no generation guard`).toContain("recordReadGeneration");
    }
  });
});
