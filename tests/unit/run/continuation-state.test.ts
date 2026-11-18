import { describe, expect, it } from "vitest";
import { partitionContextManifest } from "../../../src/run/continuation-state.js";

describe("the context manifest a continuation resolves", () => {
  it("groups citations by the kind the reference grammar validates", () => {
    // `docs/run-lifecycle.md:140`: "a context manifest of task/finding/source references up
    // to the observed position". The grouping follows the reference's kind rather than the
    // shape of its path: a report or probe reference is what a finding is recorded as, an
    // execution or goal reference names the work, and the rest are sources.
    const manifest = partitionContextManifest([
      "ohara://report/finding-one?revision=1",
      "ohara://probe/evidence?revision=2",
      "ohara://assessment/round-three?revision=1",
      "ohara://execution/this-run?revision=4",
      "ohara://goal/harness?revision=1",
      "ohara://material/brief?revision=1",
      "ohara://memory_revision/abc?revision=abc",
    ]);

    expect(manifest.findings).toEqual([
      "ohara://report/finding-one?revision=1",
      "ohara://probe/evidence?revision=2",
      "ohara://assessment/round-three?revision=1",
    ]);
    expect(manifest.tasks).toEqual([
      "ohara://execution/this-run?revision=4",
      "ohara://goal/harness?revision=1",
    ]);
    expect(manifest.sources).toEqual([
      "ohara://material/brief?revision=1",
      "ohara://memory_revision/abc?revision=abc",
    ]);
  });

  it("keeps an unparseable citation in sources instead of dropping it", () => {
    // A manifest that silently omitted a citation would report a message as having less
    // behind it than it does, and the omission would be invisible — so a reference the
    // grammar rejects is kept, in the group that makes no claim about its kind.
    const manifest = partitionContextManifest(["not a reference at all", "ohara://unknown/thing?revision=1"]);

    expect(manifest.sources).toEqual(["not a reference at all", "ohara://unknown/thing?revision=1"]);
    expect(manifest.findings).toEqual([]);
    expect(manifest.tasks).toEqual([]);
  });

  it("collapses one citation repeated across several deliveries", () => {
    // Two messages citing the same brief is one source in the manifest, not two: the
    // manifest says what is behind the continuation, and citing it twice does not make it
    // twice as present.
    const manifest = partitionContextManifest([
      "ohara://material/brief?revision=1",
      "ohara://material/brief?revision=1",
    ]);

    expect(manifest.sources).toEqual(["ohara://material/brief?revision=1"]);
  });
});
