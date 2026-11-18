import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ProbeActivity } from "../../../src/probe/activity.js";
import { ProbeStore } from "../../../src/probe/store.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { RecordService } from "../../../src/storage/records.js";

/**
 * `docs/views/probe-workspace.md` §Calendar: one cell is one day, the metric is
 * `published` / `read` / `adopted`, "the three metrics are separate and are never
 * summed into one 'activity' number", "an event is bucketed by the day it
 * occurred in `timeZone`", and "an unauthorized Probe contributes nothing and is
 * not represented by a placeholder that reveals its existence".
 */

const roots: string[] = [];
const stores: ExecutionStore[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-probe-activity-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(stores.splice(0).map((store) => store.close()));
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const publication = {
  requestId: "publish-1",
  inquiry: "which visa route admits a family",
  brief: "The family route admits dependants.",
  report: "## Findings\n\nThe family route admits dependants.",
  tags: ["visa route"],
  sources: [{ sourceRef: "ohara://material/gov?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
  applicability: { premises: [], coverage: [] },
  producerExecutionId: "execution-1",
  policyRef: "ohara://policy/probe?revision=1",
};

async function rig(instants: string[], authorize: (probeId: string, policyRef: string) => boolean = () => true) {
  const directory = await root();
  const store = await ExecutionStore.open(directory);
  stores.push(store);
  const clock = { index: 0 };
  const probes = new ProbeStore({
    authorize,
    briefMaxCharacters: 200,
    resolveSource: () => true,
    store,
    records: new RecordService(store, new ContentObjectStore(join(directory, "objects")),
    ),
    now: () => instants[Math.min(clock.index++, instants.length - 1)]!,
  });
  return { probes, store, clock };
}

describe("ProbeActivity calendar", () => {
  it("buckets one day's events by the selected time zone", async () => {
    // 2026-01-01T20:00Z is 2026-01-02 in Asia/Tokyo and 2026-01-01 in UTC. The
    // same events must therefore land on different days under the two zones,
    // with the same total.
    const { probes } = await rig(["2026-01-01T20:00:00Z", "2026-01-01T20:30:00Z"]);
    const first = await probes.publish(publication);
    await probes.publish({ ...publication, requestId: "publish-2", inquiry: "another inquiry" });
    await probes.read({ actorId: "host-user", requestId: "r-1", probeId: first.probeId, revision: first.revision });

    const activity = new ProbeActivity(probes, { authorize: () => true });
    const tokyo = activity.calendar({ month: "2026-01", timeZone: "Asia/Tokyo", metric: "read" });
    const utc = activity.calendar({ month: "2026-01", timeZone: "UTC", metric: "read" });

    expect(tokyo.days.find((day) => day.day === "2026-01-02")?.count).toBe(1);
    expect(tokyo.days.find((day) => day.day === "2026-01-01")?.count ?? 0).toBe(0);
    expect(utc.days.find((day) => day.day === "2026-01-01")?.count).toBe(1);
    // The same events, the same total.
    expect(tokyo.total).toBe(utc.total);
  });

  it("keeps the three metrics separate and reports a day of reads with zero adoptions", async () => {
    const { probes } = await rig(["2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"]);
    const published = await probes.publish(publication);
    await probes.read({ actorId: "host-user", requestId: "r-1", probeId: published.probeId, revision: published.revision });

    const activity = new ProbeActivity(probes, { authorize: () => true });
    const read = activity.calendar({ month: "2026-01", timeZone: "UTC", metric: "read" });
    const adopted = activity.calendar({ month: "2026-01", timeZone: "UTC", metric: "adopted" });
    const publishedMetric = activity.calendar({ month: "2026-01", timeZone: "UTC", metric: "published" });

    expect(read.total).toBe(1);
    // A day with reads and no adoptions shows zero adoptions, not the read count.
    expect(adopted.total).toBe(0);
    expect(publishedMetric.total).toBe(1);
  });

  it("contributes nothing from a Probe the reader may not read", async () => {
    const { probes } = await rig(["2026-01-01T00:00:00Z"], (probeId) => probeId !== "restricted");
    const readable = await probes.publish(publication);
    // A record published under a policy this reader cannot read.
    await probes.publish({
      ...publication,
      requestId: "publish-2",
      inquiry: "another inquiry",
      producerExecutionId: "execution-2",
    });
    await probes.read({ actorId: "host-user", requestId: "r-1", probeId: readable.probeId, revision: readable.revision });

    const activity = new ProbeActivity(probes, { authorize: () => false });
    const calendar = activity.calendar({ month: "2026-01", timeZone: "UTC", metric: "published" });

    // An unauthorized Probe contributes nothing: no cell, no total, and no
    // placeholder that would disclose it exists.
    expect(calendar.total).toBe(0);
    expect(calendar.days.every((day) => day.count === 0)).toBe(true);
  });
});

describe("Probe tag candidates", () => {
  it("counts tags over readable Probes only and names the last use", async () => {
    // `docs/probe-retrieval.md` §Probe Tags: "Tag counts, suggestions and filters
    // are computed over readable Probes only, so an aggregate cannot disclose a
    // restricted record's tags." `docs/views/probe-workspace.md` gives the
    // candidate a `key`, a `count` and a `lastUsedAt`.
    const { probes } = await rig(
      ["2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", "2026-01-03T00:00:00Z"],
      (probeId) => probeId !== "restricted",
    );
    await probes.publish({ ...publication, tags: ["visa route"] });
    await probes.publish({ ...publication, requestId: "publish-2", inquiry: "second", tags: ["visa route", "companies"] });

    const candidates = new ProbeActivity(probes, { authorize: () => true }).tagCandidates();

    // Two readable revisions carry "visa route": the count is over revisions,
    // and the last use is the newest one's instant.
    expect(candidates).toEqual([
      { key: "companies", count: 1, lastUsedAt: "2026-01-02T00:00:00Z" },
      { key: "visa route", count: 2, lastUsedAt: "2026-01-02T00:00:00Z" },
    ]);
  });

  it("omits every tag a restriction makes unreadable", async () => {
    const { probes } = await rig(["2026-01-01T00:00:00Z"]);
    await probes.publish({ ...publication, tags: ["visa route"] });

    // A reader who may read nothing gets no candidates: a tag appearing here
    // would disclose that some record carries it.
    expect(new ProbeActivity(probes, { authorize: () => false }).tagCandidates()).toEqual([]);
  });

  it("filters candidates by the query text the reader typed", async () => {
    const { probes } = await rig(["2026-01-01T00:00:00Z"]);
    await probes.publish({ ...publication, tags: ["visa route", "companies"] });

    const filtered = new ProbeActivity(probes, { authorize: () => true }).tagCandidates("comp");

    expect(filtered.map((candidate) => candidate.key)).toEqual(["companies"]);
  });
});

describe("Probe adoption matrix", () => {
  it("keys cells by Probe revision and consuming execution with distinct identifiers", async () => {
    // `docs/views/probe-workspace.md` §Reuse matrix: "One axis is Probe revisions,
    // the other is consuming executions; a cell carries the distinct adoption
    // identifiers for that pair." And "a zero cell and an omitted cell are
    // different".
    const { probes } = await rig(["2026-01-01T00:00:00Z"]);
    const record = await probes.publish(publication);
    probes.adopt({
      adoptionId: "adoption-1",
      executionId: "execution-2",
      decisionId: "decision-1",
      probeId: record.probeId,
      revision: record.revision,
      findingRefs: ["ohara://finding/f-1?revision=1"],
      outputRef: "ohara://report/r-1?revision=1",
    });

    const matrix = new ProbeActivity(probes, { authorize: () => true }).matrix({
      executions: ["execution-2", "execution-3"],
      probes: [{ probeId: record.probeId, revision: record.revision }],
    });

    // The adopting execution carries the distinct identifier; the non-adopting
    // one is a zero cell rather than an omitted one.
    expect(matrix.cells).toEqual([
      {
        probeId: record.probeId,
        revision: record.revision,
        executionId: "execution-2",
        adoptionIds: ["adoption-1"],
        decisionRefs: ["decision-1"],
        outputRefs: ["ohara://report/r-1?revision=1"],
      },
      // A zero cell: readable execution, nothing adopted.
      {
        probeId: record.probeId,
        revision: record.revision,
        executionId: "execution-3",
        adoptionIds: [],
        decisionRefs: [],
        outputRefs: [],
      },
    ]);
  });

  it("omits a pair whose consuming execution the reader may not read", async () => {
    // `docs/views/probe-workspace.md` §Reuse matrix: "a zero cell and an omitted
    // cell are different: zero means the execution is readable and adopted
    // nothing, omitted means the pair is not readable." A matrix that authorizes
    // only the Probe discloses the adoption relation for an execution the reader
    // cannot read.
    const { probes } = await rig(["2026-01-01T00:00:00Z"], () => true);
    const record = await probes.publish(publication);
    probes.adopt({
      adoptionId: "adoption-1",
      executionId: "restricted-execution",
      decisionId: "decision-1",
      probeId: record.probeId,
      revision: record.revision,
      findingRefs: [],
      outputRef: "ohara://report/r-1?revision=1",
    });

    const matrix = new ProbeActivity(probes, {
      authorize: () => true,
      authorizeExecution: (executionId) => executionId !== "restricted-execution",
    }).matrix({
      executions: ["restricted-execution", "readable-execution"],
      probes: [{ probeId: record.probeId, revision: record.revision }],
    });

    // The restricted execution is omitted entirely rather than shown as a zero
    // or an adopting cell.
    expect(matrix.cells.map((cell) => cell.executionId)).toEqual(["readable-execution"]);
  });

  it("omits a pair the reader may not read", async () => {
    const { probes } = await rig(["2026-01-01T00:00:00Z"]);
    const record = await probes.publish(publication);
    probes.adopt({
      adoptionId: "adoption-1",
      executionId: "execution-2",
      decisionId: "decision-1",
      probeId: record.probeId,
      revision: record.revision,
      findingRefs: [],
      outputRef: "ohara://report/r-1?revision=1",
    });

    const matrix = new ProbeActivity(probes, { authorize: () => false }).matrix({
      executions: ["execution-2"],
      probes: [{ probeId: record.probeId, revision: record.revision }],
    });

    // Omitted, not zero: an unauthorized pair must not be distinguishable from
    // one that does not exist.
    expect(matrix.cells).toEqual([]);
  });
});
