import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import {
  buildSessionBranchConstructor,
  type PrefixDescriptorReader,
} from "../../../src/host/session-branch.js";
import type { NativePrefixDescriptor } from "../../../src/run/checkpoint-capture.js";
import type { SessionPosition } from "../../../src/run/checkpoints.js";
import { assistantMessage, userMessage } from "../../support/session-messages.js";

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
 * `docs/run-lifecycle.md` §Checkpoints: "The host resolves the retained native snapshot and
 * uses its SessionManager's `createBranchedSession(resumeEntryId)`." §Session-branch
 * construction adds what the snapshot is for: the `snapshotRef` "resolves an immutable
 * descriptor of the source session, complete-entry byte length and prefix hash", and branch
 * construction "materializes that exact prefix".
 *
 * So construction is two questions, not one: which entry to cut at, and whether the file
 * still holds the prefix the checkpoint recorded. A constructor that answered only the first
 * would branch from whatever the file contains now.
 */

/** A descriptor for the whole of a file, which is what a leaf checkpoint records. */
async function describeFile(file: string, entryId: string, sessionId: string): Promise<NativePrefixDescriptor> {
  const contents = await readFile(file);
  return {
    sessionId,
    entryId,
    bytes: contents.byteLength,
    sha256: createHash("sha256").update(contents).digest("hex"),
  };
}

/** A reader that answers with one descriptor, so the check is about the file. */
const readerOf = (descriptor: NativePrefixDescriptor | undefined): PrefixDescriptorReader => ({
  read: async () => descriptor,
});

/** The position a resume passes to the constructor. */
function positionOf(sessionId: string, resumeEntryId: string): SessionPosition {
  return {
    executionId: "execution-1",
    sessionId,
    observedEntryId: resumeEntryId,
    resumeEntryId,
    snapshotRef: `ohara://session_entry/${sessionId}/${resumeEntryId}?revision=1`,
  };
}

