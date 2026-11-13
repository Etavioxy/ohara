import { describe, expect, it } from "vitest";
import { ResourcePolicyResolver, ResourcePolicyError } from "../../../src/pi/resource-policy.js";

const resolver = new ResourcePolicyResolver();

describe("ResourcePolicyResolver", () => {
  it("keeps only the explicitly supplied resources", () => {
    const policy = resolver.resolve({
      cwd: "/tmp/work",
      agentDir: "/tmp/agent",
      instructions: ["/tmp/work/AGENTS.md"],
      tools: ["read", "bash"],
      extensions: ["/tmp/ext/web-access.ts"],
      settings: { retry: { maxAttempts: 1 } },
    });

    expect(policy.instructions).toEqual(["/tmp/work/AGENTS.md"]);
    expect(policy.tools).toEqual(["read", "bash"]);
    expect(policy.extensions).toEqual(["/tmp/ext/web-access.ts"]);
  });

  it("disables default discovery so a working directory cannot inherit resources", () => {
    const policy = resolver.resolve({ cwd: "/tmp/work", agentDir: "/tmp/agent", tools: ["read"] });

    expect(policy.loaderOptions.noExtensions).toBe(true);
    expect(policy.loaderOptions.noSkills).toBe(true);
    expect(policy.loaderOptions.noPromptTemplates).toBe(true);
    expect(policy.loaderOptions.noThemes).toBe(true);
    expect(policy.loaderOptions.noContextFiles).toBe(true);
  });

  it("re-enables only the resource kinds that were supplied explicitly", () => {
    const policy = resolver.resolve({
      cwd: "/tmp/work",
      agentDir: "/tmp/agent",
      tools: ["read"],
      extensions: ["/tmp/ext/web-access.ts"],
    });

    expect(policy.loaderOptions.noExtensions).toBe(false);
    expect(policy.loaderOptions.additionalExtensionPaths).toEqual(["/tmp/ext/web-access.ts"]);
    expect(policy.loaderOptions.noSkills).toBe(true);
  });

  it("rejects a relative resource path", () => {
    expect(() =>
      resolver.resolve({ cwd: "/tmp/work", agentDir: "/tmp/agent", tools: ["read"], extensions: ["ext/web.ts"] }),
    ).toThrow(ResourcePolicyError);
  });

  it("rejects an empty tool list rather than falling back to defaults", () => {
    expect(() => resolver.resolve({ cwd: "/tmp/work", agentDir: "/tmp/agent", tools: [] })).toThrow(ResourcePolicyError);
  });

  it("rejects a relative cwd or agentDir", () => {
    expect(() => resolver.resolve({ cwd: "work", agentDir: "/tmp/agent", tools: ["read"] })).toThrow(ResourcePolicyError);
    expect(() => resolver.resolve({ cwd: "/tmp/work", agentDir: "agent", tools: ["read"] })).toThrow(ResourcePolicyError);
  });
});
