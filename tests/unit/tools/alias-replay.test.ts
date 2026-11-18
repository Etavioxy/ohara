import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { replayAliasBindings } from "../../../src/tools/alias-replay.js";
import type { AliasMutation } from "../../../src/tools/alias.js";

/**
 * `docs/tool-execution.md` §Alias tool: `bind` and `unbind` "compare the
 * expected revision and record the mutation." The records are the durable half
 * of the catalog, so a restart replays them instead of rebuilding an empty
 * binding list whose revision describes changes nothing holds.
 */

function mutationSource(mutations: AliasMutation[]) {
  const locators = new Map<string, string>();
  return {
    locators,
    readRecordLocator(id: string, revision: string): string | undefined {
      return locators.get(`${id}@${revision}`);
    },
  };
}

function payloadDir(): string {
  return mkdtempSync(join(tmpdir(), "ohara-alias-"));
}

describe("replayAliasBindings", () => {
  it("returns an empty catalog when no mutation was recorded", () => {
    const source = mutationSource([]);

    expect(replayAliasBindings(source, tmpdir())).toEqual({ bindings: [], revision: "1" });
  });

  it("replays recorded binds into bindings at the last recorded revision", () => {
    const source = mutationSource([
      { operation: "bind", binding: { cliId: "cli-a", promptTemplateRef: "t1", revision: "2" }, catalogRevision: "2" },
      { operation: "bind", binding: { cliId: "cli-b", promptTemplateRef: "t2", revision: "3" }, catalogRevision: "3" },
    ]);
    const dataRoot = payloadDir();
    try {
      writeFileSync(join(dataRoot, "m2"), JSON.stringify({ operation: "bind", binding: { cliId: "cli-a", promptTemplateRef: "t1", revision: "2" }, catalogRevision: "2" }), "utf8");
      writeFileSync(join(dataRoot, "m3"), JSON.stringify({ operation: "bind", binding: { cliId: "cli-b", promptTemplateRef: "t2", revision: "3" }, catalogRevision: "3" }), "utf8");
      source.locators.set("toolset-bindings@2", "m2");
      source.locators.set("toolset-bindings@3", "m3");

      expect(replayAliasBindings(source, dataRoot)).toEqual({
        bindings: [
          { cliId: "cli-a", promptTemplateRef: "t1", revision: "2" },
          { cliId: "cli-b", promptTemplateRef: "t2", revision: "3" },
        ],
        revision: "3",
      });
    } finally {
      rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  it("replays an unbind as the removal of the binding it names", () => {
    const source = mutationSource([]);
    const dataRoot = payloadDir();
    try {
      writeFileSync(join(dataRoot, "m2"), JSON.stringify({ operation: "bind", binding: { cliId: "cli-a", promptTemplateRef: "t1", revision: "2" }, catalogRevision: "2" }), "utf8");
      writeFileSync(join(dataRoot, "m3"), JSON.stringify({ operation: "unbind", cliId: "cli-a", catalogRevision: "3" }), "utf8");
      source.locators.set("toolset-bindings@2", "m2");
      source.locators.set("toolset-bindings@3", "m3");

      expect(replayAliasBindings(source, dataRoot)).toEqual({ bindings: [], revision: "3" });
    } finally {
      rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  it("refuses a recorded payload that is not a mutation", () => {
    const source = mutationSource([]);
    const dataRoot = payloadDir();
    try {
      writeFileSync(join(dataRoot, "m2"), JSON.stringify({ operation: "purge" }), "utf8");
      source.locators.set("toolset-bindings@2", "m2");

      // A corrupted binding log is a storage integrity failure: replaying it as
      // an empty step would silently drop the mutation it carried.
      expect(() => replayAliasBindings(source, dataRoot)).toThrow(/mutation/);
    } finally {
      rmSync(dataRoot, { recursive: true, force: true });
    }
  });
});
