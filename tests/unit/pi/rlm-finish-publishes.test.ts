import { describe, expect, it } from "vitest";
import { rlmTool } from "../../../src/pi/rlm-tool.js";
import type { ApplicationToolContext } from "../../../src/pi/application-tools.js";
import type { InvocationRecord, RlmRuntime } from "../../../src/rlm/runtime.js";

/**
 * `docs/rlm-runtime.md` line 62: "A `finish` that carries a report, sources, a
 * brief and tags also publishes a Probe Record under [probe-retrieval §Probe
 * publication](probe-retrieval.md#probe-publication); the host owns IDs,
 * publication time, producer and effective policy. Tags are normalized and
 * stored with the same revision as the report and brief." And
 * `docs/probe-retrieval.md` §Probe publication: "A `finish` without those fields
 * settles the invocation without publishing."
 */

const context = {
  toolCallId: "call-1",
  signal: undefined,
  scope: { executionId: "execution-1", generation: "1" },
} as unknown as ApplicationToolContext;

describe("rlm finish publication", () => {
  it("publishes a Probe when the finish carries a report, sources, a brief and tags", () => {
    const published: unknown[] = [];
    const runtime = {
      settle: async () => ({ invocationId: "invocation-1", state: "settled" }) as unknown as InvocationRecord,
    } as unknown as RlmRuntime;

    const tool = rlmTool({
      runtime,
      childProfileRef: () => "ohara://profile/child",
      publishProbe: async (input) => {
        published.push(input);
        return { probeId: "probe-1", revision: "1" };
      },
    });
    return tool
      .execute(context, {
        operation: "finish",
        invocationId: "invocation-1",
        reportRef: "ohara://report/r-1?revision=1",
        sources: ["ohara://material/m-1?revision=1"],
        brief: "The family route admits dependants.",
        tags: ["Family Route"],
      } as never)
      .then(() => {
        expect(published).toHaveLength(1);
        expect(published[0]).toMatchObject({
          reportRef: "ohara://report/r-1?revision=1",
          sources: ["ohara://material/m-1?revision=1"],
          brief: "The family route admits dependants.",
          tags: ["Family Route"],
        });
      });
  });

  it("settles without publishing when the finish carries no report or no tags", () => {
    const published: unknown[] = [];
    const runtime = {
      settle: async () => ({ invocationId: "invocation-1", state: "settled" }) as unknown as InvocationRecord,
    } as unknown as RlmRuntime;

    const tool = rlmTool({
      runtime,
      childProfileRef: () => "ohara://profile/child",
      publishProbe: async (input) => {
        published.push(input);
        return { probeId: "probe-1", revision: "1" };
      },
    });
    return tool
      .execute(context, {
        operation: "finish",
        invocationId: "invocation-1",
        reportRef: "ohara://report/r-1?revision=1",
        sources: ["ohara://material/m-1?revision=1"],
        brief: "The family route admits dependants.",
        tags: [],
      } as never)
      .then(() => {
        expect(published).toEqual([]);
      });
  });
});
