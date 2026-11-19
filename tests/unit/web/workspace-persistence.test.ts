import { IDBFactory } from "fake-indexeddb";
import { expect, it } from "vitest";
import { openWorkspaceSession, openWorkspacePersistence } from "../../../app/link/workspace-persistence.js";
import { applyIntent, emptyWorkspace } from "../../../app/link/workspace.js";

it("restores submitted search criteria without retaining results or changing other views", async () => {
  const persistence = await openWorkspacePersistence(new IDBFactory());
  const initial = emptyWorkspace("profile");
  const context = { at: "2026-01-02T09:00:00Z", operationId: "search" };
  try {
    const opened = applyIntent(initial, { kind: "open", viewId: "search", placement: "tab",
      view: { kind: "search", hostId: "host", target: {}, viewState: {} } }, context).snapshot;
    const criteria = { text: "notes", kind: "memory" as const, hits: [{ excerpt: "not durable" }] };
    const { snapshot, operation } = applyIntent(opened, { kind: "search_filters", viewId: "search", criteria }, context);
    expect(operation).toMatchObject({ kind: "filter_change", viewId: "search" });
    const session = await openWorkspaceSession(initial, persistence);
    expect(await session.save(snapshot, operation)).toBe(true);
    const { snapshot: restored } = await openWorkspaceSession(initial, persistence);
    expect(restored.views.map((view) => view.viewState)).toEqual([{}, { text: "notes", kind: "memory" }]);
  } finally {
    persistence.close();
  }
});

it("keeps revisioned draft bodies separate from snapshots and other profiles", async () => {
  const factory = new IDBFactory();
  const first = await openWorkspacePersistence(factory);
  const second = await openWorkspacePersistence(factory);
  const draft = { draftRef: "draft-1", text: "local only", updatedAt: "2026-01-02T09:00:00Z" };
  try {
    expect(await first.saveDraft("profile", draft, null)).toEqual({ ...draft, revision: 1 });
    expect(await second.saveDraft("profile", { ...draft, text: "competing" }, null)).toBeUndefined();
    expect(await second.saveDraft("profile", { ...draft, text: "next" }, 1)).toMatchObject({ revision: 2 });
    expect(await first.readDraft("profile", draft.draftRef)).toMatchObject({ text: "next", revision: 2 });
    expect(await first.readDraft("another-profile", draft.draftRef)).toBeUndefined();
    const snapshot = emptyWorkspace("profile");
    expect(await first.save(snapshot, null)).toBe("saved");
    expect(await first.load("profile")).toEqual({ snapshot, operations: [] });
    expect(await first.discardDraft("profile", draft.draftRef, 1)).toBe(false);
    expect(await first.discardDraft("profile", draft.draftRef, 2)).toBe(true);
    expect(await second.readDraft("profile", draft.draftRef)).toBeUndefined();
  } finally {
    first.close();
    second.close();
  }
});

it("keeps saved workspaces readable after adding the draft store", async () => {
  const factory = new IDBFactory();
  const initial = emptyWorkspace("legacy-profile");
  await new Promise<void>((resolve, reject) => {
    const legacy = factory.open("ohara-workspace", 1);
    legacy.onupgradeneeded = () => {
      legacy.result.createObjectStore("snapshots", { keyPath: "profileId" }).put(initial);
      legacy.result.createObjectStore("operations", { keyPath: ["profileId", "revision"] }).createIndex("profile", "profileId");
    };
    legacy.onerror = () => reject(legacy.error);
    legacy.onsuccess = () => { legacy.result.close(); resolve(); };
  });
  const upgraded = await openWorkspacePersistence(factory);
  try {
    expect(await upgraded.load(initial.profileId)).toEqual({ snapshot: initial, operations: [] });
    expect(await upgraded.readDraft(initial.profileId, "uncreated")).toBeUndefined();
  } finally {
    upgraded.close();
  }
});

it("serializes pending changes and restores the last committed workspace", async () => {
  const persistence = await openWorkspacePersistence(new IDBFactory());
  try {
    const initial = emptyWorkspace("profile");
    const session = await openWorkspaceSession(initial, persistence);
    const first = session.save({ ...initial, revision: 1 });
    const second = session.save({ ...initial, revision: 2 });
    expect(await Promise.all([first, second])).toEqual([true, true]);
    const restored = await openWorkspaceSession(initial, persistence);
    expect(restored.snapshot.revision).toBe(2);
    expect(await session.save({ ...initial, revision: 3 })).toBe(true);
    expect(await restored.save({ ...initial, revision: 3 })).toBe(false);
    expect(await restored.save({ ...initial, revision: 4 })).toBe(false);
  } finally {
    persistence.close();
  }
});

it("refuses duplicate placements without overwriting saved data", async () => {
  const persistence = await openWorkspacePersistence(new IDBFactory());
  const initial = emptyWorkspace("profile");
  const invalid = { ...initial, windows: initial.windows.map((window) => ({ ...window,
    root: { kind: "tabs" as const, id: window.focusedGroupId, viewIds: ["view-home", "view-home"] },
  })) };
  try {
    expect(await persistence.save(invalid, null)).toBe("saved");
    await expect(openWorkspaceSession(initial, persistence)).rejects.toThrow("Invalid workspace layout");
    expect((await persistence.load(initial.profileId))?.snapshot).toEqual(invalid);
  } finally {
    persistence.close();
  }
});

it("leaves a workspace from a newer schema intact", async () => {
  const persistence = await openWorkspacePersistence(new IDBFactory());
  const initial = emptyWorkspace("profile");
  const newer = { ...initial, schemaVersion: initial.schemaVersion + 1 };
  try {
    expect(await persistence.save(newer, null)).toBe("saved");
    await expect(openWorkspaceSession(initial, persistence)).rejects.toThrow("Unsupported workspace format");
    expect((await persistence.load(initial.profileId))?.snapshot).toEqual(newer);
  } finally {
    persistence.close();
  }
});

it("commits the workspace and journal together and refuses a competing revision", async () => {
  const factory = new IDBFactory();
  const first = await openWorkspacePersistence(factory);
  const second = await openWorkspacePersistence(factory);
  const initial = emptyWorkspace("profile");
  const { snapshot, operation } = applyIntent(initial, { kind: "request_submitted", hostId: "host", requestId: "request" },
    { at: "2026-01-02T09:00:00Z", operationId: "submitted" });
  if (!operation) throw new Error("expected a recorded submission");
  try {
    expect(await first.save(snapshot, null, operation)).toBe("saved");
    expect(await second.save({ ...initial, revision: 1 }, null)).toBe("conflict");
    const settlement = applyIntent(snapshot, { kind: "request_settled", hostId: "host", requestId: "request" },
      { at: "2026-01-02T09:01:00Z", operationId: "settled" });
    if (!settlement.operation) throw new Error("expected a recorded settlement");
    const uncloneableOperation = { ...settlement.operation, diagnostic: () => undefined };
    await expect(first.save(settlement.snapshot, snapshot.revision, uncloneableOperation)).rejects.toThrow();
    expect(await second.load(initial.profileId)).toEqual({ snapshot, operations: [operation] });
    expect(await second.save(settlement.snapshot, snapshot.revision, settlement.operation)).toBe("saved");
    expect(await first.load(initial.profileId)).toEqual({ snapshot: settlement.snapshot, operations: [operation, settlement.operation] });
    expect(await second.load("other-profile")).toBeUndefined();
  } finally {
    first.close();
    second.close();
  }
});
