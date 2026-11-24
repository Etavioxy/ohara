import { describe, expect, it } from "vitest";
import { Type } from "typebox";
import {
  ApplicationToolRegistry,
  type ApplicationTool,
} from "../../../src/pi/application-tools.js";
import { PiSessionPort, type PiSessionPortOptions } from "../../../src/pi/pi-session-port.js";
import type { SessionLaunch } from "../../../src/pi/session-host.js";
import type { ResourceRequest } from "../../../src/pi/resource-policy.js";

const parameters = Type.Object({ text: Type.String() });

const launch: SessionLaunch = {
  executionId: "execution-1",
  generation: "1",
  cwd: "/tmp/work",
  agentDir: "/tmp/agent",
  modelProfileRef: "ohara://configuration/profile-main?revision=1",
  scopeRef: "ohara://scope/main?revision=1",
  configurationRef: "ohara://configuration/runtime?revision=1",
};

function portOptions(overrides: Partial<PiSessionPortOptions> = {}): PiSessionPortOptions {
  return {
    profiles: {
      readProfile: () => ({
        id: "profile-main",
        revision: "1",
        provider: "ohara-stub",
        model: "stub-model",
        settings: {},
        credentialRef: "credential://stub",
        capabilities: [],
      }),
    },
    credentials: { isAvailable: () => true },
    providers: { read: (providerId) => ({ ok: false, provider: providerId, refusal: { source: "unknown-provider" } }) },
    resolveResources: () => ({ cwd: "/tmp/work", agentDir: "/tmp/agent", tools: ["read"] }),
    sessionsDir: "/tmp/sessions",
    readCredential: () => "stub-key",
    ...overrides,
  };
}

describe("PiSessionPort resource resolution", () => {
  it("resolves resources through the launch, so the scope reference reaches the resolver", () => {
    const seen: SessionLaunch[] = [];
    const options = portOptions({
      resolveResources: (launch) => {
        seen.push(launch);
        return { cwd: "/tmp/work", agentDir: "/tmp/agent", tools: ["read"] };
      },
    });

    // The resolver is the seam that turns a scope reference into a tool list;
    // it must receive the launch rather than a fixed request.
    new PiSessionPort(options).resolveResourceRequest(launch);

    expect(seen).toHaveLength(1);
    expect(seen[0]?.scopeRef).toBe("ohara://scope/main?revision=1");
  });

  it("rejects a launch whose scope reference resolves to no tools", () => {
    const options = portOptions({
      resolveResources: () => ({ cwd: "/tmp/work", agentDir: "/tmp/agent", tools: [] }),
    });

    expect(() => new PiSessionPort(options).resolveResourceRequest(launch)).toThrow(/at least one tool/);
  });
});

describe("PiSessionPort application tools", () => {
  it("exposes the registered application tools as custom tool definitions", () => {
    const registry = new ApplicationToolRegistry({ authority: () => ({ permits: () => true }) });
    const tool: ApplicationTool = {
      name: "memory_read",
      label: "Memory Read",
      description: "Read a Memory document",
      parameters,
      async execute() {
        return { content: "ok" };
      },
    };
    registry.register(tool);
    const options = portOptions({ applicationTools: registry });

    const definitions = new PiSessionPort(options).applicationToolDefinitions(launch);

    expect(definitions.map((definition) => definition.name)).toEqual(["memory_read"]);
  });

  it("exposes no custom tool definitions when the host registered none", () => {
    expect(new PiSessionPort(portOptions()).applicationToolDefinitions(launch)).toEqual([]);
  });
});
