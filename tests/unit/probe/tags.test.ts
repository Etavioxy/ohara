import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { AuditLog } from "../../../src/storage/audit-log.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { RecordService } from "../../../src/storage/records.js";
import { normalizeTag, ProbeError, ProbeStore } from "../../../src/probe/store.js";

/**
 * `docs/probe-retrieval.md` §Probe Tags: normalization "runs before comparison
 * and storage: NFKC, trim, collapse internal whitespace runs to one space, then
 * lowercase. Empty tags and tags exceeding the configured length bound are
 * rejected rather than truncated"; tags "are published as one revision" with the
 * report and brief; a user edit "carries the expected Probe revision and
 * produces a new Probe revision ... A stale expected revision returns a conflict
 * and leaves the published revision intact."
 */

const publication = {
  requestId: "publish-1",
  inquiry: "which visa route admits a family",
  brief: "The family route admits dependants when the sponsor holds a long-stay permit.",
  report: "## Findings\n\nThe family route admits dependants.",
  tags: ["Family Route", " visa\troute "],
  sources: [{ sourceRef: "ohara://material/gov-page?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
  applicability: { premises: ["the sponsor holds a long-stay permit"], coverage: ["dependants"] },
  producerExecutionId: "execution-1",
  policyRef: "ohara://policy/probe?revision=1",
};

async function store(tagsMaxCharacters = 40): Promise<ProbeStore> {
  const directory = mkdtempSync(join(tmpdir(), "ohara-probe-tags-"));
  roots.push(directory);
  const executionStore = await ExecutionStore.open(directory);
  stores.push(executionStore);
  const audit = new AuditLog(executionStore);
  return new ProbeStore({
    authorize: () => true,
    briefMaxCharacters: 200,
    tagsMaxCharacters,
    resolveSource: () => true,
    store: executionStore,
    records: new RecordService(executionStore, new ContentObjectStore(join(directory, "objects"))),
    audit,
  });
}

describe("Probe tag normalization", () => {
  it("applies NFKC, trims, collapses whitespace and lowercases", () => {
    // Full-width letters are the NFKC case; the tab is the whitespace run.
    expect(normalizeTag("  ＶＩＳＡ　 Route  ")).toBe("visa route");
  });

  it("rejects an empty tag and one exceeding the configured bound", () => {
    expect(() => normalizeTag("   ", 40)).toThrow(ProbeError);
    expect(() => normalizeTag("a".repeat(41), 40)).toThrow(ProbeError);
  });
});

describe("Probe tags at publication", () => {
  it("stores the published tags under the same revision as report and brief", async () => {
    const probes = await store();

    const record = await probes.publish(publication);

    // Two tags normalizing to the same string are the same tag.
    expect(record.tags).toEqual(["family route", "visa route"]);
    expect(record.revision).toBe("1");
    expect(probes.tagsOf(record.probeId, record.revision)).toEqual(["family route", "visa route"]);
  });
});

describe("Probe tag editing", () => {
  it("creates a new revision when a user corrects the tags", async () => {
    const probes = await store();
    const first = await probes.publish(publication);

    const corrected = await probes.setTags({
      requestId: "edit-1",
      probeId: first.probeId,
      expectedRevision: first.revision,
      tags: ["Family Route"],
    });

    // The edit produces a new revision; the published one keeps its tags.
    expect(corrected.revision).toBe("2");
    expect(corrected.tags).toEqual(["family route"]);
    expect(probes.revision(first.probeId, "1")?.tags).toEqual(["family route", "visa route"]);
  });

  it("returns a conflict and leaves the published revision intact when the expected revision is stale", async () => {
    const probes = await store();
    const first = await probes.publish(publication);
    await probes.setTags({ requestId: "edit-1", probeId: first.probeId, expectedRevision: first.revision, tags: ["visa route"] });

    // The second edit still expects revision 1, which the first edit superseded.
    await expect(
      probes.setTags({ requestId: "edit-2", probeId: first.probeId, expectedRevision: "1", tags: ["other"] }),
    ).rejects.toThrow(/conflict/);
    expect(probes.latest(first.probeId)?.tags).toEqual(["visa route"]);
  });
});

describe("Probe tag audit", () => {
  it("records a tag correction in the log with the change it describes", async () => {
    // `docs/storage.md` §Audit log: "The log is written in the same transaction as
    // the change it records. A change that commits without its entry, or an entry
    // without its change, is a defect rather than a recoverable state." `probe_tag`
    // is one of the subject kinds.
    const probes = await store();
    const first = await probes.publish(publication);

    const corrected = await probes.setTags({
      requestId: "edit-1",
      probeId: first.probeId,
      expectedRevision: first.revision,
      tags: ["visa route"],
    });

    const entries = probes.auditEntriesOf(first.probeId, corrected.revision);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ subjectKind: "probe_tag", subjectId: first.probeId, revision: "2" });
    // The change shape is the subject's own: which tags came and went.
    expect(entries[0]?.change).toMatchObject({ added: [], removed: ["family route"], expectedRevision: "1" });
  });

  it("writes no audit entry when the edit is refused", async () => {
    const probes = await store();
    const first = await probes.publish(publication);
    await probes.setTags({ requestId: "edit-1", probeId: first.probeId, expectedRevision: "1", tags: ["visa route"] });

    // A refused edit is not a change, so it is not an entry.
    expect(() =>
      probes.auditEntriesOf(first.probeId, "2"),
    ).not.toThrow();
    try {
      await probes.setTags({ requestId: "edit-2", probeId: first.probeId, expectedRevision: "1", tags: ["other"] });
    } catch {
      // The conflict is the expected result; the assertion is about the log.
    }
    expect(probes.auditEntriesOf(first.probeId, "3")).toEqual([]);
  });
});

const roots: string[] = [];
const stores: ExecutionStore[] = [];

afterAll(async () => {
  await Promise.all(stores.splice(0).map((store) => store.close()));
});

describe("Probe tag audit atomicity", () => {
  it("leaves neither the revision nor its entry when the tag rows cannot be written", async () => {
    // `docs/storage.md` §Audit log: "A change that commits without its entry, or
    // an entry without its change, is a defect rather than a recoverable state."
    const directory = mkdtempSync(join(tmpdir(), "ohara-probe-tags-"));
    roots.push(directory);
    const executionStore = await ExecutionStore.open(directory);
    stores.push(executionStore);
    const probes = new ProbeStore({
      authorize: () => true,
      briefMaxCharacters: 200,
      resolveSource: () => true,
      store: executionStore,
      records: new RecordService(executionStore, new ContentObjectStore(join(directory, "objects"))),
      audit: new AuditLog(executionStore),
    });
    const first = await probes.publish(publication);

    // A missing tag table is what a failing write looks like: the revision row's
    // transaction cannot complete, so the entry must not land either.
    executionStore.run(`drop table probe_tags`);

    await expect(
      probes.setTags({ requestId: "edit-1", probeId: first.probeId, expectedRevision: first.revision, tags: ["next"] }),
    ).rejects.toThrow();

    expect(probes.auditEntriesOf(first.probeId, "2")).toEqual([]);
    // What did not happen: the published revision did not move.
    expect(probes.revisionUnchecked(first.probeId, "2")).toBeUndefined();
  });
});
