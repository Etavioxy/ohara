import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/**
 * The types two documents declare, checked against the types the code exports.
 *
 * `DEVELOPING.md` §Adding a contract: "If the document and the code disagree, one
 * of them is wrong and the change is not finished until they agree." Agreement kept
 * failing by hand — a union gained a member and the doc was not revised, a field was
 * renamed in code and the doc kept the old name — so the two sides are compared here
 * instead of in review. What this reads is narrow on purpose: the literals after
 * `kind:` and the field names of one declared row, not a general type checker.
 */
const repository = new URL("../../../", import.meta.url);
const read = (path: string) => readFile(fileURLToPath(new URL(path, repository)), "utf8");

/**
 * The text of the declaration that starts at `marker`.
 *
 * A fenced block holds several declarations, so the end is decided by shape: the
 * declaration continues while a line leaves a brace open or while the next line
 * starts another union member. Reading to the closing fence instead would count the
 * next declaration's members as this one's — a superset that can never fail, which
 * is the same as having no check.
 */
function declarationAt(source: string, marker: string): string {
  const start = source.indexOf(marker);
  expect(start, `the document no longer declares ${marker}`).toBeGreaterThanOrEqual(0);
  const lines = source.slice(start).split("\n");
  const kept: string[] = [];
  let depth = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    kept.push(line);
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
    // A member may carry a doc comment between it and the previous one, so a
    // comment line keeps the declaration open until the next member or its end.
    const next = (lines[index + 1] ?? "").trimStart();
    const continues = next.startsWith("|") || next.startsWith("/**") || next.startsWith("*");
    if (index > 0 && depth <= 0 && !continues) break;
  }
  return kept.join("\n");
}

/**
 * The literals a declaration's `kind:` lines name.
 *
 * Only the right-hand side of `kind:` is read, because a union also quotes values
 * that are not kinds — `navigate` carries `direction: "back" | "forward"` — and
 * counting those would compare two different questions.
 */
function kindsAt(source: string, marker: string): string[] {
  const declaration = declarationAt(source, marker);
  const kinds = [...declaration.matchAll(/kind:\s*([^;,}]+)/g)]
    .flatMap((match) => [...match[1]!.matchAll(/"([a-z_]+)"/g)].map((literal) => literal[1]!));
  return [...new Set(kinds)].sort();
}

/** Every quoted literal in a declaration, which is how a string union reads. */
function literalsAt(source: string, marker: string): string[] {
  const declaration = declarationAt(source, marker);
  return [...new Set([...declaration.matchAll(/"([a-z_]+)"/g)].map((literal) => literal[1]!))].sort();
}

/**
 * The field names an interface declaration lists, at its own level.
 *
 * Comments are removed first: prose inside an interface mentions words followed by
 * a colon, and counting those would report field names nobody declared — the same
 * class of false result as reading one declaration too far.
 */
function fieldsAt(source: string, marker: string): string[] {
  const declaration = declarationAt(source, marker);
  const body = declaration
    .slice(declaration.indexOf("{") + 1, declaration.lastIndexOf("}"))
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  return [...body.matchAll(/^\s{2}([a-zA-Z][a-zA-Z0-9]*)\??:/gm)].map((match) => match[1]!).sort();
}

/**
 * The field names a one-line interface declaration lists.
 *
 * Comments are removed first, for the same reason as in `fieldsAt`: prose that
 * happens to contain a colon would otherwise be read as a declared field.
 */
function fieldNames(body: string): string[] {
  const code = body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*/g, "");
  return [...code.matchAll(/([a-zA-Z][a-zA-Z0-9]*)\s*[?]?:/g)].map((match) => match[1]!).sort();
}

