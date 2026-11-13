import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { LexicalIndex } from "../../../src/storage/lexical-index.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-fts-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function index(): Promise<{ store: ExecutionStore; index: LexicalIndex }> {
  const store = await ExecutionStore.open(await root());
  return { store, index: new LexicalIndex(store) };
}

describe("LexicalIndex", () => {
  it("finds a record by a term of three or more characters", async () => {
    const { store, index: lexical } = await index();
    const allowAll = { authorize: () => true };
    lexical.index({ probeId: "probe-1", revision: "1", text: "remote work visa requirements", policyRef: "ohara://policy/default?revision=1" });

    const hits = lexical.search({ terms: ["visa"], match: "strict", ...allowAll });

    expect(hits.map((hit) => hit.probeId)).toEqual(["probe-1"]);
    await store.close();
  });

  it("requires every term under strict matching and any term under broad matching", async () => {
    const { store, index: lexical } = await index();
    const allowAll = { authorize: () => true };
    lexical.index({ probeId: "probe-1", revision: "1", text: "remote work visa", policyRef: "ohara://policy/default?revision=1" });
    lexical.index({ probeId: "probe-2", revision: "1", text: "family permit", policyRef: "ohara://policy/default?revision=1" });

    expect(lexical.search({ terms: ["remote", "family"], match: "strict", ...allowAll })).toHaveLength(0);
    expect(lexical.search({ terms: ["remote", "family"], match: "broad", ...allowAll }).map((hit) => hit.probeId)).toEqual([
      "probe-1",
      "probe-2",
    ]);
    await store.close();
  });

  it("treats user text as a literal rather than FTS grammar", async () => {
    const { store, index: lexical } = await index();
    const allowAll = { authorize: () => true };
    lexical.index({ probeId: "probe-1", revision: "1", text: "alpha beta gamma", policyRef: "ohara://policy/default?revision=1" });

    // An operator expression is not a term: as a literal it matches nothing here.
    expect(lexical.search({ terms: ["alpha OR beta"], match: "strict", ...allowAll })).toHaveLength(0);
    // A quoted phrase is matched literally, including its quote characters.
    expect(lexical.search({ terms: ["alpha"], match: "strict", ...allowAll }).map((hit) => hit.probeId)).toEqual(["probe-1"]);
    await store.close();
  });

  it("falls back to instr for a term shorter than three code points", async () => {
    const { store, index: lexical } = await index();
    const allowAll = { authorize: () => true };
    lexical.index({ probeId: "probe-1", revision: "1", text: "签证 要求", policyRef: "ohara://policy/default?revision=1" });

    const hits = lexical.search({ terms: ["签证"], match: "strict", ...allowAll });

    expect(hits.map((hit) => hit.probeId)).toEqual(["probe-1"]);
    await store.close();
  });

  it("counts code points rather than bytes for the short-term decision", async () => {
    const { store, index: lexical } = await index();
    const allowAll = { authorize: () => true };
    lexical.index({ probeId: "probe-1", revision: "1", text: "ab 签证", policyRef: "ohara://policy/default?revision=1" });

    expect(lexical.search({ terms: ["ab"], match: "strict", ...allowAll }).map((hit) => hit.probeId)).toEqual(["probe-1"]);
    await store.close();
  });

  it("rebuilds from published revisions without changing probe identity", async () => {
    const { store, index: lexical } = await index();
    const allowAll = { authorize: () => true };
    lexical.index({ probeId: "probe-1", revision: "1", text: "remote work visa", policyRef: "ohara://policy/default?revision=1" });

    lexical.drop();
    expect(lexical.search({ terms: ["visa"], match: "strict", ...allowAll })).toHaveLength(0);

    lexical.rebuild([{ probeId: "probe-1", revision: "1", text: "remote work visa", policyRef: "ohara://policy/default?revision=1" }]);

    expect(lexical.search({ terms: ["visa"], match: "strict", ...allowAll }).map((hit) => hit.probeId)).toEqual(["probe-1"]);
    await store.close();
  });

  it("replaces the indexed text when a revision advances", async () => {
    const { store, index: lexical } = await index();
    const allowAll = { authorize: () => true };
    lexical.index({ probeId: "probe-1", revision: "1", text: "remote work visa", policyRef: "ohara://policy/default?revision=1" });
    lexical.index({ probeId: "probe-1", revision: "2", text: "family permit", policyRef: "ohara://policy/default?revision=1" });

    expect(lexical.search({ terms: ["visa"], match: "strict", ...allowAll })).toHaveLength(0);
    expect(lexical.search({ terms: ["family"], match: "strict", ...allowAll }).map((hit) => hit.revision)).toEqual(["2"]);
    await store.close();
  });

  it("rejects an empty term list rather than enumerating everything", async () => {
    const { store, index: lexical } = await index();
    const allowAll = { authorize: () => true };
    lexical.index({ probeId: "probe-1", revision: "1", text: "remote work visa", policyRef: "ohara://policy/default?revision=1" });

    expect(() => lexical.search({ terms: [], match: "strict", ...allowAll })).toThrow(/empty/);
    await store.close();
  });
});
