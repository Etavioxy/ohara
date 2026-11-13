import { describe, expect, it } from "vitest";
import { resolveCatalogPath, InvocationEntryError } from "../../../src/tools/invocation-entry.js";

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
      /commandPaths/,
    );
  });

  it("admits every executable filed under a category grant", () => {
    const resolved = resolveCatalogPath({ ...catalog, commandPaths: ["finance/tax/*"] }, "finance/tax/vat", []);

    expect(resolved.kind).toBe("executable");
  });

  it("does not admit a subcommand tree, because subcommands are argv", () => {
    expect(() =>
      resolveCatalogPath({ ...catalog, commandPaths: ["finance/tax/e-tax"] }, "finance/tax/e-tax/submit", []),
    ).toThrow(InvocationEntryError);
  });

  it("rejects an unregistered executable", () => {
    expect(() => resolveCatalogPath(catalog, "finance/tax/unknown", [])).toThrow(/not registered/);
  });

  it("rejects an empty path", () => {
    expect(() => resolveCatalogPath(catalog, "", [])).toThrow(InvocationEntryError);
  });

  it("rejects a path with an empty segment", () => {
    expect(() => resolveCatalogPath(catalog, "finance//e-tax", [])).toThrow(InvocationEntryError);
  });

  it("matches against the resolved path, not the caller's string", () => {
    expect(() => resolveCatalogPath(catalog, "./finance/tax/e-tax", [])).toThrow(InvocationEntryError);
  });
});
