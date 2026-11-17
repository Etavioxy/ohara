import { describe, expect, it } from "vitest";
import { AliasTool, AliasError } from "../../../src/tools/alias.js";

const catalog = () => ({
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
    {
      id: "node-2",
      cliId: "cli-pdfcpu",
      classificationPath: ["work", "design", "client-a", "pdfcpu"],
      desc: {
        purpose: "Validate a PDF",
        usage: "pdfcpu validate <file>",
        inputs: "a PDF file",
        outputs: "validation status",
        dependencies: [],
        sideEffects: [],
        failureBehavior: "exits non-zero on an invalid file",
      },
      traits: { effects: ["read" as const], resourceClasses: ["filesystem"] },
      revision: "1",
    },
  ],
  bindings: [] as { cliId: string; promptTemplateRef: string; revision: string }[],
  revision: "3",
});

describe("AliasTool", () => {
  it("lists readable catalog nodes with purposes", () => {
    const alias = new AliasTool(catalog());

    const listed = alias.list();

    expect(listed.map((node) => node.id)).toEqual(["node-1", "node-2"]);
    expect(listed[0]?.desc.purpose).toBe("Submit a tax return");
  });

  it("reports a node's availability so a caller can tell it from a denial", () => {
    // `docs/tool-execution.md` §CLI descriptions: "Dependencies and availability
    // are resolved in the actual execution environment without exposing
    // credential values or private installation paths." `list` reports it, so
    // "not installed" and "not granted" stay distinct answers.
    const alias = new AliasTool({
      ...catalog(),
      nodes: [
        { ...catalog().nodes[0]!, available: true },
        { ...catalog().nodes[1]!, available: false },
      ],
    });

    expect(alias.list().map((node) => node.available)).toEqual([true, false]);
  });

  it("describes only the selected node rather than the whole catalog", () => {
    const alias = new AliasTool(catalog());

    const described = alias.describe("node-2");

    expect(described.nodeId).toBe("node-2");
    expect(described.desc.purpose).toBe("Validate a PDF");
    expect(described.renderedGuidance).toContain("pdfcpu");
    expect(described.renderedGuidance).not.toContain("e-tax");
  });

  it("rejects an undeclared operation rather than passing it through", () => {
    const alias = new AliasTool(catalog());

    expect(() => alias.execute({ operation: "execute" } as never)).toThrow(AliasError);
  });

  it("binds a CLI with an expected revision and records the mutation", () => {
    const alias = new AliasTool(catalog(), { mayConfigureToolset: true });

    const binding = alias.bind({ cliId: "cli-e-tax", promptTemplateRef: "ohara://configuration/template?revision=1", expectedRevision: "3" });

    expect(binding.cliId).toBe("cli-e-tax");
    expect(alias.describe("node-1").binding?.promptTemplateRef).toBe("ohara://configuration/template?revision=1");
  });

  it("rejects a bind whose expected revision is stale", () => {
    const alias = new AliasTool(catalog(), { mayConfigureToolset: true });

    expect(() =>
      alias.bind({ cliId: "cli-e-tax", promptTemplateRef: "t", expectedRevision: "2" }),
    ).toThrow(/revision/);
  });

  it("does not let a read of a description authorize editing a binding", () => {
    const alias = new AliasTool(catalog());
    alias.describe("node-1");

    expect(() => alias.bind({ cliId: "cli-e-tax", promptTemplateRef: "t", expectedRevision: "3" })).toThrow(
      /authority/,
    );
  });

  it("cannot create a catalog node", () => {
    const alias = new AliasTool(catalog());

    expect(() => alias.execute({ operation: "add", node: {} } as never)).toThrow(AliasError);
  });

  it("unbinds with an expected revision", () => {
    const alias = new AliasTool(catalog(), { mayConfigureToolset: true });
    alias.bind({ cliId: "cli-e-tax", promptTemplateRef: "t", expectedRevision: "3" });

    alias.unbind({ cliId: "cli-e-tax", expectedRevision: alias.catalogRevision() });

    expect(alias.describe("node-1").binding).toBeUndefined();
  });

  it("advances the catalog revision on every accepted mutation", () => {
    // A revision that never advances accepts the same expected revision twice,
    // so two writers editing from one read both succeed and the second silently
    // overwrites the first.
    const alias = new AliasTool(catalog(), { mayConfigureToolset: true });
    const before = alias.catalogRevision();

    alias.bind({ cliId: "cli-e-tax", promptTemplateRef: "t", expectedRevision: before });
    const afterBind = alias.catalogRevision();

    expect(afterBind).not.toBe(before);
    expect(() => alias.bind({ cliId: "cli-pdfcpu", promptTemplateRef: "t", expectedRevision: before })).toThrow(
      /revision/,
    );

    alias.unbind({ cliId: "cli-e-tax", expectedRevision: afterBind });
    expect(alias.catalogRevision()).not.toBe(afterBind);
  });

  it("records the revision a binding was made at", () => {
    const alias = new AliasTool(catalog(), { mayConfigureToolset: true });

    const binding = alias.bind({
      cliId: "cli-e-tax",
      promptTemplateRef: "ohara://configuration/template?revision=1",
      expectedRevision: alias.catalogRevision(),
    });

    expect(binding.revision).toBe(alias.catalogRevision());
  });

  it("rejects a binding that carries executable code or an argv mapping", () => {
    const alias = new AliasTool(catalog(), { mayConfigureToolset: true });

    expect(() =>
      alias.bind({
        cliId: "cli-e-tax",
        promptTemplateRef: "t",
        expectedRevision: "3",
        argv: ["submit"],
      } as never),
    ).toThrow(/argv/);
  });
});