describe("the workspace contract's declared types", () => {
  it("lists the same view intents as the reducer", async () => {
    const documented = kindsAt(await read("docs/app-workspace.md"), "type ViewIntent =");
    const implemented = kindsAt(await read("app/link/workspace.ts"), "export type ViewIntent =");

    expect(documented, "the documented view intents and the reducer's disagree").toEqual(implemented);
  });

  it("lists every view intent the journal can record as a kind", async () => {
    // `WorkspaceOperationKind` is a union of bare strings rather than of member
    // objects, so it is read by quote instead of by `kind:`.
    const documented = literalsAt(await read("docs/app-workspace.md"), "interface WorkspaceOperation {");
    const implemented = literalsAt(await read("app/link/workspace.ts"), "export type WorkspaceOperationKind =");

    // The journal documents the window operations whose engine support the plan
    // records as a gap (`window_open` … `window_move`); everything else has to
    // agree. The exception is named here rather than folded into the comparison,
    // so closing that gap means deleting these three lines.
    const documentedOnly = documented.filter((kind) => !implemented.includes(kind));
    expect(documentedOnly, "documented operation kinds the journal cannot record").toEqual([
      "window_close", "window_move", "window_open",
    ]);
    expect(documented.filter((kind) => implemented.includes(kind))).toEqual(implemented);
  });

  it("declares the journal fields the engine writes", async () => {
    // The journal is what a replay reads back, so a field the document names and
    // the record cannot hold is a replay that silently loses it.
    const documented = fieldsAt(await read("docs/app-workspace.md"), "interface WorkspaceOperation {");
    const implemented = fieldsAt(await read("app/link/workspace.ts"), "export interface WorkspaceOperation {");

    // `windowId` is the fourth window-operation field with no intent to fill it;
    // the plan records it beside the three kinds. No build opens a second window,
    // so no record can name one. Closing that gap means deleting this line.
    expect(documented.filter((field) => !implemented.includes(field)), "journal fields the engine cannot write")
      .toEqual(["windowId"]);
    expect(documented.filter((field) => implemented.includes(field))).toEqual(implemented);
  });

  it("declares the snapshot fields the reducer keeps", async () => {
    // The snapshot is what a device profile stores, so a field only one side knows
    // is either dropped on the way out or read as absent on the way in. The two
    // exceptions are named below rather than filtered silently.
    const documented = fieldsAt(await read("docs/app-workspace.md"), "interface WorkspaceSnapshot {");
    const implemented = fieldsAt(await read("app/link/workspace.ts"), "export interface WorkspaceSnapshot {");

    // `closedWindows` and a window's `presentation` are window operations, which the
    // reducer has no intent for; the plan records that as a gap for stage 6. The
    // reducer keeps closed *views* instead, which reopening a tab reads.
    expect(documented.filter((field) => field === "closedWindows")).toEqual(["closedWindows"]);
    expect(implemented.filter((field) => field === "closedViews")).toEqual(["closedViews"]);
    expect(documented.filter((field) => field !== "closedWindows"))
      .toEqual(implemented.filter((field) => field !== "closedViews"));
  });

  it("declares the view model fields the derivation returns", async () => {
    // The view model is the whole interface between the data link and the
    // renderer, so a field the derivation returns and the document omits is a
    // contract a component can read and no reader can find.
    const documented = fieldsAt(await read("docs/views/run-workspace.md"), "interface WorkspaceViewModel {");
    const implemented = fieldsAt(await read("app/link/view-model.ts"), "export interface WorkspaceViewModel {");

    expect(documented, "the documented view model fields and the derived ones disagree").toEqual(implemented);
  });

  it("declares the view inputs the derivation requires", async () => {
    // Required inputs are the omission guard: a caller that forgets one gets a
    // compile error, and a document that forgets one hides the requirement.
    const documented = fieldsAt(await read("docs/views/run-workspace.md"), "interface ViewInputs {");
    const implemented = fieldsAt(await read("app/link/view-model.ts"), "export interface ViewInputs {");

    expect(documented, "the documented view inputs and the required ones disagree").toEqual(implemented);
  });

  it("declares the pending row with the fields the code stores", async () => {
    const doc = await read("docs/views/run-workspace.md");
    const line = doc.match(/\n\s*pending: (\{[^}]*\})\[\]/);
    expect(line, "docs/views/run-workspace.md no longer declares pending").not.toBeNull();

    // The stored interface is `PendingRequest`, which extends the key: both halves
    // are the row's fields.
    const requests = await read("app/link/pending-requests.ts");
    const key = requests.match(/export interface PendingRequestKey \{([\s\S]*?)\n\}/);
    const entry = requests.match(/export interface PendingRequest extends PendingRequestKey \{([\s\S]*?)\n\}/);
    expect(key, "app/link/pending-requests.ts no longer declares PendingRequestKey").not.toBeNull();
    expect(entry, "app/link/pending-requests.ts no longer declares PendingRequest").not.toBeNull();

    // The doc declares the row the view model carries; the stored interface also
    // records which half of the pair it is answering, which the doc does not model.
    expect(fieldNames(line![1]!), "the documented pending fields and the stored ones disagree")
      .toEqual([...fieldNames(key![1]!), ...fieldNames(entry![1]!)].sort());
  });
});
