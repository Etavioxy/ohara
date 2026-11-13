import { describe, expect, it } from "vitest";
import { Type } from "typebox";
import {
  ApplicationToolRegistry,
  MissingCapabilityError,
  type ApplicationTool,
  type ApplicationToolContext,
  type ToolAuthority,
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

function registryWith(authority: () => ToolAuthority): ApplicationToolRegistry {
  return new ApplicationToolRegistry({ authority });
}

const allowAll: () => ToolAuthority = () => ({ permits: () => true });
const denyAll: () => ToolAuthority = () => ({ permits: () => false });

describe("ApplicationToolRegistry", () => {
  it("exposes a registered tool with its TypeBox parameter schema", () => {
    const registry = registryWith(allowAll);
    registry.register(echoTool());

    const [definition] = registry.definitions();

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

    await registry.invoke("echo", "call-1", { text: "hi" }, controller.signal);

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
    const result = await registry.invoke("echo", "call-1", { text: "hi" }, undefined);

    expect(ran).toBe(false);
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({ type: "text" });
  });

  it("re-reads authority per call rather than snapshotting it at registration", async () => {
    let permitted = false;
    const registry = registryWith(() => ({ permits: () => permitted }));
    registry.register(echoTool());

    const denied = await registry.invoke("echo", "call-1", { text: "hi" }, undefined);
    permitted = true;
    const allowed = await registry.invoke("echo", "call-2", { text: "hi" }, undefined);

    expect(denied.isError).toBe(true);
    expect(allowed.isError).toBeUndefined();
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

    const result = await registry.invoke("echo", "call-1", { text: "hi" }, undefined);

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

    const result = await registry.invoke("echo", "call-1", { text: "hi" }, undefined);

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("module exploded");
  });
});
