import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { buildSessionBranchConstructor } from "../../../src/host/session-branch.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-branch-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/run-lifecycle.md` §Checkpoints: "The host resolves the retained native
 * snapshot and uses its SessionManager's `createBranchedSession(resumeEntryId)`."
 *
 * `SessionManager.createBranchedSession` is the only thing that produces a real
 * native session file containing the path to the resumed entry. A fabricated path
 * would start a generation whose session file does not exist, and the first prompt
 * would fail instead of continuing.
 */
describe("constructing a native branch", () => {
  it("writes a real session file containing the path to the resumed entry", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const sessions = join(dir, "sessions");

    // A real session with two turns, recorded the way the host records one: the
    // native index is what maps a session id and entry id back to the file.
    const manager = SessionManager.create(dir, sessions);
    manager.appendMessage({ role: "user", content: "first" } as never);
    manager.appendMessage({ role: "assistant", content: "second" } as never);
    const leafId = manager.getLeafId()!;
    const sessionId = manager.getSessionId();
    const file = manager.getSessionFile()!;
    for (const [position, entry] of manager.getEntries().entries()) {
      store.recordNativeEntry({
        sessionId,
        entryId: entry.id,
        position,
        sessionLocator: file,
        ...(entry.parentId === null ? {} : { parentEntryId: entry.parentId }),
      });
    }

    const constructBranch = buildSessionBranchConstructor(store);
    const branchPath = constructBranch(sessionId, leafId);

    expect(branchPath, "no branch session file was produced").toBeDefined();
    expect(branchPath).not.toBe(file);
    // The branch is opened to prove it is a session file the SDK accepts, rather
    // than a path that happens to exist.
    const branched = SessionManager.open(branchPath!);
    expect(branched.getEntries().map((entry) => entry.id)).toContain(leafId);
    await store.close();
  });

  it("returns undefined for an entry the store has never recorded", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const constructBranch = buildSessionBranchConstructor(store);

    // A checkpoint whose session was never indexed is not resumable. Returning a
    // path here would start a generation from nothing.
    expect(constructBranch("session-unknown", "entry-unknown")).toBeUndefined();
    await store.close();
  });

  it("returns undefined when the recorded file is gone", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const sessions = join(dir, "sessions");
    const manager = SessionManager.create(dir, sessions);
    manager.appendMessage({ role: "user", content: "only" } as never);
    const file = manager.getSessionFile()!;
    const leafId = manager.getLeafId()!;
    for (const [position, entry] of manager.getEntries().entries()) {
      store.recordNativeEntry({
        sessionId: manager.getSessionId(), entryId: entry.id, position, sessionLocator: file,
        ...(entry.parentId === null ? {} : { parentEntryId: entry.parentId }),
      });
    }
    const constructBranch = buildSessionBranchConstructor(store);
    await rm(file, { force: true });

    // The index says where the file was; the filesystem says it is not there. The
    // answer is "not resumable", not an exception from inside the SDK.
    expect(constructBranch(manager.getSessionId(), leafId)).toBeUndefined();
    await store.close();
  });

  it("does not throw when the entry belongs to a different session's file", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const sessions = join(dir, "sessions");
    const first = SessionManager.create(dir, sessions);
    first.appendMessage({ role: "user", content: "first session" } as never);
    const second = SessionManager.create(dir, sessions);
    second.appendMessage({ role: "user", content: "second session" } as never);
    const firstFile = first.getSessionFile()!;
    const secondSessionId = second.getSessionId();
    for (const [position, entry] of first.getEntries().entries()) {
      store.recordNativeEntry({
        sessionId: first.getSessionId(), entryId: entry.id, position, sessionLocator: firstFile,
        ...(entry.parentId === null ? {} : { parentEntryId: entry.parentId }),
      });
    }
    const constructBranch = buildSessionBranchConstructor(store);

    // The second session has no recorded entry, so the pair is unknown even though
    // a file exists for one of them. Answering with the first session's file would
    // resume the wrong conversation.
    expect(constructBranch(secondSessionId, "no-such-entry")).toBeUndefined();
    await store.close();
  });
});
