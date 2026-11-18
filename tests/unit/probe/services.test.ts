import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { buildProbeServices } from "../../../src/probe/services.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-probe-services-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("buildProbeServices", () => {
  it("builds a store, an index and a retrieval service over one database", async () => {
    const store = await ExecutionStore.open(await root());

    const services = buildProbeServices({ store, authorize: () => true });

    expect(services.probes).toBeDefined();
    expect(services.index).toBeDefined();
    expect(services.retrieval).toBeDefined();
    await store.close();
  });

  it("publishes through the store and finds the record through the retrieval service", async () => {
    const store = await ExecutionStore.open(await root());
    const services = buildProbeServices({ store, authorize: () => true });

    await services.probes.publish({
      requestId: "publish-1",
      inquiry: "does the route need a sponsor",
      brief: "A sponsor is required.",
      report: "The long-stay route requires a sponsor resident in the country.",
      sources: [{ sourceRef: "ohara://material/visa?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
      applicability: { premises: [], coverage: [] },
      producerExecutionId: "execution-1",
      policyRef: "ohara://policy/probe?revision=1",
    });
    services.retrieval.reindex();

    const page = services.retrieval.search({
      need: "sponsor",
      queryTerms: ["sponsor"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });

    // The services are wired to each other: a publish through the store is
    // findable through the retrieval service without the caller connecting them.
    expect(page.candidates.length).toBeGreaterThan(0);
    await store.close();
  });

  it("denies a record the authorization callback refuses", async () => {
    const store = await ExecutionStore.open(await root());
    // The producer may publish; the reader may not read. The two decisions are
    // separate, so the callback is switched between them.
    let readable = true;
    const services = buildProbeServices({ store, authorize: () => readable });

    await services.probes.publish({
      requestId: "publish-1",
      inquiry: "restricted",
      brief: "A restricted record.",
      report: "The restricted report mentions a sponsor.",
      sources: [{ sourceRef: "ohara://material/secret?revision=1", retrievedAt: "2026-01-01T00:00:00Z" }],
      applicability: { premises: [], coverage: [] },
      producerExecutionId: "execution-1",
      policyRef: "ohara://policy/secret?revision=1",
    });
    services.retrieval.reindex();
    readable = false;

    const page = services.retrieval.search({
      need: "sponsor",
      queryTerms: ["sponsor"],
      matchPolicy: { tolerance: "strict", desiredCandidates: 5 },
      temporalWeight: { basis: "recorded", referenceTime: "2026-01-01T00:00:00Z", influence: "none" },
    });

    // An unauthorized record does not appear in the candidates, the count or the
    // ranking metadata.
    expect(page.candidates).toHaveLength(0);
    expect(page.total).toBe(0);
    await store.close();
  });
});
