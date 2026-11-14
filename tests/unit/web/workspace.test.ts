import { describe, expect, it } from "vitest";
import {
  applyIntent,
  emptyWorkspace,
  openPage,
  type PageIntent,
  type LayoutNode,
  type WorkspaceSnapshot,
} from "../../../web/link/workspace.js";

const runPage = { hostId: "host-1", kind: "run" as const, target: { recordRef: "ohara://execution/run-1?revision=1" }, viewState: {} };

function pageIdsOf(node: LayoutNode): string[] {
  return node.kind === "tabs" ? node.pageIds : [...pageIdsOf(node.first), ...pageIdsOf(node.second)];
}

function opened(): WorkspaceSnapshot {
  return openPage(emptyWorkspace("profile-1"), {
    kind: "open", pageId: "page-run", page: runPage, placement: "tab",
  }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" }).snapshot;
}

describe("workspace layout", () => {
  it("starts on a home page with one focused group", () => {
    const workspace = emptyWorkspace("profile-1");

    expect(workspace.pages.map((page) => page.kind)).toEqual(["home"]);
    expect(workspace.windows).toHaveLength(1);
    expect(workspace.windows[0]?.root.kind).toBe("tabs");
    expect(workspace.windows[0]?.focusedGroupId).toBe(workspace.windows[0]?.root.id);
  });

  it("opens a page as a tab and records one meaningful operation", () => {
    const { snapshot, operation } = openPage(emptyWorkspace("profile-1"), {
      kind: "open", pageId: "page-run", page: runPage, placement: "tab",
    }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" });

    expect(snapshot.pages.map((page) => page.pageId)).toEqual(["page-home", "page-run"]);
    expect(operation).toMatchObject({ kind: "page_open", pageId: "page-run" });
    expect(snapshot.revision).toBe(1);
  });

  it("gives a duplicate view its own identity and reading state", () => {
    const first = opened();
    const { snapshot } = openPage(first, {
      kind: "open", pageId: "page-run-copy", page: { ...runPage, viewState: { anchor: "finding-2" } },
      placement: "tab", duplicateView: true,
    }, { at: "2026-01-02T09:01:00.000Z", operationId: "op-2" });

    const original = snapshot.pages.find((page) => page.pageId === "page-run");
    const copy = snapshot.pages.find((page) => page.pageId === "page-run-copy");
    expect(copy?.target).toEqual(original?.target);
    expect(copy?.viewState).toEqual({ anchor: "finding-2" });
    expect(original?.viewState).toEqual({});
  });

  it("activates an already matching page instead of opening a second one", () => {
    const first = opened();
    const { snapshot, operation } = openPage(first, {
      kind: "open", pageId: "page-ignored", page: runPage, placement: "current",
    }, { at: "2026-01-02T09:01:00.000Z", operationId: "op-2" });

    expect(snapshot.pages).toHaveLength(2);
    expect(operation).toMatchObject({ kind: "page_open", pageId: "page-run" });
  });

  it("splits to the right and keeps the existing group", () => {
    const first = opened();
    const { snapshot } = openPage(first, {
      kind: "open", pageId: "page-report",
      page: { hostId: "host-1", kind: "presentation", target: { recordRef: "ohara://report/r1?revision=1" }, viewState: {} },
      placement: "split-right",
    }, { at: "2026-01-02T09:02:00.000Z", operationId: "op-3" });

    const root = snapshot.windows[0]!.root;
    expect(root.kind).toBe("split");
    if (root.kind !== "split") throw new Error("expected a split");
    expect(root.axis).toBe("horizontal");
    expect(root.ratio).toBeGreaterThan(0);
    expect(root.ratio).toBeLessThan(1);
    expect(root.first.kind).toBe("tabs");
    expect(root.second.kind).toBe("tabs");
  });

  it("collapses an empty split branch when its last tab closes", () => {
    const first = opened();
    const split = openPage(first, {
      kind: "open", pageId: "page-report",
      page: { hostId: "host-1", kind: "presentation", target: { recordRef: "ohara://report/r1?revision=1" }, viewState: {} },
      placement: "split-right",
    }, { at: "2026-01-02T09:02:00.000Z", operationId: "op-3" }).snapshot;

    const { snapshot } = applyIntent(split, { kind: "close", pageId: "page-report" }, { at: "2026-01-02T09:03:00.000Z", operationId: "op-4" });

    expect(snapshot.windows[0]?.root.kind).toBe("tabs");
    expect(snapshot.pages.map((page) => page.pageId)).toEqual(["page-home", "page-run"]);
    expect(snapshot.closedPages.map((page) => page.pageId)).toContain("page-report");
  });

  it("leaves the home view when the last page closes", () => {
    const workspace = emptyWorkspace("profile-1");
    const { snapshot } = applyIntent(workspace, { kind: "close", pageId: "page-home" }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" });

    expect(snapshot.pages.map((page) => page.kind)).toEqual(["home"]);
    expect(snapshot.windows[0]?.root.kind).toBe("tabs");
  });

  it("restores the most recently closed page with its own identity", () => {
    const first = opened();
    const closed = applyIntent(first, { kind: "close", pageId: "page-run" }, { at: "2026-01-02T09:03:00.000Z", operationId: "op-4" }).snapshot;
    const { snapshot } = applyIntent(closed, { kind: "restore_closed" }, { at: "2026-01-02T09:04:00.000Z", operationId: "op-5" });

    expect(snapshot.pages.map((page) => page.pageId)).toContain("page-run");
    expect(snapshot.closedPages.map((page) => page.pageId)).not.toContain("page-run");
  });

  it("clamps a resize ratio instead of storing an unusable layout", () => {
    const first = opened();
    const split = openPage(first, {
      kind: "open", pageId: "page-report",
      page: { hostId: "host-1", kind: "presentation", target: { recordRef: "ohara://report/r1?revision=1" }, viewState: {} },
      placement: "split-right",
    }, { at: "2026-01-02T09:02:00.000Z", operationId: "op-3" }).snapshot;
    const groupId = split.windows[0]!.root.id;

    const { snapshot } = applyIntent(split, { kind: "resize", groupId, ratio: 1.4 }, { at: "2026-01-02T09:03:00.000Z", operationId: "op-4" });

    const root = snapshot.windows[0]!.root;
    if (root.kind !== "split") throw new Error("expected a split");
    expect(root.ratio).toBeLessThan(1);
    expect(root.ratio).toBeGreaterThan(0);
  });

  it("reports an unsupported placement instead of silently dropping the page", () => {
    const result = openPage(emptyWorkspace("profile-1"), {
      kind: "open", pageId: "page-run", page: runPage, placement: "window",
    }, { at: "2026-01-02T09:00:00.000Z", operationId: "op-1" });

    expect(result.unsupported).toBe("window_placement");
    expect(result.snapshot.pages.map((page) => page.pageId)).toEqual(["page-home"]);
  });

  it("keeps a page identity unique across the saved window set", () => {
    const first = opened();
    const { snapshot } = openPage(first, {
      kind: "open", pageId: "page-run", page: runPage, placement: "split-right", duplicateView: true,
    }, { at: "2026-01-02T09:02:00.000Z", operationId: "op-3" });

    const ids = pageIdsOf(snapshot.windows[0]!.root);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("rejects an intent that names an unknown page", () => {
    expect(() => applyIntent(opened(), { kind: "close", pageId: "absent" } as PageIntent, {
      at: "2026-01-02T09:03:00.000Z", operationId: "op-4",
    })).toThrow("unknown_page");
  });
});
