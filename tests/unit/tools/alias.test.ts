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

/** A caller that may change a binding. */
const configuring = { mayConfigureToolset: true };
/** A caller that may only read. */
const reading = { mayConfigureToolset: false };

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

    expect(() => alias.execute({ operation: "execute" } as never, configuring)).toThrow(AliasError);
  });

  it("binds a CLI with an expected revision and records the mutation", () => {
    const alias = new AliasTool(catalog());

    const binding = alias.bind(
      { cliId: "cli-e-tax", promptTemplateRef: "ohara://configuration/template?revision=1", expectedRevision: "3" },
      configuring,
    );

    expect(binding.cliId).toBe("cli-e-tax");
    expect(alias.describe("node-1").binding?.promptTemplateRef).toBe("ohara://configuration/template?revision=1");
  });

  it("rejects a bind whose expected revision is stale", () => {
    const alias = new AliasTool(catalog());

    expect(() =>
      alias.bind({ cliId: "cli-e-tax", promptTemplateRef: "t", expectedRevision: "2" }, configuring),
    ).toThrow(/revision/);
  });

  it("does not let a read of a description authorize editing a binding", () => {
    const alias = new AliasTool(catalog());
    alias.describe("node-1");

    expect(() =>
      alias.bind({ cliId: "cli-e-tax", promptTemplateRef: "t", expectedRevision: "3" }, reading),
    ).toThrow(/authority/);
  });

  it("takes the authority from the call rather than from the catalog", () => {
    // One catalog serves every session, so an authority captured at
    // construction would answer for whichever session built it. The same
    // catalog therefore accepts a write from a configuring caller and refuses
    // one from a reading caller.
    const alias = new AliasTool(catalog());

    expect(() =>
      alias.bind({ cliId: "cli-e-tax", promptTemplateRef: "t", expectedRevision: "3" }, reading),
    ).toThrow(/authority/);
    expect(() =>
      alias.bind({ cliId: "cli-e-tax", promptTemplateRef: "t", expectedRevision: "3" }, configuring),
    ).not.toThrow();
  });

  it("cannot create a catalog node", () => {
    const alias = new AliasTool(catalog());

    expect(() => alias.execute({ operation: "add", node: {} } as never, configuring)).toThrow(AliasError);
  });

  it("unbinds with an expected revision", () => {
    const alias = new AliasTool(catalog());
    alias.bind({ cliId: "cli-e-tax", promptTemplateRef: "t", expectedRevision: "3" }, configuring);

    alias.unbind({ cliId: "cli-e-tax", expectedRevision: alias.catalogRevision() }, configuring);

    expect(alias.describe("node-1").binding).toBeUndefined();
  });

  it("does not advance the revision for an unbind that removes nothing", () => {
    // `docs/tool-execution.md` §Alias tool: `bind` and `unbind` "compare the
    // expected revision and record the mutation." An unbind that removed nothing
    // is not a mutation, so a revision that moved would make the next writer's
    // expected revision stale for a write that never happened.
    const alias = new AliasTool(catalog());
    const before = alias.catalogRevision();

    expect(() => alias.unbind({ cliId: "cli-absent", expectedRevision: before }, configuring)).toThrow(
      /no binding to remove/,
    );
    expect(alias.catalogRevision()).toBe(before);
  });

  it("advances the catalog revision on every accepted mutation", () => {
    // A revision that never advances accepts the same expected revision twice,
    // so two writers editing from one read both succeed and the second silently
    // overwrites the first.
    const alias = new AliasTool(catalog());
    const before = alias.catalogRevision();

    alias.bind({ cliId: "cli-e-tax", promptTemplateRef: "t", expectedRevision: before }, configuring);
    const afterBind = alias.catalogRevision();

    expect(afterBind).not.toBe(before);
    expect(() =>
      alias.bind({ cliId: "cli-pdfcpu", promptTemplateRef: "t", expectedRevision: before }, configuring),
    ).toThrow(/revision/);

    alias.unbind({ cliId: "cli-e-tax", expectedRevision: afterBind }, configuring);
    expect(alias.catalogRevision()).not.toBe(afterBind);
  });

  it("records the revision a binding was made at", () => {
    const alias = new AliasTool(catalog());

    const binding = alias.bind(
      {
        cliId: "cli-e-tax",
        promptTemplateRef: "ohara://configuration/template?revision=1",
        expectedRevision: alias.catalogRevision(),
      },
      configuring,
    );

    expect(binding.revision).toBe(alias.catalogRevision());
  });

  it("rejects a binding that carries executable code or an argv mapping", () => {
    const alias = new AliasTool(catalog());

    expect(() =>
      alias.bind(
        {
          cliId: "cli-e-tax",
          promptTemplateRef: "t",
          expectedRevision: "3",
          argv: ["submit"],
        } as never,
        configuring,
      ),
    ).toThrow(/argv/);
  });
});
