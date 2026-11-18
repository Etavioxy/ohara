import { describe, expect, it } from "vitest";
import { ResourcePolicyResolver, ResourcePolicyError } from "../../../src/pi/resource-policy.js";

const resolver = new ResourcePolicyResolver();

/** A stand-in for the host's cache guard; the resolver only carries it. */
const cacheGuard = () => {};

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

  it("names the supplied extensions without enabling default discovery", () => {
    const policy = resolver.resolve({
      cwd: "/tmp/work",
      agentDir: "/tmp/agent",
      tools: ["read"],
      extensions: ["/tmp/ext/web-access.ts"],
    });

    // Enabling the extension kind would also load the extensions the SDK
    // discovers on its own, so the kind stays disabled and the paths are named.
    expect(policy.loaderOptions.noExtensions).toBe(true);
    expect(policy.loaderOptions.additionalExtensionPaths).toEqual(["/tmp/ext/web-access.ts"]);
    expect(policy.loaderOptions.noSkills).toBe(true);
  });

  it("rejects a relative resource path", () => {
    expect(() =>
      resolver.resolve({ cwd: "/tmp/work", agentDir: "/tmp/agent", tools: ["read"], extensions: ["ext/web.ts"] }),
    ).toThrow(ResourcePolicyError);
  });

  it("loads the Web Search extension through the same loader as any other extension", () => {
    // `docs/tool-execution.md` §Web Search extension: "Load the existing
    // pi-web-access extension through the SDK resource loader." Naming it here
    // rather than copying its declarations keeps the schemas the extension's.
    const policy = resolver.resolve({
      cwd: "/tmp/work",
      agentDir: "/tmp/agent",
      tools: ["read", "web_search"],
      webSearch: { extensionPath: "/tmp/node_modules/pi-web-access/dist", cacheGuard },
    });

    expect(policy.loaderOptions.additionalExtensionPaths).toEqual(["/tmp/node_modules/pi-web-access/dist"]);
    expect(policy.extensions).toEqual(["/tmp/node_modules/pi-web-access/dist"]);
    // The extension kind stays disabled: enabling it would also load whatever
    // the SDK discovers on its own.
    expect(policy.loaderOptions.noExtensions).toBe(true);
  });

  it("loads the host's cache guard beside the extension it guards", () => {
    // `docs/tool-execution.md` §Web Search extension: "A tool path lacking
    // enforceable cache authorization is unavailable to restricted sessions."
    // The guard is the enforcement, so it is loaded with the extension rather
    // than left for a later wiring step.
    const policy = resolver.resolve({
      cwd: "/tmp/work",
      agentDir: "/tmp/agent",
      tools: ["read", "web_search"],
      webSearch: { extensionPath: "/tmp/node_modules/pi-web-access/dist", cacheGuard },
    });

    expect(policy.loaderOptions.extensionFactories).toEqual([cacheGuard]);
  });

  it("adds the Web Search extension beside the extensions the caller named", () => {
    const policy = resolver.resolve({
      cwd: "/tmp/work",
      agentDir: "/tmp/agent",
      tools: ["read"],
      extensions: ["/tmp/ext/other.ts"],
      webSearch: { extensionPath: "/tmp/node_modules/pi-web-access/dist", cacheGuard },
    });

    expect(policy.loaderOptions.additionalExtensionPaths).toEqual([
      "/tmp/ext/other.ts",
      "/tmp/node_modules/pi-web-access/dist",
    ]);
  });

  it("rejects a relative Web Search extension path", () => {
    expect(() =>
      resolver.resolve({
        cwd: "/tmp/work",
        agentDir: "/tmp/agent",
        tools: ["read"],
        webSearch: { extensionPath: "node_modules/pi-web-access/dist", cacheGuard },
      }),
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

describe("ResourcePolicyResolver allowlist", () => {
  it("rejects a tool list made only of modifiers", () => {
    expect(() =>
      resolver.resolve({ cwd: "/tmp/work", agentDir: "/tmp/agent", tools: ["+read"] }),
    ).toThrow(/not an allowlist/);
  });

  it("accepts a plain tool name alongside a modifier", () => {
    const policy = resolver.resolve({ cwd: "/tmp/work", agentDir: "/tmp/agent", tools: ["read", "-bash"] });

    expect(policy.tools).toEqual(["read", "-bash"]);
  });

  it("carries an application system prompt when one is given", () => {
    const policy = resolver.resolve({
      cwd: "/tmp/work",
      agentDir: "/tmp/agent",
      tools: ["read"],
      systemPrompt: "You are O'Hara.",
    });

    expect(policy.loaderOptions.systemPrompt).toBe("You are O'Hara.");
  });
});
