import { IDBFactory } from "fake-indexeddb";
import { expect, it } from "vitest";
import { openWorkspaceSession, openWorkspacePersistence } from "../../../app/link/workspace-persistence.js";
import { applyIntent, emptyWorkspace } from "../../../app/link/workspace.js";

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
