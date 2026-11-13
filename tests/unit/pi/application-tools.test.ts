import { describe, expect, it } from "vitest";
import { Type } from "typebox";
import {
  ApplicationToolRegistry,
  MissingCapabilityError,
  type ApplicationTool,
  type ApplicationToolContext,
  type ToolAuthority,
  type ToolCallScope,
} from "../../../src/pi/application-tools.js";

const parameters = Type.Object({ text: Type.String() });

function echoTool(overrides: Partial<ApplicationTool> = {}): ApplicationTool {
  return {
    name: "echo",
    label: "Echo",
    description: "Echo the input back",
    parameters,
    async execute() {
      return { content: "ok" };
    },
    ...overrides,
  };
}

function registryWith(authority: (scope: ToolCallScope) => ToolAuthority): ApplicationToolRegistry {
  return new ApplicationToolRegistry({ authority });
}

const scope: ToolCallScope = { executionId: "execution-1", generation: "1" };
const allowAll: (scope: ToolCallScope) => ToolAuthority = () => ({ permits: () => true });
const denyAll: (scope: ToolCallScope) => ToolAuthority = () => ({ permits: () => false });

describe("ApplicationToolRegistry", () => {
  it("exposes a registered tool with its TypeBox parameter schema", () => {
    const registry = registryWith(allowAll);
    registry.register(echoTool());

    const [definition] = registry.definitions(scope);

    expect(definition?.name).toBe("echo");
    expect(definition?.parameters).toBe(parameters);
  });

  it("rejects a second tool under the same name", () => {
    const registry = registryWith(allowAll);
    registry.register(echoTool());

    expect(() => registry.register(echoTool())).toThrow(/already registered/);
  });

  it("passes the tool-call identity and the cancellation signal to the callback", async () => {
    const seen: ApplicationToolContext[] = [];
    const registry = registryWith(allowAll);
    registry.register(
      echoTool({
        async execute(context) {
          seen.push(context);
          return { content: "ok" };
        },
      }),
    );
    const controller = new AbortController();

    await registry.invoke(scope, "echo", "call-1", { text: "hi" }, controller.signal);

    expect(seen).toHaveLength(1);
    expect(seen[0]?.toolCallId).toBe("call-1");
    expect(seen[0]?.signal).toBe(controller.signal);
  });

  it("refuses a call the current authority no longer permits, without running the callback", async () => {
    let permitted = true;
    let ran = false;
    const registry = registryWith(() => ({ permits: () => permitted }));
    registry.register(
      echoTool({
        async execute() {
          ran = true;
          return { content: "ok" };
        },
      }),
    );

    permitted = false;
    const result = await registry.invoke(scope, "echo", "call-1", { text: "hi" }, undefined);

    expect(ran).toBe(false);
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({ type: "text" });
  });

  it("re-reads authority per call rather than snapshotting it at registration", async () => {
    let permitted = false;
    const registry = registryWith(() => ({ permits: () => permitted }));
    registry.register(echoTool());

    const denied = await registry.invoke(scope, "echo", "call-1", { text: "hi" }, undefined);
    permitted = true;
    const allowed = await registry.invoke(scope, "echo", "call-2", { text: "hi" }, undefined);

    expect(denied.isError).toBe(true);
    expect(allowed.isError).toBeUndefined();
  });

  it("answers authority for the calling session, not for the registry", async () => {
    const seen: ToolCallScope[] = [];
    const registry = registryWith((callScope) => {
      seen.push(callScope);
      // Only the first generation may call the tool.
      return { permits: () => callScope.generation === "1" };
    });
    registry.register(echoTool());

    const first = await registry.invoke(
      { executionId: "execution-1", generation: "1" },
      "echo",
      "call-1",
      { text: "hi" },
      undefined,
    );
    const second = await registry.invoke(
      { executionId: "execution-1", generation: "2" },
      "echo",
      "call-2",
      { text: "hi" },
      undefined,
    );

    expect(seen).toEqual([
      { executionId: "execution-1", generation: "1" },
      { executionId: "execution-1", generation: "2" },
    ]);
    expect(first.isError).toBeUndefined();
    expect(second.isError).toBe(true);
  });

  it("reports a missing host capability as a tool failure instead of throwing", async () => {
    const registry = registryWith(allowAll);
    registry.register(
      echoTool({
        async execute() {
          throw new MissingCapabilityError("memory");
        },
      }),
    );

    const result = await registry.invoke(scope, "echo", "call-1", { text: "hi" }, undefined);

    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({ type: "text" });
    expect(JSON.stringify(result.content)).toContain("memory");
  });

  it("reports any other callback failure as a tool failure too", async () => {
    const registry = registryWith(allowAll);
    registry.register(
      echoTool({
        async execute() {
          throw new Error("module exploded");
        },
      }),
    );

    const result = await registry.invoke(scope, "echo", "call-1", { text: "hi" }, undefined);

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("module exploded");
  });
});