describe("constructing a native branch", () => {
  it("writes a real session file containing the path to the resumed entry", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const sessions = join(dir, "sessions");

    // A real session with two turns, recorded the way the host records one: the native
    // index is what maps a session id and entry id back to the file.
    const manager = SessionManager.create(dir, sessions);
    manager.appendMessage(userMessage("first"));
    manager.appendMessage(assistantMessage("second"));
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

    const constructBranch = buildSessionBranchConstructor(store, readerOf(await describeFile(file, leafId, sessionId)));
    const branchPath = await constructBranch(positionOf(sessionId, leafId));

    expect(branchPath, "no branch session file was produced").toBeDefined();
    expect(branchPath).not.toBe(file);
    // The branch is opened to prove it is a session file the SDK accepts, rather than a path
    // that happens to exist.
    const branched = SessionManager.open(branchPath!);
    expect(branched.getEntries().map((entry) => entry.id)).toContain(leafId);
    await store.close();
  });

  it("branches from a prefix that was later extended, because that prefix is unchanged", async () => {
    // Appending does not invalidate a recorded prefix: the descriptor fixes the byte length,
    // so the same bytes still hash the same. This is the case a resume actually meets — the
    // checkpoint was taken, the process kept working, and the session is longer now.
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const sessions = join(dir, "sessions");
    const manager = SessionManager.create(dir, sessions);
    manager.appendMessage(userMessage("first"));
    const file = manager.getSessionFile()!;
    const sessionId = manager.getSessionId();
    const leafId = manager.getLeafId()!;
    for (const [position, entry] of manager.getEntries().entries()) {
      store.recordNativeEntry({
        sessionId, entryId: entry.id, position, sessionLocator: file,
        ...(entry.parentId === null ? {} : { parentEntryId: entry.parentId }),
      });
    }
    // The descriptor is taken from the file as it stands once the host has flushed it —
    // `docs/storage.md` §Events and native history requires that flush before a prefix
    // descriptor is published, so the checkpoint's bytes are the file's bytes at capture.
    const descriptor = await describeFile(file, leafId, sessionId);
    // Then the process keeps writing, which is what happens between a checkpoint and a later
    // resume.
    await writeFile(file, (await readFile(file, "utf8")) + `${JSON.stringify({ type: "message", text: "after" })}\n`);

    const constructBranch = buildSessionBranchConstructor(store, readerOf(descriptor));

    expect(await constructBranch(positionOf(sessionId, leafId))).toBeDefined();
    await store.close();
  });

  it("refuses to branch when the recorded prefix has been rewritten", async () => {
    // The failure the descriptor exists to catch: the bytes at the recorded length are not
    // the bytes that were recorded. A file replaced under the same name, or one whose tail
    // was rewritten, would otherwise be branched as if it were the checkpoint's session.
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const sessions = join(dir, "sessions");
    const manager = SessionManager.create(dir, sessions);
    manager.appendMessage(userMessage("first"));
    const file = manager.getSessionFile()!;
    const sessionId = manager.getSessionId();
    const leafId = manager.getLeafId()!;
    for (const [position, entry] of manager.getEntries().entries()) {
      store.recordNativeEntry({
        sessionId, entryId: entry.id, position, sessionLocator: file,
        ...(entry.parentId === null ? {} : { parentEntryId: entry.parentId }),
      });
    }
    const descriptor = await describeFile(file, leafId, sessionId);
    // Same length, different bytes: a rewritten prefix keeps the file looking plausible.
    const original = await readFile(file);
    const rewritten = Buffer.from(original);
    rewritten[rewritten.length - 2] = rewritten[rewritten.length - 2] === 0x20 ? 0x21 : 0x20;
    await writeFile(file, rewritten);

    const constructBranch = buildSessionBranchConstructor(store, readerOf(descriptor));

    expect(await constructBranch(positionOf(sessionId, leafId))).toBeUndefined();
    await store.close();
  });

  it("refuses to branch when the file is shorter than the recorded prefix", async () => {
    // `docs/run-lifecycle.md` §Checkpoints describes "complete-entry byte length": a file
    // that cannot hold the prefix never held it, and branching it would resume from a
    // position the checkpoint never saw.
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const sessions = join(dir, "sessions");
    const manager = SessionManager.create(dir, sessions);
    manager.appendMessage(userMessage("first"));
    const file = manager.getSessionFile()!;
    const sessionId = manager.getSessionId();
    const leafId = manager.getLeafId()!;
    for (const [position, entry] of manager.getEntries().entries()) {
      store.recordNativeEntry({
        sessionId, entryId: entry.id, position, sessionLocator: file,
        ...(entry.parentId === null ? {} : { parentEntryId: entry.parentId }),
      });
    }
    const descriptor = await describeFile(file, leafId, sessionId);
    const original = await readFile(file);
    await writeFile(file, original.subarray(0, original.byteLength - 4));

    const constructBranch = buildSessionBranchConstructor(store, readerOf(descriptor));

    expect(await constructBranch(positionOf(sessionId, leafId))).toBeUndefined();
    await store.close();
  });

  it("branches at the safe anchor when the descriptor describes a later hook position", async () => {
    // `docs/run-lifecycle.md` §Checkpoints: "`observedEntryId` is the actual hook position;
    // `resumeEntryId` is that entry or a preceding native entry with coherent
    // tool-use/result history." The descriptor describes the observed prefix; the branch is
    // cut at the safe anchor, which may be earlier.
    //
    // The current producer never separates them — a capture records the leaf for both — so
    // this is the only place the permitted shape is exercised. Comparing the descriptor to
    // `resumeEntryId` instead would refuse every checkpoint of this form, which the contract
    // allows.
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const sessions = join(dir, "sessions");
    const manager = SessionManager.create(dir, sessions);
    manager.appendMessage(userMessage("first"));
    const safeEntryId = manager.getLeafId()!;
    manager.appendMessage(assistantMessage("second"));
    const observedEntryId = manager.getLeafId()!;
    const file = manager.getSessionFile()!;
    const sessionId = manager.getSessionId();
    for (const [position, entry] of manager.getEntries().entries()) {
      store.recordNativeEntry({
        sessionId, entryId: entry.id, position, sessionLocator: file,
        ...(entry.parentId === null ? {} : { parentEntryId: entry.parentId }),
      });
    }
    // The descriptor covers the whole file, so it names the later hook position.
    const descriptor = await describeFile(file, observedEntryId, sessionId);

    const constructBranch = buildSessionBranchConstructor(store, readerOf(descriptor));
    const branchPath = await constructBranch({
      executionId: "execution-1",
      sessionId,
      observedEntryId,
      resumeEntryId: safeEntryId,
      snapshotRef: `ohara://session_entry/${sessionId}/${observedEntryId}?revision=1`,
    });

    expect(branchPath, "a permitted safe-anchor resume was refused").toBeDefined();
    // The branch ends at the anchor, not at the hook: resuming from the later entry would
    // replay the turn the checkpoint recorded as already delivered.
    const branched = SessionManager.open(branchPath!);
    expect(branched.getEntries().map((entry) => entry.id)).toContain(safeEntryId);
    expect(branched.getEntries().map((entry) => entry.id)).not.toContain(observedEntryId);
    await store.close();
  });

  it("refuses to branch when the descriptor names another position", async () => {
    // A reference that resolved to a different position's snapshot would verify one prefix
    // and cut another.
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const sessions = join(dir, "sessions");
    const manager = SessionManager.create(dir, sessions);
    manager.appendMessage(userMessage("only"));
    const file = manager.getSessionFile()!;
    const sessionId = manager.getSessionId();
    const leafId = manager.getLeafId()!;
    for (const [position, entry] of manager.getEntries().entries()) {
      store.recordNativeEntry({
        sessionId, entryId: entry.id, position, sessionLocator: file,
        ...(entry.parentId === null ? {} : { parentEntryId: entry.parentId }),
      });
    }
    const descriptor = await describeFile(file, leafId, sessionId);

    const constructBranch = buildSessionBranchConstructor(
      store,
      readerOf({ ...descriptor, entryId: "some-other-entry" }),
    );

    expect(await constructBranch(positionOf(sessionId, leafId))).toBeUndefined();
    await store.close();
  });

  it("refuses to branch when the snapshot descriptor does not resolve", async () => {
    // `docs/run-lifecycle.md` §Checkpoints: "A checkpoint is resumable only after references
    // resolve". Without the descriptor there is nothing to materialize, so there is no
    // verified prefix to branch from.
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const sessions = join(dir, "sessions");
    const manager = SessionManager.create(dir, sessions);
    manager.appendMessage(userMessage("only"));
    const file = manager.getSessionFile()!;
    const sessionId = manager.getSessionId();
    const leafId = manager.getLeafId()!;
    for (const [position, entry] of manager.getEntries().entries()) {
      store.recordNativeEntry({
        sessionId, entryId: entry.id, position, sessionLocator: file,
        ...(entry.parentId === null ? {} : { parentEntryId: entry.parentId }),
      });
    }

    const constructBranch = buildSessionBranchConstructor(store, readerOf(undefined));

    expect(await constructBranch(positionOf(sessionId, leafId))).toBeUndefined();
    await store.close();
  });

  it("returns undefined for an entry the store has never recorded", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const constructBranch = buildSessionBranchConstructor(store, readerOf(undefined));

    // A checkpoint whose session was never indexed is not resumable. Returning a path here
    // would start a generation from nothing.
    expect(await constructBranch(positionOf("session-unknown", "entry-unknown"))).toBeUndefined();
    await store.close();
  });

  it("returns undefined when the recorded file is gone", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const sessions = join(dir, "sessions");
    const manager = SessionManager.create(dir, sessions);
    manager.appendMessage(userMessage("only"));
    const file = manager.getSessionFile()!;
    const leafId = manager.getLeafId()!;
    const sessionId = manager.getSessionId();
    for (const [position, entry] of manager.getEntries().entries()) {
      store.recordNativeEntry({
        sessionId, entryId: entry.id, position, sessionLocator: file,
        ...(entry.parentId === null ? {} : { parentEntryId: entry.parentId }),
      });
    }
    const descriptor = await describeFile(file, leafId, sessionId);
    const constructBranch = buildSessionBranchConstructor(store, readerOf(descriptor));
    await rm(file, { force: true });

    // The index says where the file was; the filesystem says it is not there. The answer is
    // "not resumable", not an exception from inside the SDK.
    expect(await constructBranch(positionOf(sessionId, leafId))).toBeUndefined();
    await store.close();
  });

  it("does not throw when the entry belongs to a different session's file", async () => {
    const dir = await root();
    const store = await ExecutionStore.open(dir);
    const sessions = join(dir, "sessions");
    const first = SessionManager.create(dir, sessions);
    first.appendMessage(userMessage("first session"));
    const second = SessionManager.create(dir, sessions);
    second.appendMessage(userMessage("second session"));
    const firstFile = first.getSessionFile()!;
    const secondSessionId = second.getSessionId();
    for (const [position, entry] of first.getEntries().entries()) {
      store.recordNativeEntry({
        sessionId: first.getSessionId(), entryId: entry.id, position, sessionLocator: firstFile,
        ...(entry.parentId === null ? {} : { parentEntryId: entry.parentId }),
      });
    }
    const constructBranch = buildSessionBranchConstructor(store, readerOf(undefined));

    // The second session has no recorded entry, so the pair is unknown even though a file
    // exists for one of them. Answering with the first session's file would resume the wrong
    // conversation.
    expect(await constructBranch(positionOf(secondSessionId, "no-such-entry"))).toBeUndefined();
    await store.close();
  });
});
