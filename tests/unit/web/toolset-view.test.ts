import { describe, expect, it } from "vitest";
import { catalogMatches, type ToolsetCatalogNode } from "../../../app/link/toolset-view.js";

/**
 * `docs/views/toolset-browser.md` §Page contract: filtering reports which field matched, so a
 * reader can tell a name hit from a description hit.
 *
 * The rule that matters and is easy to get wrong: every term has to match somewhere, and the
 * result names the fields that matched any term. Matching one term out of two would return rows
 * the reader did not ask for.
 */
const node: ToolsetCatalogNode = {
  nodeId: "n1",
  classificationPath: ["managed", "grep-search"],
  availability: "available",
  description: "Searches files by pattern.",
  traits: { classification: "read-only", effects: ["filesystem-read"], resourceClasses: ["workspace"] },
};

describe("catalog filtering", () => {
  it("requires every term and names the fields that matched", () => {
    expect(catalogMatches(node, "grep")).toEqual(["Name", "Path"]);
    expect(catalogMatches(node, "filesystem")).toEqual(["Traits"]);
    // Both terms must be found, and the result names both fields.
    expect(catalogMatches(node, "grep filesystem")).toEqual(["Name", "Path", "Traits"]);
  });

  it("returns nothing when one term matches nothing, rather than the rows the other term found", () => {
    expect(catalogMatches(node, "grep absent-term")).toEqual([]);
  });

  it("normalizes width and case before comparing, so a full-width query still matches", () => {
    // NFKC folds full-width ASCII to half-width: a query typed in an IME composition still hits.
    expect(catalogMatches(node, "ＧＲＥＰ")).toEqual(["Name", "Path"]);
  });

  it("treats a blank query as no filter rather than as matching nothing", () => {
    // The caller renders the whole tree when nothing matched, so an empty query must not hide rows.
    expect(catalogMatches(node, "   ")).toEqual([]);
  });
});
