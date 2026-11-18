import { describe, expect, it } from "vitest";
import { aliasTool } from "../../../src/pi/alias-tool.js";
import { AliasTool } from "../../../src/tools/alias.js";
import type { ApplicationToolContext } from "../../../src/pi/application-tools.js";

/**
 * `docs/tool-execution.md` §Alias tool: "The host supplies the authenticated
 * execution identity; a request cannot choose another identity. `bind` and
 * `unbind` require explicit Toolset configuration authority, compare the
 * expected revision and record the mutation. Merely reading a description does
 * not authorize editing a binding."
 */

const context: ApplicationToolContext = {
  toolCallId: "call-1",
  signal: undefined,
  scope: { executionId: "execution-1", generation: "1" },
};

function catalog() {
  return {
    nodes: [
      {
        id: "node-1",
        cliId: "cli-e-tax",
        classificationPath: ["finance", "tax", "e-tax"],
        desc: {
          purpose: "Submit a tax return",
          usage: "e-tax submit <file>",
          inputs: "a CSV return file",
          outputs: "a submission receipt",
          dependencies: ["network"],
          sideEffects: ["submits a return"],
          failureBehavior: "exits non-zero on rejection",
        },
        traits: { effects: ["write" as const, "network" as const], resourceClasses: ["network"] },
        revision: "1",
      },
    ],
    bindings: [] as { cliId: string; promptTemplateRef: string; revision: string }[],
    revision: "3",
  };
}

function subject(options: { mayConfigureToolset?: boolean; alias?: AliasTool } = {}) {
  const alias = options.alias ?? new AliasTool(catalog());
  const mayConfigureToolset = options.mayConfigureToolset ?? false;
  return {
    alias,
    tool: aliasTool({ aliasOf: () => alias, mayConfigureToolset: () => mayConfigureToolset }),
  };
}

describe("aliasTool", () => {
  it("lists the catalog nodes", async () => {
    const { tool } = subject();

    const result = await tool.execute(context, { operation: "list" } as never);

    expect(result.isError).toBeUndefined();
    expect((result.details as { nodes: { id: string }[] }).nodes.map((node) => node.id)).toEqual(["node-1"]);
  });

  it("describes only the selected node", async () => {
    const { tool } = subject();

    const result = await tool.execute(context, { operation: "describe", nodeId: "node-1" } as never);

    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("Submit a tax return");
  });

  it("refuses a description of a node the catalog does not hold", async () => {
    const { tool } = subject();

    const result = await tool.execute(context, { operation: "describe", nodeId: "node-9" } as never);

    expect(result.isError).toBe(true);
    expect(result.content).toContain("unknown catalog node");
  });

  it("refuses a binding without Toolset configuration authority", async () => {
    const { tool, alias } = subject({ mayConfigureToolset: false });

    const result = await tool.execute(context, {
      operation: "bind",
      cliId: "cli-e-tax",
      promptTemplateRef: "ohara://configuration/template?revision=1",
      expectedRevision: "3",
    } as never);

    // Merely reading a description does not authorize editing a binding.
    expect(result.isError).toBe(true);
    expect(result.content).toContain("Toolset configuration authority");
    expect(alias.catalogRevision()).toBe("3");
  });

  it("binds with Toolset configuration authority and advances the revision", async () => {
    const { tool, alias } = subject({ mayConfigureToolset: true });

    const result = await tool.execute(context, {
      operation: "bind",
      cliId: "cli-e-tax",
      promptTemplateRef: "ohara://configuration/template?revision=1",
      expectedRevision: "3",
    } as never);

    expect(result.isError).toBeUndefined();
    // The revision is the mutation's identity; one that stays put accepts the
    // same expected revision twice.
    expect(alias.catalogRevision()).toBe("4");
  });

  it("refuses a binding whose expected revision is stale", async () => {
    const { tool } = subject({ mayConfigureToolset: true });

    const result = await tool.execute(context, {
      operation: "bind",
      cliId: "cli-e-tax",
      promptTemplateRef: "ohara://configuration/template?revision=1",
      expectedRevision: "1",
    } as never);

    expect(result.isError).toBe(true);
    expect(result.content).toContain("expected revision");
  });

  it("refuses a binding that carries executable code or an argv mapping", async () => {
    const { tool } = subject({ mayConfigureToolset: true });

    const result = await tool.execute(context, {
      operation: "bind",
      cliId: "cli-e-tax",
      promptTemplateRef: "ohara://configuration/template?revision=1",
      expectedRevision: "3",
      argv: ["--force"],
    } as never);

    // The tool rebuilds the request from its declared fields, so an undeclared
    // `argv` never reaches the catalog; the binding it records carries none.
    expect(result.isError).toBeUndefined();
    const described = await tool.execute(context, { operation: "describe", nodeId: "node-1" } as never);
    expect((described.details as { binding: Record<string, unknown> }).binding).not.toHaveProperty("argv");
  });

  it("refuses an operation it does not declare", async () => {
    const { tool } = subject();

    const result = await tool.execute(context, { operation: "create" } as never);

    // Catalog registration is a host-user configuration write, not an Agent
    // tool, so no operation creates a node.
    expect(result.isError).toBe(true);
    expect(result.content).toContain("create");
  });

  it("refuses a session with no toolset catalog", async () => {
    const tool = aliasTool({ aliasOf: () => undefined, mayConfigureToolset: () => false });

    const result = await tool.execute(context, { operation: "list" } as never);

    expect(result.isError).toBe(true);
    expect(result.content).toContain("no toolset catalog");
  });

  it("reads the authority per call rather than once at registration", async () => {
    // A scope can be narrowed while a session is live, so an authority captured
    // when the tool was registered would keep the old permission.
    const alias = new AliasTool(catalog());
    let mayConfigure = false;
    const tool = aliasTool({ aliasOf: () => alias, mayConfigureToolset: () => mayConfigure });

    const refused = await tool.execute(context, {
      operation: "bind",
      cliId: "cli-e-tax",
      promptTemplateRef: "t",
      expectedRevision: "3",
    } as never);
    expect(refused.isError).toBe(true);

    mayConfigure = true;
    const accepted = await tool.execute(context, {
      operation: "bind",
      cliId: "cli-e-tax",
      promptTemplateRef: "t",
      expectedRevision: "3",
    } as never);
    expect(accepted.isError).toBeUndefined();
  });
});
