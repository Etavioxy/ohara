import { describe, expect, it } from "vitest";
import {
  isCommandPathAdmitted,
  resolveCatalogPath,
  InvocationEntryError,
} from "../../../src/tools/invocation-entry.js";

const catalog = {
  root: "/srv/toolset",
  commandPaths: ["finance/tax/*", "work/design/client-a/pdfcpu"],
  categories: new Set(["finance", "finance/tax", "work", "work/design", "work/design/client-a"]),
  executables: new Set([
    "finance/tax/e-tax",
    "finance/tax/vat",
    "work/design/client-a/pdfcpu",
    "work/design/client-a/inkscape",
  ]),
};

describe("resolveCatalogPath", () => {
  it("resolves an executable path and passes the remaining argv through unchanged", () => {
    const resolved = resolveCatalogPath(catalog, "finance/tax/e-tax", ["submit", "return.csv"]);

    expect(resolved.kind).toBe("executable");
    if (resolved.kind !== "executable") return;
    expect(resolved.executable).toBe("/srv/toolset/finance/tax/e-tax");
    expect(resolved.argv).toEqual(["submit", "return.csv"]);
  });

  it("treats a category as a discovery request and executes nothing", () => {
    const resolved = resolveCatalogPath(catalog, "work/design", []);

    expect(resolved.kind).toBe("category");
    if (resolved.kind !== "category") return;
    expect(resolved.children).toEqual(["client-a"]);
  });

  it("rejects a path that escapes the toolset root", () => {
    expect(() => resolveCatalogPath(catalog, "../../etc/passwd", [])).toThrow(InvocationEntryError);
  });

  it("rejects an absolute path", () => {
    expect(() => resolveCatalogPath(catalog, "/etc/passwd", [])).toThrow(InvocationEntryError);
  });

  it("rejects a path outside the authorized commandPaths", () => {
    expect(() => resolveCatalogPath({ ...catalog, commandPaths: ["finance/tax/*"] }, "work/design/client-a/pdfcpu", [])).toThrow(
      InvocationEntryError,
    );
  });

  it("reports an unregistered path and an ungranted one in the same words", () => {
    // A caller with no grant must not learn which paths exist. Two different
    // refusals for the same request are an existence oracle: ask for every path,
    // and the wording separates the registered ones from the rest.
    const refusedForNoGrant = { ...catalog, commandPaths: [] };
    const ungranted = messageOf(() => resolveCatalogPath(refusedForNoGrant, "finance/tax/e-tax", []));
    const unregistered = messageOf(() => resolveCatalogPath(refusedForNoGrant, "finance/tax/nope", []));

    expect(ungranted.replace("e-tax", "?" )).toBe(unregistered.replace("nope", "?"));
    expect(ungranted).not.toMatch(/registered|commandPaths|authorized/);
  });

  it("withholds a category's children from a caller that is not admitted to it", () => {
    expect(() => resolveCatalogPath({ ...catalog, commandPaths: [] }, "finance/tax", [])).toThrow(InvocationEntryError);
  });

  it("admits every executable filed under a category grant", () => {
    const resolved = resolveCatalogPath({ ...catalog, commandPaths: ["finance/tax/*"] }, "finance/tax/vat", []);

    expect(resolved.kind).toBe("executable");
  });

  it("admits only the executables filed directly under the granted category", () => {
    // `*` occupies the final segment. `finance/*` covers what is filed under
    // `finance`; it does not reach into a subcategory, which is a different
    // grant. The same rule applies one level down: `finance/tax/*` covers what
    // is filed under `finance/tax`, not what is filed under `finance/tax/sub`.
    const deeper = {
      ...catalog,
      categories: new Set([...catalog.categories, "finance/tax/sub"]),
      executables: new Set([...catalog.executables, "finance/tax/sub/e-tax"]),
    };

    expect(isCommandPathAdmitted(["finance/*"], "finance/tax/e-tax")).toBe(false);
    expect(isCommandPathAdmitted(["finance/tax/*"], "finance/tax/sub/e-tax")).toBe(false);
    expect(resolveCatalogPath(deeper, "finance/tax/e-tax", []).kind).toBe("executable");
    expect(() => resolveCatalogPath({ ...deeper, commandPaths: ["finance/tax/*"] }, "finance/tax/sub/e-tax", [])).toThrow(
      InvocationEntryError,
    );
    expect(resolveCatalogPath({ ...deeper, commandPaths: ["finance/tax/sub/*"] }, "finance/tax/sub/e-tax", []).kind).toBe(
      "executable",
    );
  });

  it("does not admit a subcommand tree, because subcommands are argv", () => {
    expect(() =>
      resolveCatalogPath({ ...catalog, commandPaths: ["finance/tax/e-tax"] }, "finance/tax/e-tax/submit", []),
    ).toThrow(InvocationEntryError);
  });

  it("rejects an unregistered executable", () => {
    expect(() => resolveCatalogPath(catalog, "finance/tax/unknown", [])).toThrow(InvocationEntryError);
  });

  it("rejects an empty path", () => {
    expect(() => resolveCatalogPath(catalog, "", [])).toThrow(InvocationEntryError);
  });

  it("rejects a path with an empty segment", () => {
    expect(() => resolveCatalogPath(catalog, "finance//e-tax", [])).toThrow(InvocationEntryError);
  });

  it("rejects a path that a resolution would change", () => {
    expect(() => resolveCatalogPath(catalog, "finance/./tax/e-tax", [])).toThrow(InvocationEntryError);
    expect(() => resolveCatalogPath(catalog, "finance/tax/../tax/e-tax", [])).toThrow(InvocationEntryError);
  });

  it("matches against the resolved path, not the caller's string", () => {
    expect(() => resolveCatalogPath(catalog, "./finance/tax/e-tax", [])).toThrow(InvocationEntryError);
  });
});

function messageOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("the action was expected to throw");
}
